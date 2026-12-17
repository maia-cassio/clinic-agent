import type { Appointment, Patient, Slot } from '@clinic-agent/mcp-server';

const CHANGES = new Set(['book_appointment', 'reschedule_appointment', 'cancel_appointment']);

const when = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('pt-BR', { timeZone, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    .format(new Date(iso))
    .replace(/,\s(\d{2}:\d{2})$/, ' às $1'); // 'sex., 18/12, 09:00' -> 'sex., 18/12 às 09:00'

/** Everything the scheduling tools have already shown in this conversation, indexed by id. */
function collectSeen(observed: unknown) {
  const slots = new Map<number, Slot>();
  const patients = new Map<number, Patient>();
  const appointments = new Map<number, Appointment>();
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.slots)) for (const s of o.slots as Slot[]) slots.set(s.id, s);
    if (Array.isArray(o.patients)) {
      for (const p of o.patients as Patient[]) {
        patients.set(p.id, p);
        for (const a of p.upcomingAppointments ?? []) appointments.set(a.id, a);
      }
    }
    if (o.appointment && typeof o.appointment === 'object') {
      const a = o.appointment as Appointment;
      appointments.set(a.id, a);
    }
    Object.values(o).forEach(visit);
  };
  visit(observed);
  return { slots, patients, appointments };
}

type Decision = { type: 'user-approval'; reason: string } | { type: 'denied'; reason: string } | undefined;

/** Digits with Brazil's country code, so "(11) 90000-0001", "+5511900000001" and "5511900000001" compare equal. */
export function phoneKey(phone: string) {
  const digits = phone.replace(/\D/g, '');
  return digits.length === 10 || digits.length === 11 ? `55${digits}` : digits;
}

/**
 * Deterministic guardrail for the clinic tools. Changes to the schedule need the patient's approval, and the agent may
 * only act on slots and appointments the tools actually returned in this conversation. On WhatsApp (`ownerPhone` set)
 * the sender may also only look up and change appointments of their own number; in the web chat, where the number is
 * just typed, a lookup needs the phone and the birth date together.
 */
export function clinicToolApproval(
  toolName: string,
  input: Record<string, unknown>,
  observed: unknown,
  timeZone: string,
  ownerPhone?: string,
): Decision {
  const deny = (reason: string): Decision => ({ type: 'denied', reason });
  const owns = (phone: unknown) => !ownerPhone || (typeof phone === 'string' && phoneKey(phone) === phoneKey(ownerPhone));
  const NOT_YOURS = 'On WhatsApp you can only act on appointments of the number the patient is writing from.';

  if (toolName === 'search_patient') {
    if (ownerPhone) {
      return owns(input.phone) ? undefined : deny('On WhatsApp, search only by the number the patient is writing from.');
    }
    // Web chat: nothing proves who is typing, so a phone (or a name) alone must not reveal anyone's data.
    if (typeof input.phone !== 'string' || typeof input.birthDate !== 'string' || input.name !== undefined) {
      return deny('In the web chat, search by phone and birth date together (both given by the patient), never by name.');
    }
    return undefined;
  }
  if (!CHANGES.has(toolName) && toolName !== 'confirm_appointment') return undefined;
  const seen = collectSeen(observed);
  const phoneOfPatient = (id: number) => seen.patients.get(id)?.phone;

  if (toolName === 'book_appointment') {
    const slot = seen.slots.get(Number(input.slotId));
    if (!slot) return deny('This slot was not returned by find_available_slots in this conversation. Look up slots first.');
    const newPatient = input.newPatient as { name?: string; phone?: string } | undefined;
    if (!owns(newPatient ? newPatient.phone : phoneOfPatient(Number(input.patientId)))) return deny(NOT_YOURS);
    const patientName = newPatient?.name ?? seen.patients.get(Number(input.patientId))?.name;
    if (!patientName) return deny('Unknown patient. Identify the patient with search_patient, or pass newPatient.');
    return {
      type: 'user-approval',
      reason: `Agendar ${slot.specialty} com ${slot.professional.name} em ${when(slot.startsAt, timeZone)}, para ${patientName}.`,
    };
  }

  const appt = seen.appointments.get(Number(input.appointmentId));
  if (!appt) return deny('This appointment was not returned by search_patient in this conversation. Look it up first.');
  if (!owns(phoneOfPatient(appt.patient.id))) return deny(NOT_YOURS);

  // Confirming attendance changes nothing the patient could regret, so it needs no extra approval.
  if (toolName === 'confirm_appointment') return undefined;

  if (toolName === 'reschedule_appointment') {
    const slot = seen.slots.get(Number(input.newSlotId));
    if (!slot) return deny('The new slot was not returned by find_available_slots in this conversation. Look up slots first.');
    return {
      type: 'user-approval',
      reason: `Remarcar a consulta de ${appt.patient.name} com ${appt.professional.name} de ${when(appt.startsAt, timeZone)} para ${when(slot.startsAt, timeZone)} com ${slot.professional.name}.`,
    };
  }

  return {
    type: 'user-approval',
    reason: `Cancelar a consulta de ${appt.patient.name} com ${appt.professional.name} (${appt.specialty}) em ${when(appt.startsAt, timeZone)}.`,
  };
}
