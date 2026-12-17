import type { ModelMessage, UIMessage } from 'ai';
import postgres from 'postgres';

/**
 * Server-side history for channels where the client keeps none (WhatsApp). The web chat keeps its own history in the
 * browser; for it the server keeps only a transcript copy and `observed`.
 */
export interface Conversation {
  messages: ModelMessage[];
  /**
   * Structured tool outputs (slots, patients, appointments) seen so far. Model messages keep only the text version
   * of MCP results, and the approval guardrail needs the ids when an approval is resumed on a later message.
   */
  observed: unknown[];
}

/** One agent turn, for the dashboard: tokens, cost and what the agent did. */
export interface TurnRecord {
  channel: string;
  contact: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Null when the model's price is unknown (see pricing.ts). */
  costUsd: number | null;
  tools: string[];
  error: boolean;
}

export interface ConversationStore {
  load(channel: string, contact: string): Promise<Conversation>;
  save(channel: string, contact: string, conversation: Conversation): Promise<void>;
  /**
   * The web chat keeps its history in the browser; this keeps a copy for the dashboard, and the tool outputs the
   * guardrail checks against (loaded back with `load('web', chatId)`).
   */
  saveWebTranscript(chatId: string, messages: UIMessage[], observed?: unknown[]): Promise<void>;
  recordTurn(turn: TurnRecord): Promise<void>;
  /** LGPD retention: deletes conversations (and their turns) idle for longer than `days`. */
  purgeOlderThan(days: number): Promise<number>;
}

const SCHEMA = `
  create schema if not exists agent;
  create table if not exists agent.conversations (
    channel text not null,
    contact text not null,
    messages jsonb not null,
    observed jsonb not null default '[]',
    updated_at timestamptz not null default now(),
    primary key (channel, contact)
  );
  alter table agent.conversations add column if not exists observed jsonb not null default '[]';
  create index if not exists conversations_updated_at_idx on agent.conversations (updated_at);
  create table if not exists agent.turns (
    id bigserial primary key,
    channel text not null,
    contact text not null,
    at timestamptz not null default now(),
    model text not null,
    input_tokens integer not null,
    output_tokens integer not null,
    cost_usd numeric(12, 6),
    tools text[] not null default '{}',
    error boolean not null default false
  );
  create index if not exists turns_conversation_idx on agent.turns (channel, contact, at);
`;

/** Lives in its own `agent` schema of the same Postgres, apart from the clinic API's tables. */
export async function createPgConversationStore(url: string) {
  const sql = postgres(url, { max: 3, onnotice: () => {} });
  await sql.unsafe(SCHEMA);
  const store: ConversationStore & { sql: typeof sql; close(): Promise<void> } = {
    async load(channel, contact) {
      const [row] = await sql<Conversation[]>`
        select messages, observed from agent.conversations where channel = ${channel} and contact = ${contact}`;
      return row ?? { messages: [], observed: [] };
    },
    async save(channel, contact, { messages, observed }) {
      await sql`
        insert into agent.conversations (channel, contact, messages, observed)
        values (${channel}, ${contact}, ${sql.json(messages as never)}, ${sql.json(observed as never)})
        on conflict (channel, contact)
        do update set messages = excluded.messages, observed = excluded.observed, updated_at = now()`;
    },
    async saveWebTranscript(chatId, messages, observed = []) {
      await sql`
        insert into agent.conversations (channel, contact, messages, observed)
        values ('web', ${chatId}, ${sql.json(messages as never)}, ${sql.json(observed as never)})
        on conflict (channel, contact)
        do update set messages = excluded.messages, observed = excluded.observed, updated_at = now()`;
    },
    async recordTurn(t) {
      await sql`
        insert into agent.turns (channel, contact, model, input_tokens, output_tokens, cost_usd, tools, error)
        values (${t.channel}, ${t.contact}, ${t.model}, ${t.inputTokens}, ${t.outputTokens}, ${t.costUsd},
                ${t.tools}, ${t.error})`;
    },
    async purgeOlderThan(days) {
      const rows = await sql`
        delete from agent.conversations where updated_at < now() - make_interval(days => ${days}) returning 1`;
      await sql`delete from agent.turns where at < now() - make_interval(days => ${days})`;
      return rows.length;
    },
    sql, // read-only dashboard queries live in admin.ts
    close: () => sql.end(),
  };
  return store;
}

export function createMemoryConversationStore(): ConversationStore {
  const data = new Map<string, Conversation>();
  return {
    load: async (channel, contact) => structuredClone(data.get(`${channel}:${contact}`) ?? { messages: [], observed: [] }),
    save: async (channel, contact, conversation) => void data.set(`${channel}:${contact}`, structuredClone(conversation)),
    saveWebTranscript: async (chatId, messages, observed = []) =>
      void data.set(`web:${chatId}`, structuredClone({ messages: messages as never, observed })),
    recordTurn: async () => {},
    purgeOlderThan: async () => 0,
  };
}
