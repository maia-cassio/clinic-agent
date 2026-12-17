import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { seed } from '../src/db/seed.js';

// Integration tests against the docker Postgres; they reseed the DB.
const { db, close } = createDb();
const app = buildApp(db);

type Json = Record<string, any>;
const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
  const res = await app.inject({ method, url, payload });
  return { status: res.statusCode, body: res.json() as Json };
};
const clinicDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const dueIds = async (date: string) => (await call('GET', `/reminders/due?date=${date}`)).body.appointments.map((a: Json) => a.id);

let slots: Json[] = [];
beforeAll(async () => {
  await seed(db);
  slots = (await call('GET', '/slots')).body.slots;
});
afterAll(async () => {
  await app.close();
  await close();
});

describe('D-1 reminders', () => {
  it('lists the day\'s pending appointments with the patient phone, and sends each reminder once', async () => {
    const slot = slots[0]!;
    const date = clinicDate(slot.startsAt);
    const booked = (await call('POST', '/appointments', { slotId: slot.id, patientId: 1 })).body;

    const due = (await call('GET', `/reminders/due?date=${date}`)).body.appointments as Json[];
    const mine = due.find((a) => a.id === booked.id)!;
    expect(mine.patient).toEqual({ id: 1, name: 'Lucas Almeida', phone: '+5511900000001' });
    expect(due.every((a) => clinicDate(a.startsAt) === date)).toBe(true);

    expect((await call('POST', `/appointments/${booked.id}/reminder`)).status).toBe(200);
    const again = await call('POST', `/appointments/${booked.id}/reminder`);
    expect(again).toMatchObject({ status: 409, body: { error: 'reminder_already_sent' } });
    expect(await dueIds(date)).not.toContain(booked.id);
  });

  it('reminds again after a reschedule, since the first reminder was for the old date', async () => {
    const [first, later] = [slots[3]!, slots.find((s) => clinicDate(s.startsAt) !== clinicDate(slots[3]!.startsAt))!];
    const booked = (await call('POST', '/appointments', { slotId: first.id, patientId: 5 })).body;
    expect((await call('POST', `/appointments/${booked.id}/reminder`)).status).toBe(200);

    await call('POST', `/appointments/${booked.id}/reschedule`, { slotId: later.id });
    expect(await dueIds(clinicDate(later.startsAt))).toContain(booked.id);
    expect((await call('POST', `/appointments/${booked.id}/reminder`)).status).toBe(200);
    expect((await call('POST', `/appointments/${booked.id}/reminder`)).status).toBe(409);
  });

  it('skips confirmed and canceled appointments', async () => {
    const [a, b] = [slots[1]!, slots[2]!];
    const confirmed = (await call('POST', '/appointments', { slotId: a.id, patientId: 2 })).body;
    const canceled = (await call('POST', '/appointments', { slotId: b.id, patientId: 3 })).body;
    await call('POST', `/appointments/${confirmed.id}/confirm`);
    await call('POST', `/appointments/${canceled.id}/cancel`);
    const ids = [...(await dueIds(clinicDate(a.startsAt))), ...(await dueIds(clinicDate(b.startsAt)))];
    expect(ids).not.toContain(confirmed.id);
    expect(ids).not.toContain(canceled.id);
  });

  it('reports the confirmation rate among reminded appointments, and lists the agenda', async () => {
    // The report counts reminders by the day they were sent (now); the agenda, appointments by their day.
    const sentFrom = clinicDate(new Date(Date.now() - 86_400_000).toISOString());
    const sentTo = clinicDate(new Date(Date.now() + 86_400_000).toISOString());
    const report = async () => (await call('GET', `/reports/confirmations?from=${sentFrom}&to=${sentTo}`)).body;
    const from = clinicDate(slots[0]!.startsAt);
    const to = clinicDate(slots.at(-1)!.startsAt);
    const before = await report();

    const ids: number[] = [];
    for (const s of slots.slice(10, 13)) {
      const a = (await call('POST', '/appointments', { slotId: s.id, patientId: 4 })).body;
      await call('POST', `/appointments/${a.id}/reminder`);
      ids.push(a.id);
    }
    await call('POST', `/appointments/${ids[0]}/confirm`);
    await call('POST', `/appointments/${ids[1]}/cancel`);

    const after = await report();
    expect(after.reminded - before.reminded).toBe(3);
    expect(after.confirmed - before.confirmed).toBe(1);
    expect(after.canceled - before.canceled).toBe(1);
    expect(after.noAnswer - before.noAnswer).toBe(1);
    expect(after.rate).toBeCloseTo(after.confirmed / after.reminded);

    const agenda = (await call('GET', `/appointments?from=${from}&to=${to}`)).body.appointments as Json[];
    expect(agenda.find((a) => a.id === ids[1])?.status).toBe('canceled');
    expect(agenda.map((a) => a.startsAt)).toEqual([...agenda.map((a) => a.startsAt)].sort());
  });

  it('rejects inverted or too long ranges', async () => {
    expect((await call('GET', '/appointments?from=2026-12-20&to=2026-12-10')).status).toBe(400);
    expect((await call('GET', '/reports/confirmations?from=2026-01-01&to=2026-12-31')).status).toBe(400);
  });

  it('validates input', async () => {
    expect((await call('GET', '/reminders/due?date=amanha')).status).toBe(400);
    expect((await call('POST', '/appointments/999999/reminder')).status).toBe(404);
  });
});
