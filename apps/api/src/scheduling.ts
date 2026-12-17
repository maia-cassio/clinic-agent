import { and, asc, eq, gt, gte, ilike, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from './db/client.js';
import {
  appointments,
  insurancePlans,
  patients,
  professionals,
  scheduleSlots,
  specialties,
} from './db/schema.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Conn = Db | Tx;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const ACTIVE = ['scheduled', 'confirmed', 'rescheduled'] as const;

/**
 * No D-1 reminder for the appointment's current date yet: none sent, or the one sent was for the date it had before
 * a reschedule (rescheduling updates `updatedAt`, so that reminder is older than the change).
 */
const reminderPending = () =>
  or(
    isNull(appointments.reminderSentAt),
    and(eq(appointments.status, 'rescheduled'), lt(appointments.reminderSentAt, appointments.updatedAt)),
  );

/** Digits only, with Brazil's country code added to local numbers ("(11) 90000-0001" -> "5511900000001"). */
export function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length === 10 || digits.length === 11 ? `55${digits}` : digits;
}

const appointmentView = (conn: Conn) =>
  conn
    .select({
      id: appointments.id,
      status: appointments.status,
      slotId: scheduleSlots.id,
      startsAt: scheduleSlots.startsAt,
      endsAt: scheduleSlots.endsAt,
      professionalId: professionals.id,
      professionalName: professionals.name,
      specialty: specialties.name,
      patientId: patients.id,
      patientName: patients.name,
    })
    .from(appointments)
    .innerJoin(scheduleSlots, eq(scheduleSlots.id, appointments.slotId))
    .innerJoin(professionals, eq(professionals.id, scheduleSlots.professionalId))
    .innerJoin(specialties, eq(specialties.id, professionals.specialtyId))
    .innerJoin(patients, eq(patients.id, appointments.patientId))
    .$dynamic();

type AppointmentRow = Awaited<ReturnType<ReturnType<typeof appointmentView>['execute']>>[number];

const toAppointment = (r: AppointmentRow) => ({
  id: r.id,
  status: r.status,
  slotId: r.slotId,
  startsAt: r.startsAt.toISOString(),
  endsAt: r.endsAt.toISOString(),
  professional: { id: r.professionalId, name: r.professionalName },
  specialty: r.specialty,
  patient: { id: r.patientId, name: r.patientName },
});
export type Appointment = ReturnType<typeof toAppointment>;

export async function getAppointment(conn: Conn, id: number): Promise<Appointment> {
  const [row] = await appointmentView(conn).where(eq(appointments.id, id));
  if (!row) throw new ApiError(404, 'appointment_not_found', `Appointment ${id} not found`);
  return toAppointment(row);
}

export async function searchPatients(db: Db, q: { phone?: string; name?: string; birthDate?: string }) {
  const conds = [];
  if (q.birthDate) conds.push(eq(patients.birthDate, q.birthDate));
  if (q.phone) conds.push(eq(sql`regexp_replace(${patients.phone}, '\\D', '', 'g')`, normalizePhone(q.phone)));
  if (q.name) conds.push(ilike(patients.name, `%${q.name.replace(/[\\%_]/g, '\\$&')}%`));

  const found = await db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      birthDate: patients.birthDate,
      insurancePlan: insurancePlans.name,
    })
    .from(patients)
    .leftJoin(insurancePlans, eq(insurancePlans.id, patients.insurancePlanId))
    .where(and(...conds))
    .orderBy(asc(patients.name))
    .limit(10);
  if (!found.length) return [];

  const upcoming = await appointmentView(db)
    .where(
      and(
        inArray(appointments.patientId, found.map((p) => p.id)),
        inArray(appointments.status, [...ACTIVE]),
        gt(scheduleSlots.startsAt, sql`now()`),
      ),
    )
    .orderBy(asc(scheduleSlots.startsAt));

  return found.map((p) => ({
    ...p,
    upcomingAppointments: upcoming.filter((a) => a.patientId === p.id).map(toAppointment),
  }));
}

