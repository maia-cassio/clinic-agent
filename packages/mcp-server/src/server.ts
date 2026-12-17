import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Appointment, ScheduleProvider } from './provider.js';

export * from './provider.js';

const TIME_ZONE = 'America/Sao_Paulo';
const fmt = new Intl.DateTimeFormat('pt-BR', {
  timeZone: TIME_ZONE,
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const when = (iso: string) => fmt.format(new Date(iso));

const describeAppointment = (a: Appointment) =>
  `appointment ${a.id} [${a.status}]: ${when(a.startsAt)} · ${a.professional.name} (${a.specialty}) · patient ${a.patient.name} (id ${a.patient.id})`;

/** Runs a tool body; business errors become tool errors the model can read and explain, instead of protocol errors. */
async function run<T extends Record<string, unknown>>(
  fn: () => Promise<T>,
  toText: (result: T) => string,
): Promise<CallToolResult> {
  try {
    const result = await fn();
    return { content: [{ type: 'text', text: toText(result) }], structuredContent: result };
  } catch (err) {
    const e = err as { code?: string; message: string };
    return { isError: true, content: [{ type: 'text', text: `Error${e.code ? ` (${e.code})` : ''}: ${e.message}` }] };
  }
}

const id = (what: string) => z.number().int().positive().describe(what);
const CONFIRM_FIRST = 'Only call after the patient explicitly confirmed the details in the conversation.';

export function createServer(provider: ScheduleProvider) {
  const server = new McpServer({ name: 'clinic-agent', version: '0.2.0' });

  server.registerTool(
    'find_available_slots',
    {
      title: 'Find available appointment slots',
      description:
        'Lists open appointment slots at the clinic. Always call this before offering a time to a patient; never invent times. ' +
        `Times are in ${TIME_ZONE}. Filter by professional, specialty (e.g. "Cardiologia", "Dermatologia", "Pediatria") and/or date.`,
      inputSchema: {
        professionalId: id('Professional id').optional(),
        specialty: z.string().min(1).optional().describe('Specialty name in Portuguese, e.g. "Cardiologia"'),
        date: z.iso.date().optional().describe('Local date, YYYY-MM-DD'),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      run(
        async () => ({ slots: await provider.findAvailableSlots(args) }),
        ({ slots }) =>
          slots.length
            ? slots
                .map((s) => `- slot ${s.id}: ${when(s.startsAt)} · ${s.professional.name} (${s.specialty}, id ${s.professional.id})`)
                .join('\n')
            : 'No available slots match these filters.',
      ),
  );

  server.registerTool(
    'search_patient',
    {
      title: 'Search patient',
      description:
        'Finds registered patients by phone (any format) or by name, with their upcoming appointments. ' +
        'Use it to identify the patient before booking, and to find which appointment to reschedule, cancel or confirm. ' +
        'Pass birthDate too when the channel has not verified who the patient is (e.g. a web chat).',
      inputSchema: {
        phone: z.string().min(8).optional().describe('Phone number, e.g. "(11) 90000-0001"'),
        name: z.string().min(2).optional().describe('Full or partial name'),
        birthDate: z.iso.date().optional().describe('Birth date the patient gave, YYYY-MM-DD; only patients born on it match'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ phone, name, birthDate }) =>
      run(
        async () => {
          if (!phone && !name) throw new Error('Provide phone or name');
          return { patients: await provider.searchPatients({ phone, name, birthDate }) };
        },
        ({ patients }) =>
          patients.length
            ? patients
                .map((p) =>
                  [
                    `- patient ${p.id}: ${p.name}, phone ${p.phone}, born ${p.birthDate}, plan ${p.insurancePlan ?? 'none'}`,
                    ...(p.upcomingAppointments.length
                      ? p.upcomingAppointments.map((a) => `  - ${describeAppointment(a)}`)
                      : ['  - no upcoming appointments']),
                  ].join('\n'),
                )
                .join('\n')
            : 'No patient found. For a first visit, ask for full name and birth date and book with newPatient. ' +
              'If booking then fails with patient_mismatch, the phone belongs to someone else: ask the patient to check the data.',
      ),
  );

  server.registerTool(
    'book_appointment',
    {
      title: 'Book appointment',
      description:
        `Books a slot for a patient. ${CONFIRM_FIRST} ` +
        'Pass patientId for a registered patient, or newPatient (name, phone, birth date) to register a first-time patient.',
      inputSchema: {
        slotId: id('Slot id from find_available_slots'),
        patientId: id('Registered patient id from search_patient').optional(),
        newPatient: z
          .object({
            name: z.string().min(3).describe('Full name'),
            phone: z.string().min(8),
            birthDate: z.iso.date().describe('YYYY-MM-DD'),
          })
          .optional()
          .describe('Only for patients not found by search_patient'),
      },
    },
    ({ slotId, patientId, newPatient }) =>
      run(
        async () => {
          if ((patientId === undefined) === (newPatient === undefined)) {
            throw new Error('Provide exactly one of patientId or newPatient');
          }
          const appointment = await provider.bookAppointment(
            patientId !== undefined ? { slotId, patientId } : { slotId, patient: newPatient! },
          );
          return { appointment };
        },
        ({ appointment }) => `Booked ${describeAppointment(appointment)}`,
      ),
  );

  server.registerTool(
    'reschedule_appointment',
    {
      title: 'Reschedule appointment',
      description: `Moves an appointment to another free slot and releases the old one. ${CONFIRM_FIRST}`,
      inputSchema: { appointmentId: id('Appointment id'), newSlotId: id('New slot id from find_available_slots') },
    },
    ({ appointmentId, newSlotId }) =>
      run(
        async () => ({ appointment: await provider.rescheduleAppointment(appointmentId, newSlotId) }),
        ({ appointment }) => `Rescheduled: ${describeAppointment(appointment)}`,
      ),
  );

  server.registerTool(
    'cancel_appointment',
    {
      title: 'Cancel appointment',
      description: `Cancels an appointment and releases its slot. ${CONFIRM_FIRST}`,
      inputSchema: { appointmentId: id('Appointment id') },
      annotations: { destructiveHint: true },
    },
    ({ appointmentId }) =>
      run(
        async () => ({ appointment: await provider.cancelAppointment(appointmentId) }),
        ({ appointment }) => `Canceled: ${describeAppointment(appointment)}`,
      ),
  );

  server.registerTool(
    'confirm_appointment',
    {
      title: 'Confirm appointment',
      description: 'Marks an upcoming appointment as confirmed by the patient (attendance confirmation).',
      inputSchema: { appointmentId: id('Appointment id') },
    },
    ({ appointmentId }) =>
      run(
        async () => ({ appointment: await provider.confirmAppointment(appointmentId) }),
        ({ appointment }) => `Confirmed: ${describeAppointment(appointment)}`,
      ),
  );

  return server;
}
