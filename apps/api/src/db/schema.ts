import {
  boolean,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

const id = () => integer().primaryKey().generatedAlwaysAsIdentity();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

export const specialties = pgTable('specialties', {
  id: id(),
  name: text().notNull().unique(),
});

export const insurancePlans = pgTable('insurance_plans', {
  id: id(),
  name: text().notNull().unique(),
});

export const professionals = pgTable('professionals', {
  id: id(),
  name: text().notNull(),
  specialtyId: integer()
    .notNull()
    .references(() => specialties.id),
});

export const patients = pgTable('patients', {
  id: id(),
  name: text().notNull(),
  phone: text().notNull().unique(),
  birthDate: date().notNull(),
  insurancePlanId: integer().references(() => insurancePlans.id),
  createdAt: createdAt(),
});

export const scheduleSlots = pgTable(
  'schedule_slots',
  {
    id: id(),
    professionalId: integer()
      .notNull()
      .references(() => professionals.id),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    available: boolean().notNull().default(true),
  },
  (t) => [
    unique().on(t.professionalId, t.startsAt),
    index().on(t.startsAt),
  ],
);

export const appointmentStatus = pgEnum('appointment_status', [
  'scheduled',
  'confirmed',
  'rescheduled',
  'canceled',
  'no_show',
]);

// The slot gives both professional and time; no unique on slotId so a canceled slot can be rebooked.
export const appointments = pgTable(
  'appointments',
  {
    id: id(),
    patientId: integer()
      .notNull()
      .references(() => patients.id),
    slotId: integer()
      .notNull()
      .references(() => scheduleSlots.id),
    status: appointmentStatus().notNull().default('scheduled'),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** When the D-1 reminder went out; null until then. Claimed atomically so a reminder is sent once. */
    reminderSentAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.patientId), index().on(t.slotId)],
);