/** Atomically takes a free future slot; the conditional UPDATE is what prevents double booking. */
async function claimSlot(tx: Tx, slotId: number) {
  const [claimed] = await tx
    .update(scheduleSlots)
    .set({ available: false })
    .where(and(eq(scheduleSlots.id, slotId), eq(scheduleSlots.available, true), gt(scheduleSlots.startsAt, sql`now()`)))
    .returning({ id: scheduleSlots.id });
  if (!claimed) throw new ApiError(409, 'slot_unavailable', `Slot ${slotId} is not available`);
}

const releaseSlot = (tx: Tx, slotId: number) =>
  tx.update(scheduleSlots).set({ available: true }).where(eq(scheduleSlots.id, slotId));

/** Locks an appointment that can still be changed: active status and in the future. */
async function lockChangeable(tx: Tx, id: number, allowed: readonly (typeof ACTIVE)[number][] = ACTIVE) {
  const [row] = await tx
    .select({ id: appointments.id, status: appointments.status, slotId: appointments.slotId, startsAt: scheduleSlots.startsAt })
    .from(appointments)
    .innerJoin(scheduleSlots, eq(scheduleSlots.id, appointments.slotId))
    .where(eq(appointments.id, id))
    .for('update', { of: appointments });
  if (!row) throw new ApiError(404, 'appointment_not_found', `Appointment ${id} not found`);
  if (!(allowed as readonly string[]).includes(row.status)) {
    throw new ApiError(409, 'invalid_status', `Appointment ${id} is ${row.status}`);
  }
  if (row.startsAt <= new Date()) throw new ApiError(409, 'appointment_in_past', `Appointment ${id} already happened`);
  return row;
}

export type NewPatient = { name: string; phone: string; birthDate: string };

export async function bookAppointment(db: Db, input: { slotId: number; patientId?: number; patient?: NewPatient }) {
  const id = await db.transaction(async (tx) => {
    await claimSlot(tx, input.slotId);

    let patientId = input.patientId;
    if (patientId !== undefined) {
      const [p] = await tx.select({ id: patients.id }).from(patients).where(eq(patients.id, patientId));
      if (!p) throw new ApiError(404, 'patient_not_found', `Patient ${patientId} not found`);
    } else if (input.patient) {
      // First visit: register the patient. A known phone is reused only for the same person (same birth date),
      // so nobody books under, or overwrites, another patient's record by typing their number.
      const phone = `+${normalizePhone(input.patient.phone)}`;
      const [created] = await tx
        .insert(patients)
        .values({ ...input.patient, phone })
        .onConflictDoNothing({ target: patients.phone })
        .returning({ id: patients.id });
      if (created) {
        patientId = created.id;
      } else {
        const [known] = await tx
          .select({ id: patients.id, birthDate: patients.birthDate })
          .from(patients)
          .where(eq(patients.phone, phone));
        if (!known || known.birthDate !== input.patient.birthDate) {
          throw new ApiError(409, 'patient_mismatch', 'This phone is registered to a patient with another birth date');
        }
        patientId = known.id;
      }
    }

    const [a] = await tx.insert(appointments).values({ slotId: input.slotId, patientId: patientId! }).returning({ id: appointments.id });
    return a!.id;
  });
  return getAppointment(db, id);
}

export async function rescheduleAppointment(db: Db, id: number, slotId: number) {
  await db.transaction(async (tx) => {
    const current = await lockChangeable(tx, id);
    if (current.slotId === slotId) throw new ApiError(409, 'same_slot', 'The appointment is already in this slot');
    await claimSlot(tx, slotId);
    await releaseSlot(tx, current.slotId);
    await tx
      .update(appointments)
      .set({ slotId, status: 'rescheduled', updatedAt: new Date() })
      .where(eq(appointments.id, id));
  });
  return getAppointment(db, id);
}

export async function cancelAppointment(db: Db, id: number) {
  await db.transaction(async (tx) => {
    const current = await lockChangeable(tx, id);
    await releaseSlot(tx, current.slotId);
    await tx.update(appointments).set({ status: 'canceled', updatedAt: new Date() }).where(eq(appointments.id, id));
  });
  return getAppointment(db, id);
}

