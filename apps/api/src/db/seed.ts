import { sql } from 'drizzle-orm';
import { env } from '../env.js';
import { createDb, type Db } from './client.js';
import {
  appointments,
  insurancePlans,
  patients,
  professionals,
  scheduleSlots,
  specialties,
} from './schema.js';

// All data below is fictitious. Deterministic so tests and demos are reproducible.
const SPECIALTIES = ['Cardiologia', 'Dermatologia', 'Pediatria'];
const INSURANCE_PLANS = ['Saúde Mais', 'VidaPlena', 'Particular'];
const PROFESSIONALS: [string, string][] = [
  ['Dra. Ana Ribeiro', 'Cardiologia'],
  ['Dr. Bruno Tavares', 'Cardiologia'],
  ['Dra. Carla Mendes', 'Dermatologia'],
  ['Dr. Diego Farias', 'Pediatria'],
  ['Dra. Elisa Moura', 'Pediatria'],
];
const FIRST = ['Lucas', 'Mariana', 'Pedro', 'Juliana', 'Rafael', 'Beatriz', 'Gustavo', 'Larissa', 'Thiago', 'Camila'];
const LAST = ['Almeida', 'Costa'];

// shortcut: fixed UTC-3 (Brazil has had no DST since 2019); use a tz library if DST returns or clinics span zones.
const SP_OFFSET = '-03:00';
const SLOT_MINUTES = 30;
const DAY_HOURS = [8, 9, 10, 11, 14, 15, 16, 17]; // 08–12h and 14–18h, two slots per hour
const DAYS_AHEAD = 14;

export function todayInClinicTz(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: env.timeZone }).format(now); // YYYY-MM-DD
}

export function workdaysAhead(today: string, days = DAYS_AHEAD): string[] {
  const out: string[] = [];
  const d = new Date(`${today}T12:00:00Z`);
  for (let i = 1; i <= days; i++) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

export async function seed(db: Db) {
  await db.execute(sql`TRUNCATE appointments, schedule_slots, patients, professionals, specialties, insurance_plans RESTART IDENTITY CASCADE`);

  const specs = await db.insert(specialties).values(SPECIALTIES.map((name) => ({ name }))).returning();
  const plans = await db.insert(insurancePlans).values(INSURANCE_PLANS.map((name) => ({ name }))).returning();
  const specId = new Map(specs.map((s) => [s.name, s.id]));

  const pros = await db
    .insert(professionals)
    .values(PROFESSIONALS.map(([name, spec]) => ({ name, specialtyId: specId.get(spec)! })))
    .returning();

  const pats = await db
    .insert(patients)
    .values(
      Array.from({ length: 20 }, (_, i) => ({
        name: `${FIRST[i % 10]} ${LAST[Math.floor(i / 10)]}`,
        phone: `+55119000000${String(i + 1).padStart(2, '0')}`,
        birthDate: `${1960 + i * 2}-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`,
        insurancePlanId: plans[i % plans.length]!.id,
      })),
    )
    .returning();

  const slotRows = workdaysAhead(todayInClinicTz()).flatMap((day) =>
    pros.flatMap((p) =>
      DAY_HOURS.flatMap((h) =>
        [0, SLOT_MINUTES].map((m) => {
          const startsAt = new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00${SP_OFFSET}`);
          return { professionalId: p.id, startsAt, endsAt: new Date(startsAt.getTime() + SLOT_MINUTES * 60_000) };
        }),
      ),
    ),
  );
  // Every 7th slot is already booked so availability filtering has something to filter.
  const slots = await db
    .insert(scheduleSlots)
    .values(slotRows.map((s, i) => ({ ...s, available: i % 7 !== 0 })))
    .returning();

  const booked = slots.filter((s) => !s.available);
  await db.insert(appointments).values(
    booked.map((s, i) => ({
      slotId: s.id,
      patientId: pats[i % pats.length]!.id,
      status: i % 3 === 0 ? ('confirmed' as const) : ('scheduled' as const),
    })),
  );

  return { specialties: specs.length, professionals: pros.length, patients: pats.length, slots: slots.length, appointments: booked.length };
}

// Run directly via `pnpm db:seed`; tests import seed() instead.
if (process.argv[1]?.endsWith('seed.ts')) {
  const { db, close } = createDb();
  try {
    console.log('Seeded:', await seed(db));
  } finally {
    await close();
  }
}
