import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createServer,
  HttpScheduleProvider,
  ProviderError,
  type Appointment,
  type Patient,
  type ScheduleProvider,
  type Slot,
} from '../src/server.js';

const slot: Slot = {
  id: 42,
  startsAt: '2026-12-17T12:00:00.000Z', // 09:00 in São Paulo
  endsAt: '2026-12-17T12:30:00.000Z',
  professional: { id: 3, name: 'Dra. Carla Mendes' },
  specialty: 'Dermatologia',
};
const appointment: Appointment = {
  ...slot,
  id: 7,
  slotId: 42,
  status: 'scheduled',
  patient: { id: 1, name: 'Lucas Almeida' },
};
const patient: Patient = {
  id: 1,
  name: 'Lucas Almeida',
  phone: '+5511900000001',
  birthDate: '1960-01-01',
  insurancePlan: 'Saúde Mais',
  upcomingAppointments: [appointment],
};

const fakeProvider = (overrides: Partial<ScheduleProvider> = {}): ScheduleProvider => ({
  findAvailableSlots: vi.fn(async () => [slot]),
  searchPatients: vi.fn(async () => [patient]),
  bookAppointment: vi.fn(async () => appointment),
  rescheduleAppointment: vi.fn(async () => ({ ...appointment, status: 'rescheduled' as const })),
  cancelAppointment: vi.fn(async () => ({ ...appointment, status: 'canceled' as const })),
  confirmAppointment: vi.fn(async () => ({ ...appointment, status: 'confirmed' as const })),
  ...overrides,
});

async function connect(provider: ScheduleProvider) {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([createServer(provider).connect(serverT), client.connect(clientT)]);
  return client;
}

async function callTool(provider: ScheduleProvider, name: string, args: Record<string, unknown> = {}) {
  const res = await (await connect(provider)).callTool({ name, arguments: args });
  return { ...res, text: (res.content as { text: string }[])[0]!.text };
}

describe('tool list', () => {
  it('exposes the six scheduling tools', async () => {
    const { tools } = await (await connect(fakeProvider())).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'book_appointment',
      'cancel_appointment',
      'confirm_appointment',
      'find_available_slots',
      'reschedule_appointment',
      'search_patient',
    ]);
  });
});

describe('find_available_slots', () => {
  it('passes filters to the provider and formats slots in local time', async () => {
    const provider = fakeProvider();
    const res = await callTool(provider, 'find_available_slots', { specialty: 'Dermatologia', date: '2026-12-17' });
    expect(provider.findAvailableSlots).toHaveBeenCalledWith({ specialty: 'Dermatologia', date: '2026-12-17' });
    expect(res.text).toContain('slot 42');
    expect(res.text).toContain('09:00');
    expect(res.structuredContent).toEqual({ slots: [slot] });
  });

  it('says so when nothing matches', async () => {
    const res = await callTool(fakeProvider({ findAvailableSlots: async () => [] }), 'find_available_slots');
    expect(res.text).toMatch(/No available slots/);
  });

  it('rejects an invalid date before reaching the provider', async () => {
    const provider = fakeProvider();
    const res = await callTool(provider, 'find_available_slots', { date: 'amanhã' });
    expect(res.isError).toBe(true);
    expect(provider.findAvailableSlots).not.toHaveBeenCalled();
  });
});

describe('search_patient', () => {
  it('lists the patient with upcoming appointments', async () => {
    const res = await callTool(fakeProvider(), 'search_patient', { phone: '(11) 90000-0001' });
    expect(res.text).toContain('patient 1: Lucas Almeida');
    expect(res.text).toContain('appointment 7 [scheduled]');
  });

  it('guides the agent to register a first-time patient when none is found', async () => {
    const res = await callTool(fakeProvider({ searchPatients: async () => [] }), 'search_patient', { name: 'Fulano' });
    expect(res.text).toMatch(/newPatient/);
  });

  it('passes the birth date on to narrow the match', async () => {
    const provider = fakeProvider();
    await callTool(provider, 'search_patient', { phone: '(11) 90000-0001', birthDate: '1960-01-01' });
    expect(provider.searchPatients).toHaveBeenCalledWith({ phone: '(11) 90000-0001', name: undefined, birthDate: '1960-01-01' });
  });

  it('requires phone or name', async () => {
    expect((await callTool(fakeProvider(), 'search_patient')).isError).toBe(true);
  });
});

