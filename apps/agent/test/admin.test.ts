import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toTranscript } from '../src/admin.js';
import { buildApp } from '../src/app.js';
import { createPgConversationStore } from '../src/conversations.js';

// Runs against the docker Postgres (pnpm db:up), in the agent schema.
const url = process.env.DATABASE_URL ?? 'postgres://clinic:clinic@localhost:5432/clinic';
const password = 'painel-de-teste-123';
// A two-day window around the UTC date always contains "today" in the clinic's time zone.
const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
let store: Awaited<ReturnType<typeof createPgConversationStore>>;

const clinicApi = (async (input: string | URL | Request) => {
  const path = String(input);
  if (path.includes('/reports/confirmations')) {
    return Response.json({ reminded: 4, confirmed: 3, canceled: 1, rescheduled: 0, noAnswer: 0, rate: 0.75 });
  }
  return Response.json({ appointments: [] });
}) as typeof fetch;

const agentDeps = { model: 'unused', clinicTools: {}, approvalSecret: 's' } as const;

beforeAll(async () => {
  store = await createPgConversationStore(url);
});
afterAll(async () => {
  // Leave the dev database as we found it: these rows would show up in the real dashboard.
  await store.sql`delete from agent.conversations where contact like 'admin-test-%'`;
  await store.sql`delete from agent.turns where contact like 'admin-test-%'`;
  await store.close();
});

describe('toTranscript', () => {
  it('reads web chat (UI) and WhatsApp (model) messages alike', () => {
    expect(
      toTranscript([
        { role: 'user', parts: [{ type: 'text', text: 'oi' }] },
        { role: 'assistant', parts: [{ type: 'tool-search_patient' }, { type: 'text', text: 'Olá, Ana!' }] },
        { role: 'user', content: 'sim' },
        { role: 'assistant', content: [{ type: 'tool-call', toolName: 'confirm_appointment' }, { type: 'tool-approval-request' }] },
        { role: 'tool', content: [{ type: 'tool-result' }] },
      ]),
    ).toEqual([
      { from: 'patient', text: 'oi', tools: [] },
      { from: 'agent', text: 'Olá, Ana!', tools: ['search_patient'] },
      { from: 'patient', text: 'sim', tools: [] },
      { from: 'agent', text: '', tools: ['confirm_appointment'] },
    ]);
  });
});

describe('dashboard API', () => {
  it('does not exist without a password', async () => {
    const app = buildApp(agentDeps, undefined, { sql: store.sql, password: '', clinicApiUrl: 'x', timeZone: 'America/Sao_Paulo' });
    expect((await app.inject(`/admin/api/conversations`)).statusCode).toBe(404);
    await app.close();
  });

  it('requires the password, then reports conversations, cost and the confirmation rate', async () => {
    const app = buildApp(agentDeps, undefined, {
      sql: store.sql,
      password,
      clinicApiUrl: 'http://clinic',
      timeZone: 'America/Sao_Paulo',
      fetchFn: clinicApi,
    });
    const contact = `admin-test-${Date.now()}`;
    await store.saveWebTranscript(contact, [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'quero marcar' }] }]);
    const turn = { channel: 'web', contact, model: 'm', inputTokens: 1000, outputTokens: 100, tools: ['find_available_slots'], error: false };
    await store.recordTurn({ ...turn, costUsd: 0.002 });
    await store.recordTurn({ ...turn, costUsd: 0.001, tools: ['transfer_to_human'] });

    expect((await app.inject('/admin/api/conversations')).statusCode).toBe(401);
    expect((await app.inject({ url: '/admin/api/conversations', headers: { authorization: 'Bearer errada' } })).statusCode).toBe(401);
    const auth = { authorization: `Bearer ${password}` };

    const list = (await app.inject({ url: '/admin/api/conversations', headers: auth })).json();
    expect(list.conversations.find((c: { contact: string }) => c.contact === contact)).toMatchObject({
      channel: 'web',
      turns: 2,
      cost: 0.003,
      lastLine: { from: 'patient', text: 'quero marcar' },
    });

    const detail = (await app.inject({ url: `/admin/api/conversations/web/${contact}`, headers: auth })).json();
    expect(detail.turns).toHaveLength(2);

    const summary = (await app.inject({ url: `/admin/api/summary?from=${yesterday}&to=${today}`, headers: auth })).json();
    expect(summary.handoffs).toBeGreaterThanOrEqual(1);
    expect(summary.costPerConversation).toBeGreaterThan(0);
    expect(summary.confirmations.rate).toBe(0.75);

    expect((await app.inject({ url: '/admin/api/summary?from=2026-12-20&to=2026-01-01', headers: auth })).statusCode).toBe(400);
    await app.close();
  });
});
