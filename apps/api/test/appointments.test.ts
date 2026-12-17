import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { patients, scheduleSlots } from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { normalizePhone } from '../src/scheduling.js';

// Integration tests against the docker Postgres; they reseed the DB.
const { db, close } = createDb();
const app = buildApp(db);

type Json = Record<string, any>;
const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
  const res = await app.inject({ method, url, payload });
  return { status: res.statusCode, body: res.json() as Json };
};
const isAvailable = async (slotId: number) =>
  (await db.select({ a: scheduleSlots.available }).from(scheduleSlots).where(eq(scheduleSlots.id, slotId)))[0]!.a;

let freeSlots: number[] = [];
const nextFreeSlot = () => freeSlots.shift()!;

beforeAll(async () => {
  await seed(db);
  freeSlots = (await call('GET', '/slots')).body.slots.map((s: Json) => s.id);
});
afterAll(async () => {
  await app.close();
  await close();
});

describe('normalizePhone', () => {
  it.each([
    ['(11) 90000-0001', '5511900000001'],
    ['+55 11 90000-0001', '5511900000001'],
    ['11900000001', '5511900000001'],
  ])('%s -> %s', (input, out) => expect(normalizePhone(input)).toBe(out));
});

describe('GET /patients', () => {
  it('finds a patient by phone in any common format, with upcoming appointments', async () => {
    const { status, body } = await call('GET', `/patients?phone=${encodeURIComponent('(11) 90000-0001')}`);
    expect(status).toBe(200);
    expect(body.patients).toHaveLength(1);
    expect(body.patients[0].name).toBe('Lucas Almeida');
    expect(body.patients[0].upcomingAppointments.length).toBeGreaterThan(0);
  });

  it('finds patients by partial name, case-insensitively', async () => {
    const { body } = await call('GET', '/patients?name=mariana');
    expect(body.patients.map((p: Json) => p.name)).toEqual(['Mariana Almeida', 'Mariana Costa']);
  });

  it('returns an empty list for an unknown phone', async () => {
    expect((await call('GET', '/patients?phone=11999999999')).body.patients).toEqual([]);
  });

  it('narrows the search by birth date', async () => {
    const phone = encodeURIComponent('(11) 90000-0001');
    expect((await call('GET', `/patients?phone=${phone}&birthDate=1960-01-01`)).body.patients).toHaveLength(1);
    expect((await call('GET', `/patients?phone=${phone}&birthDate=1999-09-09`)).body.patients).toEqual([]);
    expect((await call('GET', `/patients?phone=${phone}&birthDate=01/01/1960`)).status).toBe(400);
  });

  it('requires phone or name', async () => {
    expect((await call('GET', '/patients')).status).toBe(400);
  });
});

