import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type postgres from 'postgres';
import { z } from 'zod';

export interface AdminDeps {
  sql: postgres.Sql;
  password: string;
  clinicApiUrl: string;
  timeZone: string;
  fetchFn?: typeof fetch;
}

export type TranscriptLine = { from: 'patient' | 'agent'; text: string; tools: string[] };

/**
 * Flattens a stored conversation into lines for the dashboard. Handles both shapes we store: UI messages (web chat,
 * `parts`) and model messages (WhatsApp, `content`). Tool calls are listed by name; tool results are left out.
 */
export function toTranscript(messages: unknown[]): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const raw of messages) {
    const m = raw as { role?: string; content?: unknown; parts?: unknown };
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const parts = (Array.isArray(m.parts) ? m.parts : Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]) as {
      type?: string;
      text?: unknown;
      toolName?: string;
    }[];
    const text = parts
      .filter((p) => p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text as string)
      .join('\n')
      .trim();
    const tools = parts.flatMap((p) => {
      if (p.type === 'tool-call' || p.type === 'dynamic-tool') return p.toolName ? [p.toolName] : [];
      return p.type?.startsWith('tool-') && !p.type.startsWith('tool-approval') && !p.type.startsWith('tool-result') ? [p.type.slice(5)] : [];
    });
    if (text || tools.length) lines.push({ from: m.role === 'user' ? 'patient' : 'agent', text, tools });
  }
  return lines;
}

const range = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .refine((r) => r.from <= r.to && (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 <= 62, 'invalid range');

const sameSecret = (given: string, expected: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Read-only JSON for the dashboard at /painel, behind a bearer password. */
export function registerAdmin(app: FastifyInstance, deps: AdminDeps) {
  const { sql, timeZone } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const api = async (path: string) => {
    const res = await fetchFn(`${deps.clinicApiUrl}${path}`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`clinic API ${path}: HTTP ${res.status}`);
    return res.json();
  };
  const dayStart = (d: string) => sql`(${d}::date)::timestamp at time zone ${timeZone}`;

  app.register(async (admin) => {
    admin.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
      const token = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
      if (!sameSecret(token, deps.password)) return reply.code(401).send({ error: 'unauthorized' });
    });

    admin.get('/admin/api/summary', async (req) => {
      const { from, to } = range.parse(req.query);
      const [turns] = await sql<
        { conversations: number; turns: number; inputTokens: number; outputTokens: number; cost: string | null; unpriced: number; errors: number; handoffs: number }[]
      >`
        select count(distinct (channel, contact))::int as conversations,
               count(*)::int as turns,
               coalesce(sum(input_tokens), 0)::int as "inputTokens",
               coalesce(sum(output_tokens), 0)::int as "outputTokens",
               sum(cost_usd)::text as cost,
               count(*) filter (where cost_usd is null and not error)::int as unpriced,
               count(*) filter (where error)::int as errors,
               count(*) filter (where 'transfer_to_human' = any(tools))::int as handoffs
        from agent.turns
        where at >= ${dayStart(from)} and at < ${dayStart(to)} + interval '1 day'`;
      const t = turns!;
      const cost = t.cost === null ? null : Number(t.cost);
      return {
        ...t,
        cost,
        costPerConversation: cost === null || t.conversations === 0 ? null : cost / t.conversations,
        confirmations: await api(`/reports/confirmations?from=${from}&to=${to}`),
      };
    });

    admin.get('/admin/api/conversations', async () => {
      const rows = await sql<{ channel: string; contact: string; updatedAt: Date; messages: unknown[]; turns: number; cost: string | null }[]>`
        select c.channel, c.contact, c.updated_at as "updatedAt", c.messages,
               count(t.id)::int as turns, sum(t.cost_usd)::text as cost
        from agent.conversations c
        left join agent.turns t on t.channel = c.channel and t.contact = c.contact
        where c.channel in ('web', 'whatsapp')
        group by c.channel, c.contact
        order by c.updated_at desc
        limit 100`;
      return {
        conversations: rows.map(({ messages, cost, ...r }) => {
          const lines = toTranscript(messages);
          return { ...r, cost: cost === null ? null : Number(cost), lastLine: lines.at(-1) ?? null, lines: lines.length };
        }),
      };
    });

    admin.get('/admin/api/conversations/:channel/:contact', async (req, reply) => {
      const { channel, contact } = z.object({ channel: z.enum(['web', 'whatsapp']), contact: z.string().max(100) }).parse(req.params);
      const [row] = await sql<{ messages: unknown[] }[]>`
        select messages from agent.conversations where channel = ${channel} and contact = ${contact}`;
      if (!row) return reply.code(404).send({ error: 'not_found' });
      const turns = await sql`
        select at, model, input_tokens as "inputTokens", output_tokens as "outputTokens", cost_usd::float as cost, tools, error
        from agent.turns where channel = ${channel} and contact = ${contact} order by at`;
      return { channel, contact, transcript: toTranscript(row.messages), turns };
    });

    admin.get('/admin/api/agenda', async (req) => {
      const { from, to } = range.parse(req.query);
      return api(`/appointments?from=${from}&to=${to}`);
    });
  });
}
