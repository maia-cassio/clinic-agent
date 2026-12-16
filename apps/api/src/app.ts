import Fastify from 'fastify';
import { and, asc, eq, gt, gte, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from './db/client.js';
import { professionals, scheduleSlots, specialties } from './db/schema.js';
import { env } from './env.js';

const slotsQuery = z.object({
  professionalId: z.coerce.number().int().positive().optional(),
  specialty: z.string().trim().min(1).max(100).optional(),
  date: z.iso.date().optional(), // YYYY-MM-DD, interpreted in the clinic's time zone
});

// shortcut: fixed cap instead of pagination; add cursor pagination when a client needs more than this.
const MAX_SLOTS = 100;

export function buildApp(db: Db) {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });

  app.get('/health', async (_req, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ok', db: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'error', db: 'unreachable' });
    }
  });

  app.get('/slots', async (req, reply) => {
    const parsed = slotsQuery.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_query', issues: z.flattenError(parsed.error).fieldErrors });
    }
    const { professionalId, specialty, date } = parsed.data;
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

  return app;
}
