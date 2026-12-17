import Fastify from 'fastify';
import { and, asc, eq, gt, gte, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from './db/client.js';
import { professionals, scheduleSlots, specialties } from './db/schema.js';
import { env } from './env.js';
import {
  ApiError,
  bookAppointment,
  cancelAppointment,
  claimReminder,
  confirmAppointment,
  confirmationReport,
  dueReminders,
  listAppointments,
  rescheduleAppointment,
  searchPatients,
} from './scheduling.js';

const id = z.coerce.number().int().positive();
const isoDate = z.iso.date(); // YYYY-MM-DD

const patientsQuery = z
  .object({
    phone: z.string().trim().min(8).max(30).optional(),
    name: z.string().trim().min(2).max(100).optional(),
    birthDate: isoDate.optional(), // narrows the match, so a phone alone is not enough to see someone's data
  })
  .refine((q) => q.phone || q.name, { message: 'Provide phone or name' });

const bookBody = z
  .object({
    slotId: id,
    patientId: id.optional(),
    patient: z
      .object({ name: z.string().trim().min(3).max(120), phone: z.string().trim().min(8).max(30), birthDate: isoDate })
      .optional(),
  })
  .refine((b) => (b.patientId === undefined) !== (b.patient === undefined), {
    message: 'Provide exactly one of patientId or patient',
  });

const slotsQuery = z.object({
  professionalId: z.coerce.number().int().positive().optional(),
  specialty: z.string().trim().min(1).max(100).optional(),
  date: isoDate.optional(), // interpreted in the clinic's time zone
});

// shortcut: fixed cap instead of pagination; add cursor pagination when a client needs more than this.
const MAX_SLOTS = 100;

export function buildApp(db: Db) {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ error: err.code, message: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'invalid_request', issues: z.flattenError(err) });
    // Fastify's own 400s, e.g. malformed JSON.
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode === 400) return reply.code(400).send({ error: 'invalid_request', message: e.message });
    app.log.error(err);
    return reply.code(500).send({ error: 'internal_error' });
  });

  app.get('/health', async (_req, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ok', db: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'error', db: 'unreachable' });
    }
  });

  app.get('/slots', async (req) => {
    const { professionalId, specialty, date } = slotsQuery.parse(req.query);
    const dayStart = (d: string) => sql`(${d}::date)::timestamp at time zone ${env.timeZone}`;

    const rows = await db
      .select({
        id: scheduleSlots.id,
        startsAt: scheduleSlots.startsAt,
        endsAt: scheduleSlots.endsAt,
        professionalId: professionals.id,
        professionalName: professionals.name,
        specialty: specialties.name,
      })
      .from(scheduleSlots)
      .innerJoin(professionals, eq(professionals.id, scheduleSlots.professionalId))
      .innerJoin(specialties, eq(specialties.id, professionals.specialtyId))
      .where(
        and(
          eq(scheduleSlots.available, true),
          gt(scheduleSlots.startsAt, sql`now()`),
          professionalId ? eq(professionals.id, professionalId) : undefined,
          specialty ? eq(sql`lower(${specialties.name})`, specialty.toLowerCase()) : undefined,
          date ? gte(scheduleSlots.startsAt, dayStart(date)) : undefined,
          date ? lt(scheduleSlots.startsAt, sql`${dayStart(date)} + interval '1 day'`) : undefined,
        ),
      )
      .orderBy(asc(scheduleSlots.startsAt), asc(professionals.id))
      .limit(MAX_SLOTS);

    return {
      timeZone: env.timeZone,
      slots: rows.map((r) => ({
        id: r.id,
        startsAt: r.startsAt.toISOString(),
        endsAt: r.endsAt.toISOString(),
        professional: { id: r.professionalId, name: r.professionalName },
        specialty: r.specialty,
      })),
    };
  });

  app.get('/patients', async (req) => ({ patients: await searchPatients(db, patientsQuery.parse(req.query)) }));

  app.post('/appointments', async (req, reply) => reply.code(201).send(await bookAppointment(db, bookBody.parse(req.body))));

  const idParam = z.object({ id });
  app.post('/appointments/:id/reschedule', async (req) =>
    rescheduleAppointment(db, idParam.parse(req.params).id, z.object({ slotId: id }).parse(req.body).slotId),
  );
  app.post('/appointments/:id/cancel', async (req) => cancelAppointment(db, idParam.parse(req.params).id));
  app.post('/appointments/:id/confirm', async (req) => confirmAppointment(db, idParam.parse(req.params).id));

  app.get('/reminders/due', async (req) => ({
    appointments: await dueReminders(db, z.object({ date: isoDate }).parse(req.query).date, env.timeZone),
  }));
  const range = z
    .object({ from: isoDate, to: isoDate })
    .refine((r) => r.from <= r.to, 'from must be on or before to')
    .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 <= 62, 'at most 62 days');
  app.get('/appointments', async (req) => {
    const { from, to } = range.parse(req.query);
    return { timeZone: env.timeZone, appointments: await listAppointments(db, from, to, env.timeZone) };
  });
  app.get('/reports/confirmations', async (req) => {
    const { from, to } = range.parse(req.query);
    return confirmationReport(db, from, to, env.timeZone);
  });
  app.post('/appointments/:id/reminder', async (req) => claimReminder(db, idParam.parse(req.params).id));

  return app;
}
