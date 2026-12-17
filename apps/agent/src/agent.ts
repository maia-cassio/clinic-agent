import { anthropic } from '@ai-sdk/anthropic';
import { google } from '@ai-sdk/google';
import { createMCPClient } from '@ai-sdk/mcp';
import { openai } from '@ai-sdk/openai';
import { createServer, type ScheduleProvider } from '@clinic-agent/mcp-server';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { convertToModelMessages, isStepCount, streamText, tool, type LanguageModel, type UIMessage } from 'ai';
import { z } from 'zod';
import { clinicToolApproval } from './approval.js';
import type { ConversationStore } from './conversations.js';
import { env } from './env.js';
import { costUsd, priceFor } from './pricing.js';
import { buildInstructions } from './prompt.js';

export function defaultModel(): LanguageModel {
  switch (env.provider) {
    case 'anthropic':
      return anthropic(env.model);
    case 'openai':
      return openai(env.model);
    case 'google':
      return google(env.model);
  }
}

/**
 * Connects to our MCP server over an in-memory MCP transport: same protocol and tools Claude Desktop
 * gets over stdio, without spawning a second process.
 */
export async function connectClinicTools(provider: ScheduleProvider) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer(provider).connect(serverTransport);
  const client = await createMCPClient({ transport: clientTransport });
  return { tools: await client.tools(), close: () => client.close() };
}

export const transferToHuman = tool({
  description:
    'Hands the conversation to the clinic staff. Use for medical questions, emergencies, requests for a human, or anything outside scheduling.',
  inputSchema: z.object({
    reason: z.enum(['medical_question', 'emergency', 'patient_request', 'out_of_scope']),
    summary: z.string().describe('One-sentence summary for the staff, in Portuguese'),
  }),
  // shortcut: only logs (the dashboard counts handoffs); notify a person (e-mail, staff inbox) in v2.
  execute: async ({ reason, summary }) => {
    console.info(`[handoff] ${reason}: ${summary}`);
    return { transferred: true };
  },
});

export interface AgentDeps {
  model: LanguageModel;
  clinicTools: Awaited<ReturnType<typeof connectClinicTools>>['tools'];
  /** HMAC key that signs approval requests, so a forged or edited approval is rejected before any tool runs. */
  approvalSecret: string;
  /** Where turns (and web chat transcripts) are recorded for the dashboard; optional in tests. */
  store?: ConversationStore;
  now?: () => Date;
}

const modelId = (model: LanguageModel) => (typeof model === 'string' ? model : model.modelId);

type TurnOutcome =
  | { usage: { inputTokens: number | undefined; outputTokens: number | undefined }; steps: { toolCalls: { toolName: string }[] }[] }
  | { error: true };

/** Records tokens, cost and tools of one turn. Never throws: losing a metric must not break the conversation. */
export async function recordTurn(deps: AgentDeps, channel: string, contact: string, outcome: TurnOutcome) {
  if (!deps.store) return;
  const model = modelId(deps.model);
  const ok = !('error' in outcome);
  const usage = ok ? outcome.usage : { inputTokens: 0, outputTokens: 0 };
  try {
    await deps.store.recordTurn({
      channel,
      contact,
      model,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      costUsd: ok ? costUsd(usage, priceFor(model)) : null,
      tools: ok ? outcome.steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)) : [],
      error: !ok,
    });
  } catch (err) {
    console.error('[metrics] turn not recorded', err);
  }
}

const MAX_STEPS = 8; // enough for identify -> find slots -> book in one turn, with room for a retry

/**
 * Settings shared by the web chat and WhatsApp. The guardrail only lets the model act on slots, patients and
 * appointments in `observed`: what the conversation already showed, plus every tool output of this turn, which is
 * appended to it (model messages only carry the text version of MCP results, so they're captured here).
 */
export function turnSettings(deps: AgentDeps, observed: unknown[], whatsappPhone?: string) {
  const clinicTools = { ...deps.clinicTools };
  for (const [name, t] of Object.entries(clinicTools)) {
    const execute = t.execute!;
    clinicTools[name] = {
      ...t,
      execute: async (...args: Parameters<typeof execute>) => {
        const output = await execute(...args);
        observed.push(output);
        return output;
      },
    } as typeof t;
  }

  return {
    model: deps.model,
    instructions: buildInstructions({
      now: deps.now?.() ?? new Date(),
      timeZone: env.timeZone,
      clinicName: env.clinicName,
      whatsappPhone,
    }),
    tools: { ...clinicTools, transfer_to_human: transferToHuman },
    stopWhen: isStepCount(MAX_STEPS),
    toolApproval: ({ toolCall }: { toolCall: { toolName: string; input: unknown } }) =>
      clinicToolApproval(toolCall.toolName, toolCall.input as Record<string, unknown>, observed, env.timeZone, whatsappPhone),
    experimental_toolApprovalSecret: deps.approvalSecret,
    providerOptions: { anthropic: { effort: 'medium' as const } },
  };
}

/**
 * Web chat turn: the browser keeps the history and sends it whole each time. The guardrail does not trust that
 * history (a client could edit tool results into it): it checks against `observed`, the tool outputs the server kept
 * for this chat, and this turn's outputs are appended to it so the caller can keep them for the next turn.
 */
export async function respond(deps: AgentDeps, messages: UIMessage[], abortSignal?: AbortSignal, observed: unknown[] = []) {
  return streamText({ ...turnSettings(deps, observed), messages: await convertToModelMessages(messages), abortSignal });
}
