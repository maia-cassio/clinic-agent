import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { scheduleSlots } from '../src/db/schema.js';
import { seed, todayInClinicTz, workdaysAhead } from '../src/db/seed.js';

// Integration tests: need Postgres up and migrated (`pnpm db:up && pnpm db:migrate`). They reseed the DB.
const { db, close } = createDb();
const app = buildApp(db);
const day = workdaysAhead(todayInClinicTz())[0]!;

type Slot = { id: number; startsAt: string; professional: { id: number; name: string }; specialty: string };
const getSlots = async (qs: string) => {
  const res = await app.inject({ method: 'GET', url: `/slots?${qs}` });
  return { status: res.statusCode, body: res.json() as { slots: Slot[] } };
};
const localDate = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(iso));

beforeAll(async () => {
  await seed(db);
});
afterAll(async () => {
  await app.close();
  await close();
});

describe('GET /health', () => {
  it('reports the database as reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'ok' });
  });
});

describe('GET /slots', () => {
  it('returns only available future slots on the requested local date', async () => {
    const { status, body } = await getSlots(`date=${day}`);
    expect(status).toBe(200);
    expect(body.slots.length).toBeGreaterThan(0);
    for (const s of body.slots) expect(localDate(s.startsAt)).toBe(day);
  });

  it('never returns a booked slot', async () => {
    const booked = await db.select({ id: scheduleSlots.id }).from(scheduleSlots).where(eq(scheduleSlots.available, false));
    const bookedIds = new Set(booked.map((b) => b.id));
    const { body } = await getSlots(`date=${day}`);
    expect(body.slots.some((s) => bookedIds.has(s.id))).toBe(false);
  });

  it('filters by specialty, case-insensitively', async () => {
    const { body } = await getSlots(`date=${day}&specialty=pediatria`);
    expect(body.slots.length).toBeGreaterThan(0);
    for (const s of body.slots) expect(s.specialty).toBe('Pediatria');
  });

  it('filters by professional', async () => {
    const { body } = await getSlots(`date=${day}&professionalId=3`);
    expect(body.slots.length).toBeGreaterThan(0);
    for (const s of body.slots) expect(s.professional.id).toBe(3);
  });

  it('returns an empty list for an unknown specialty', async () => {
    const { status, body } = await getSlots(`specialty=ortopedia`);
    expect(status).toBe(200);
    expect(body.slots).toEqual([]);
  });

  it.each(['date=2026-13-40', 'date=amanha', 'professionalId=abc', 'professionalId=-1'])(
    'rejects invalid query %s with 400',
    async (qs) => {
      const { status } = await getSlots(qs);
      expect(status).toBe(400);
    },
  );
});
