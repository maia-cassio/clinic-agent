import type { ModelMessage } from 'ai';
import postgres from 'postgres';

/**
 * Server-side history for channels where the client keeps none (WhatsApp). The web chat keeps its own history in the
 * browser and doesn't use this.
 */
export interface Conversation {
  messages: ModelMessage[];
  /**
   * Structured tool outputs (slots, patients, appointments) seen so far. Model messages keep only the text version
   * of MCP results, and the approval guardrail needs the ids when an approval is resumed on a later message.
   */
  observed: unknown[];
}

export interface ConversationStore {
  load(channel: string, contact: string): Promise<Conversation>;
  save(channel: string, contact: string, conversation: Conversation): Promise<void>;
  /** LGPD retention: deletes conversations idle for longer than `days`. Returns how many were deleted. */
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
`;

/** Lives in its own `agent` schema of the same Postgres, apart from the clinic API's tables. */
export async function createPgConversationStore(url: string): Promise<ConversationStore & { close(): Promise<void> }> {
  const sql = postgres(url, { max: 3, onnotice: () => {} });
  await sql.unsafe(SCHEMA);
  return {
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
    async purgeOlderThan(days) {
      const rows = await sql`
        delete from agent.conversations where updated_at < now() - make_interval(days => ${days}) returning 1`;
      return rows.length;
    },
    close: () => sql.end(),
  };
}

export function createMemoryConversationStore(): ConversationStore {
  const data = new Map<string, Conversation>();
  return {
    load: async (channel, contact) => structuredClone(data.get(`${channel}:${contact}`) ?? { messages: [], observed: [] }),
    save: async (channel, contact, conversation) => void data.set(`${channel}:${contact}`, structuredClone(conversation)),
    purgeOlderThan: async () => 0,
  };
}
