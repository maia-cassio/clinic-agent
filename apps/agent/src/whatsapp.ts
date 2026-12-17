import { generateText, type ModelMessage } from 'ai';
import { recordTurn, turnSettings, type AgentDeps } from './agent.js';
import { phoneKey } from './approval.js';
import type { Channel, InboundMessage } from './channels.js';
import type { ConversationStore } from './conversations.js';

export interface WhatsAppDeps extends AgentDeps {
  channel: Channel;
  store: ConversationStore;
}

export const CHANNEL = 'whatsapp';
const CONFIRM_HINT = 'Responda SIM para confirmar ou NÃO para voltar.';
const ERROR_REPLY = 'Desculpe, tive um problema técnico. Pode mandar sua mensagem de novo em instantes?';
/** Replies that, on their own, approve a pending change. */
const YES_REPLIES = new Set([
  'sim', 's', 'ss', 'sim sim', 'isso', 'isso mesmo', 'confirmo', 'confirmar', 'confirma', 'confirmado', 'pode', 'pode sim',
  'pode confirmar', 'pode ser', 'ok', 'okay', 'claro', 'claro que sim', 'com certeza', 'certo', 'perfeito', 'fechado', 'beleza',
]);
/** Words that turn a "sim, ..." into something else ("sim, mas prefiro outro dia"). */
const NOT_A_YES = new Set(['não', 'nao', 'mas', 'porém', 'porem', 'prefiro', 'outro', 'outra', 'remarcar', 'cancelar', 'trocar', 'mudar']);

/**
 * Whether a reply approves the pending change. Only the whole message counts ("pode ser às 10h?" or "sábado é melhor"
 * are not a yes), plus a "sim, ..." that adds no objection ("sim, pode marcar").
 */
export function isYes(text: string): boolean {
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (YES_REPLIES.has(words.join(' '))) return true;
  return words[0] === 'sim' && words.length <= 6 && !words.some((w) => NOT_A_YES.has(w));
}
const NO_ONLY = /^(n[aã]o|n|nao quero|voltar|cancelar isso)[.!\s]*$/i;
const MAX_HISTORY = 40; // messages sent to the model; older ones are dropped at a user-message boundary
const TURN_TIMEOUT_MS = 90_000;
const MAX_OBSERVED = 30; // tool outputs kept for the guardrail; older slot lists are stale anyway

// shortcut: per-number queue in process memory; with more than one agent instance, use a lock in Postgres.
const queues = new Map<string, Promise<unknown>>();
/** Runs tasks for the same number one at a time, so two quick messages can't overwrite each other's history. */
export function enqueue<T>(contact: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(contact) ?? Promise.resolve()).catch(() => {}).then(task);
  queues.set(contact, run);
  void run.finally(() => queues.get(contact) === run && queues.delete(contact)).catch(() => {});
  return run;
}

interface PendingApproval {
  approvalId: string;
  toolCallId: string;
  toolName: string;
}

/** Approval requests in the history that have no response yet, with the tool call each one is about. */
export function pendingApprovals(messages: ModelMessage[]): PendingApproval[] {
  const toolNames = new Map<string, string>();
  const requested: { approvalId: string; toolCallId: string }[] = [];
  const answered = new Set<string>();
  for (const m of messages) {
    if (typeof m.content === 'string') continue;
    for (const part of m.content) {
      if (part.type === 'tool-call') toolNames.set(part.toolCallId, part.toolName);
      if (part.type === 'tool-approval-request') requested.push(part);
      if (part.type === 'tool-approval-response') answered.add(part.approvalId);
    }
  }
  return requested
    .filter((r) => !answered.has(r.approvalId))
    .map((r) => ({ approvalId: r.approvalId, toolCallId: r.toolCallId, toolName: toolNames.get(r.toolCallId) ?? '' }));
}

function trimHistory(messages: ModelMessage[]) {
  if (messages.length <= MAX_HISTORY) return messages;
  const from = messages.findIndex((m, i) => i >= messages.length - MAX_HISTORY && m.role === 'user');
  return from === -1 ? messages : messages.slice(from);
}

/**
 * One WhatsApp turn. The history lives on the server; the sender's number comes from the channel and is trusted.
 * A pending change (book/reschedule/cancel) is approved by replying "sim"; anything else declines it.
 */
export function handleWhatsAppMessage(deps: WhatsAppDeps, msg: InboundMessage) {
  const contact = phoneKey(msg.from);
  return enqueue(contact, async () => {
    const { messages: history, observed } = await deps.store.load(CHANNEL, contact);
    const messages = [...history];
    const pending = pendingApprovals(history);
    const text = msg.text.trim();
    // A "sim" right after a D-1 reminder must reach confirm_appointment: models tend to answer "already confirmed"
    // from an older confirmation in the history without calling it.
    const answersReminder =
      pending.length === 0 &&
      history.at(-1)?.role === 'assistant' &&
      typeof (observed.at(-1) as { reminderFor?: unknown } | undefined)?.reminderFor === 'number' &&
      isYes(text);

    if (pending.length > 0 && isYes(text)) {
      // The SDK runs the approved tool calls before asking the model anything.
      messages.push({
        role: 'tool',
        content: pending.map(({ approvalId }) => ({ type: 'tool-approval-response' as const, approvalId, approved: true })),
      });
    } else if (pending.length > 0) {
      // Anything but yes declines. The denial is written as the tool result, so a reply like "não, prefiro às 10h"
      // can follow as a user message the model reads (the SDK only resumes approvals in a trailing tool message).
      messages.push({
        role: 'tool',
        content: pending.flatMap(({ approvalId, toolCallId, toolName }) => [
          { type: 'tool-approval-response' as const, approvalId, approved: false },
          {
            type: 'tool-result' as const,
            toolCallId,
            toolName,
            output: { type: 'execution-denied' as const, reason: 'The patient did not confirm.' },
          },
        ]),
      });
      if (!NO_ONLY.test(text)) messages.push({ role: 'user', content: text });
    } else {
      messages.push({ role: 'user', content: text });
    }

    let replies: string[];
    try {
      const recent = trimHistory(messages);
      const result = await generateText({
        ...turnSettings(deps, observed, contact),
        messages: recent,
        prepareStep: ({ stepNumber }) =>
          answersReminder && stepNumber === 0
            ? // MCP tools are typed by a string index, so their names are not literal types here.
              { toolChoice: { type: 'tool', toolName: 'confirm_appointment' as never }, activeTools: ['confirm_appointment' as never] }
            : undefined,
        abortSignal: AbortSignal.timeout(TURN_TIMEOUT_MS),
      });
      await recordTurn(deps, CHANNEL, contact, result);
      await deps.store.save(CHANNEL, contact, {
        messages: [...recent, ...result.responseMessages],
        observed: observed.slice(-MAX_OBSERVED),
      });
      replies = result.steps.flatMap((step) => [
        step.text.trim(),
        ...step.content
          .filter((p) => p.type === 'tool-approval-request' && !p.isAutomatic)
          .map((p) => `${(p as { reason?: string }).reason ?? 'Confirma esta alteração?'}\n${CONFIRM_HINT}`),
      ]);
    } catch (err) {
      console.error('[whatsapp] turn failed', err);
      await recordTurn(deps, CHANNEL, contact, { error: true });
      replies = [ERROR_REPLY]; // history not saved, so the patient can simply resend
    }
    for (const reply of replies.filter(Boolean)) await deps.channel.send(contact, reply);
  });
}
