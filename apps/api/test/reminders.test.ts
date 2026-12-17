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

  it('validates input', async () => {
    expect((await call('GET', '/reminders/due?date=amanha')).status).toBe(400);
    expect((await call('POST', '/appointments/999999/reminder')).status).toBe(404);
  });
});