describe('book_appointment', () => {
  it('books for a registered patient', async () => {
    const provider = fakeProvider();
    const res = await callTool(provider, 'book_appointment', { slotId: 42, patientId: 1 });
    expect(provider.bookAppointment).toHaveBeenCalledWith({ slotId: 42, patientId: 1 });
    expect(res.text).toMatch(/^Booked appointment 7/);
  });

  it('registers a first-time patient', async () => {
    const provider = fakeProvider();
    const newPatient = { name: 'Paciente Novo', phone: '11988887777', birthDate: '1990-05-10' };
    await callTool(provider, 'book_appointment', { slotId: 42, newPatient });
    expect(provider.bookAppointment).toHaveBeenCalledWith({ slotId: 42, patient: newPatient });
  });

  it.each([[{ slotId: 42 }], [{ slotId: 42, patientId: 1, newPatient: { name: 'Fulano', phone: '11988887777', birthDate: '1990-05-10' } }]])(
    'requires exactly one of patientId or newPatient: %j',
    async (args) => {
      const provider = fakeProvider();
      expect((await callTool(provider, 'book_appointment', args)).isError).toBe(true);
      expect(provider.bookAppointment).not.toHaveBeenCalled();
    },
  );

  it('surfaces business errors with their code so the agent can explain them', async () => {
    const res = await callTool(
      fakeProvider({ bookAppointment: async () => Promise.reject(new ProviderError('slot_unavailable', 'Slot 42 is not available')) }),
      'book_appointment',
      { slotId: 42, patientId: 1 },
    );
    expect(res.isError).toBe(true);
    expect(res.text).toBe('Error (slot_unavailable): Slot 42 is not available');
  });
});

describe('appointment changes', () => {
  it('reschedules', async () => {
    const provider = fakeProvider();
    const res = await callTool(provider, 'reschedule_appointment', { appointmentId: 7, newSlotId: 50 });
    expect(provider.rescheduleAppointment).toHaveBeenCalledWith(7, 50);
    expect(res.text).toMatch(/^Rescheduled: appointment 7 \[rescheduled\]/);
  });

  it('cancels', async () => {
    const provider = fakeProvider();
    const res = await callTool(provider, 'cancel_appointment', { appointmentId: 7 });
    expect(provider.cancelAppointment).toHaveBeenCalledWith(7);
    expect(res.text).toMatch(/\[canceled\]/);
  });

  it('confirms', async () => {
    const provider = fakeProvider();
    const res = await callTool(provider, 'confirm_appointment', { appointmentId: 7 });
    expect(provider.confirmAppointment).toHaveBeenCalledWith(7);
    expect(res.text).toMatch(/\[confirmed\]/);
  });
});

describe('HttpScheduleProvider', () => {
  const withFetch = (res: Response) => {
    const fetchFn = vi.fn(async (_url: URL, _init?: RequestInit) => res);
    return { fetchFn, provider: new HttpScheduleProvider('http://api.test', fetchFn as unknown as typeof fetch) };
  };

  it('builds GET query strings from defined filters only', async () => {
    const { fetchFn, provider } = withFetch(Response.json({ slots: [slot] }));
    expect(await provider.findAvailableSlots({ professionalId: 3, date: '2026-12-17' })).toEqual([slot]);
    expect(String(fetchFn.mock.calls[0]![0])).toBe('http://api.test/slots?professionalId=3&date=2026-12-17');
  });

  it('POSTs JSON for changes', async () => {
    const { fetchFn, provider } = withFetch(Response.json(appointment));
    await provider.rescheduleAppointment(7, 50);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toBe('http://api.test/appointments/7/reschedule');
    expect(init).toMatchObject({ method: 'POST', body: '{"slotId":50}' });
  });

  it('reads due reminders and claims one', async () => {
    const due = { ...appointment, patient: { ...appointment.patient, phone: '+5511900000001' } };
    const list = withFetch(Response.json({ appointments: [due] }));
    expect(await list.provider.dueReminders('2026-12-18')).toEqual([due]);
    expect(String(list.fetchFn.mock.calls[0]![0])).toBe('http://api.test/reminders/due?date=2026-12-18');
    const claim = withFetch(Response.json(appointment));
    await claim.provider.claimReminder(7);
    expect(String(claim.fetchFn.mock.calls[0]![0])).toBe('http://api.test/appointments/7/reminder');
  });

  it('turns API error bodies into ProviderError with the API code', async () => {
    const { provider } = withFetch(Response.json({ error: 'invalid_status', message: 'Appointment 7 is canceled' }, { status: 409 }));
    await expect(provider.cancelAppointment(7)).rejects.toMatchObject({ code: 'invalid_status', message: 'Appointment 7 is canceled' });
  });

  it('handles non-JSON errors', async () => {
    const { provider } = withFetch(new Response('bad gateway', { status: 502 }));
    await expect(provider.findAvailableSlots({})).rejects.toMatchObject({ code: 'http_502' });
  });
});
