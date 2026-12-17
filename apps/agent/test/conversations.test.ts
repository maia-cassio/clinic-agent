import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPgConversationStore } from '../src/conversations.js';

// Runs against the docker Postgres (pnpm db:up), in the agent schema.
const url = process.env.DATABASE_URL ?? 'postgres://clinic:clinic@localhost:5432/clinic';
let store: Awaited<ReturnType<typeof createPgConversationStore>>;

beforeAll(async () => {
  store = await createPgConversationStore(url);
});
afterAll(() => store.close());

describe('Postgres conversation store', () => {
  it('saves, loads and overwrites a conversation per channel and contact', async () => {
    const contact = `test-${Date.now()}`;
    expect(await store.load('test', contact)).toEqual({ messages: [], observed: [] });
    await store.save('test', contact, { messages: [{ role: 'user', content: 'oi' }], observed: [] });
    await store.save('test', contact, {
      messages: [{ role: 'user', content: 'oi' }, { role: 'assistant', content: 'olá' }],
      observed: [{ slots: [{ id: 1 }] }],
    });
    expect(await store.load('test', contact)).toMatchObject({ messages: { length: 2 }, observed: [{ slots: [{ id: 1 }] }] });
    expect((await store.load('other', contact)).messages).toEqual([]);
  });

  it('purges only conversations idle past the retention window', async () => {
    const contact = `test-recent-${Date.now()}`;
    await store.save('test', contact, { messages: [{ role: 'user', content: 'oi' }], observed: [] });
    await store.purgeOlderThan(30);
    expect((await store.load('test', contact)).messages).toHaveLength(1);
  });
});