describe('POST /appointments', () => {
  it('books a free slot for an existing patient and takes the slot', async () => {
    const slotId = nextFreeSlot();
    const { status, body } = await call('POST', '/appointments', { slotId, patientId: 2 });
    expect(status).toBe(201);
    expect(body).toMatchObject({ status: 'scheduled', slotId, patient: { id: 2 } });
    expect(await isAvailable(slotId)).toBe(false);
  });

  it('refuses a slot that is already taken', async () => {
    const slotId = nextFreeSlot();
    await call('POST', '/appointments', { slotId, patientId: 2 });
    const { status, body } = await call('POST', '/appointments', { slotId, patientId: 3 });
    expect(status).toBe(409);
    expect(body.error).toBe('slot_unavailable');
  });

  it('lets only one of two concurrent bookings win the same slot', async () => {
    const slotId = nextFreeSlot();
    const results = await Promise.all([4, 5, 6].map((patientId) => call('POST', '/appointments', { slotId, patientId })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('registers a first-time patient, and reuses the record when the phone is known', async () => {
    const patient = { name: 'Paciente Novo Teste', phone: '(21) 98888-0000', birthDate: '1990-05-10' };
    const first = await call('POST', '/appointments', { slotId: nextFreeSlot(), patient });
    expect(first.status).toBe(201);
    const [saved] = await db.select().from(patients).where(eq(patients.id, first.body.patient.id));
    expect(saved).toMatchObject({ name: 'Paciente Novo Teste', phone: '+5521988880000', birthDate: '1990-05-10' });

    const second = await call('POST', '/appointments', { slotId: nextFreeSlot(), patient: { ...patient, phone: '21988880000' } });
    expect(second.body.patient.id).toBe(first.body.patient.id);
  });

  it('refuses a first-visit booking on a known phone with another birth date, and keeps the slot', async () => {
    const slotId = nextFreeSlot();
    const intruder = { name: 'Outra Pessoa', phone: '(11) 90000-0001', birthDate: '1999-09-09' };
    const { status, body } = await call('POST', '/appointments', { slotId, patient: intruder });
    expect(status).toBe(409);
    expect(body.error).toBe('patient_mismatch');
    expect(await isAvailable(slotId)).toBe(true);
    const [lucas] = await db.select().from(patients).where(eq(patients.phone, '+5511900000001'));
    expect(lucas?.name).toBe('Lucas Almeida');
  });

  it('does not take the slot when the patient does not exist', async () => {
    const slotId = nextFreeSlot();
    expect((await call('POST', '/appointments', { slotId, patientId: 9999 })).status).toBe(404);
    expect(await isAvailable(slotId)).toBe(true);
  });

  it.each([
    [{ slotId: 1 }],
    [{ slotId: 1, patientId: 1, patient: { name: 'Fulano', phone: '11999990000', birthDate: '1990-01-01' } }],
    [{ slotId: 1, patient: { name: 'Fulano', phone: '11999990000', birthDate: '01/01/1990' } }],
  ])('rejects invalid body %j with 400', async (payload) => {
    expect((await call('POST', '/appointments', payload)).status).toBe(400);
  });
});

describe('appointment changes', () => {
  const book = async (patientId = 7) => (await call('POST', '/appointments', { slotId: nextFreeSlot(), patientId })).body;

  it('reschedules: frees the old slot, takes the new one, marks it rescheduled', async () => {
    const appt = await book();
    const newSlot = nextFreeSlot();
    const { status, body } = await call('POST', `/appointments/${appt.id}/reschedule`, { slotId: newSlot });
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'rescheduled', slotId: newSlot });
    expect(await isAvailable(appt.slotId)).toBe(true);
    expect(await isAvailable(newSlot)).toBe(false);
  });

  it('leaves everything unchanged when rescheduling into a taken slot', async () => {
    const appt = await book();
    const other = await book(8);
    const { status } = await call('POST', `/appointments/${appt.id}/reschedule`, { slotId: other.slotId });
    expect(status).toBe(409);
    expect(await isAvailable(appt.slotId)).toBe(false);
    expect((await call('POST', `/appointments/${appt.id}/confirm`)).body.slotId).toBe(appt.slotId);
  });

  it('cancels: frees the slot, and a second cancel is refused', async () => {
    const appt = await book();
    const { status, body } = await call('POST', `/appointments/${appt.id}/cancel`);
    expect(status).toBe(200);
    expect(body.status).toBe('canceled');
    expect(await isAvailable(appt.slotId)).toBe(true);
    expect((await call('POST', `/appointments/${appt.id}/cancel`)).body.error).toBe('invalid_status');
    expect((await call('POST', `/appointments/${appt.id}/reschedule`, { slotId: nextFreeSlot() })).status).toBe(409);
  });

  it('confirms a scheduled appointment once', async () => {
    const appt = await book();
    expect((await call('POST', `/appointments/${appt.id}/confirm`)).body.status).toBe('confirmed');
    expect((await call('POST', `/appointments/${appt.id}/confirm`)).body.error).toBe('invalid_status');
  });

  it('returns 404 for an unknown appointment', async () => {
    expect((await call('POST', '/appointments/99999/cancel')).status).toBe(404);
  });
});