export async function confirmAppointment(db: Db, id: number) {
  await db.transaction(async (tx) => {
    await lockChangeable(tx, id, ['scheduled', 'rescheduled']);
    await tx.update(appointments).set({ status: 'confirmed', updatedAt: new Date() }).where(eq(appointments.id, id));
  });
  return getAppointment(db, id);
}

/**
 * Appointments on `date` (clinic time zone) that still need the D-1 reminder: not yet confirmed, canceled or
 * reminded (a reminder for the date before a reschedule doesn't count). Includes the patient's phone, which the reminder is sent to.
 */
export async function dueReminders(db: Db, date: string, timeZone: string) {
  const dayStart = sql`(${date}::date)::timestamp at time zone ${timeZone}`;
  const rows = await appointmentView(db)
    .where(
      and(
        inArray(appointments.status, ['scheduled', 'rescheduled']),
        reminderPending(),
        gte(scheduleSlots.startsAt, dayStart),
        lt(scheduleSlots.startsAt, sql`${dayStart} + interval '1 day'`),
        gt(scheduleSlots.startsAt, sql`now()`),
      ),
    )
    .orderBy(asc(scheduleSlots.startsAt));
  if (rows.length === 0) return [];
  const phones = await db
    .select({ id: patients.id, phone: patients.phone })
    .from(patients)
    .where(inArray(patients.id, [...new Set(rows.map((r) => r.patientId))]));
  const phoneOf = new Map(phones.map((p) => [p.id, p.phone]));
  return rows.map((r) => {
    const a = toAppointment(r);
    return { ...a, patient: { ...a.patient, phone: phoneOf.get(r.patientId)! } };
  });
}

/** Marks the reminder as sent; only the first caller wins, so concurrent jobs can't send it twice. */
export async function claimReminder(db: Db, id: number) {
  const [row] = await db
    .update(appointments)
    .set({ reminderSentAt: new Date() })
    .where(and(eq(appointments.id, id), reminderPending()))
    .returning({ id: appointments.id });
  if (!row) {
    await getAppointment(db, id); // 404 if it doesn't exist
    throw new ApiError(409, 'reminder_already_sent', 'The reminder for this appointment was already sent');
  }
  return getAppointment(db, id);
}

/** Appointments between two local dates (inclusive), for the dashboard agenda. Includes canceled ones. */
export async function listAppointments(db: Db, from: string, to: string, timeZone: string) {
  const dayStart = (d: string) => sql`(${d}::date)::timestamp at time zone ${timeZone}`;
  const rows = await appointmentView(db)
    .where(and(gte(scheduleSlots.startsAt, dayStart(from)), lt(scheduleSlots.startsAt, sql`${dayStart(to)} + interval '1 day'`)))
    .orderBy(asc(scheduleSlots.startsAt), asc(appointments.id))
    .limit(500);
  return rows.map(toAppointment);
}

/**
 * D-1 confirmation rate for reminders sent between two local dates: of those appointments, how many the patient
 * confirmed (canceled and rescheduled are counted apart, since both are useful answers too).
 */
export async function confirmationReport(db: Db, from: string, to: string, timeZone: string) {
  const dayStart = (d: string) => sql`(${d}::date)::timestamp at time zone ${timeZone}`;
  const rows = await db
    .select({ status: appointments.status, count: sql<number>`count(*)::int` })
    .from(appointments)
    .innerJoin(scheduleSlots, eq(scheduleSlots.id, appointments.slotId))
    .where(
      and(
        gte(appointments.reminderSentAt, dayStart(from)),
        lt(appointments.reminderSentAt, sql`${dayStart(to)} + interval '1 day'`),
      ),
    )
    .groupBy(appointments.status);
  const byStatus = Object.fromEntries(rows.map((r) => [r.status, r.count])) as Record<string, number>;
  const reminded = rows.reduce((n, r) => n + r.count, 0);
  const confirmed = byStatus.confirmed ?? 0;
  return {
    reminded,
    confirmed,
    canceled: byStatus.canceled ?? 0,
    rescheduled: byStatus.rescheduled ?? 0,
    noAnswer: (byStatus.scheduled ?? 0) + (byStatus.no_show ?? 0),
    rate: reminded === 0 ? null : confirmed / reminded,
  };
}
