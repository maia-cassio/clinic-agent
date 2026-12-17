export interface SlotQuery {
  professionalId?: number;
  specialty?: string;
  date?: string; // YYYY-MM-DD in the clinic's time zone
}

export interface Slot {
  id: number;
  startsAt: string; // ISO 8601
  endsAt: string;
  professional: { id: number; name: string };
  specialty: string;
}

export type AppointmentStatus = 'scheduled' | 'confirmed' | 'rescheduled' | 'canceled' | 'no_show';

export interface Appointment extends Omit<Slot, 'id'> {
  id: number;
  slotId: number;
  status: AppointmentStatus;
  patient: { id: number; name: string };
}

export interface Patient {
  id: number;
  name: string;
  phone: string;
  birthDate: string;
  insurancePlan: string | null;
  upcomingAppointments: Appointment[];
}

export interface NewPatient {
  name: string;
  phone: string;
  birthDate: string; // YYYY-MM-DD
}

export interface PatientQuery {
  phone?: string;
  name?: string;
  /** YYYY-MM-DD; narrows the match, e.g. to check who is on the other side of a web chat. */
  birthDate?: string;
}

export type BookingRequest = { slotId: number } & ({ patientId: number } | { patient: NewPatient });

/** What the agent needs from a clinic's scheduling system. Implement it to plug in a real ERP. */
export interface ScheduleProvider {
  findAvailableSlots(query: SlotQuery): Promise<Slot[]>;
  searchPatients(query: PatientQuery): Promise<Patient[]>;
  bookAppointment(request: BookingRequest): Promise<Appointment>;
  rescheduleAppointment(appointmentId: number, slotId: number): Promise<Appointment>;
  cancelAppointment(appointmentId: number): Promise<Appointment>;
  confirmAppointment(appointmentId: number): Promise<Appointment>;
}

/** An appointment due for its D-1 reminder, with the phone to send it to. */
export type DueReminder = Appointment & { patient: { id: number; name: string; phone: string } };

/** What the reminder job needs from the schedule; kept apart from ScheduleProvider because no MCP tool uses it. */
export interface ReminderSource {
  dueReminders(date: string): Promise<DueReminder[]>;
  /** Marks the reminder sent; rejects with ProviderError("reminder_already_sent") if another run got there first. */
  claimReminder(appointmentId: number): Promise<Appointment>;
}

/** A business error the provider reports (e.g. `slot_unavailable`); the agent can explain it to the patient. */
export class ProviderError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Talks to the fictitious clinic REST API in apps/api. */
export class HttpScheduleProvider implements ScheduleProvider, ReminderSource {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async request<T>(method: 'GET' | 'POST', path: string, params?: object): Promise<T> {
    const url = new URL(path, this.baseUrl);
    const init: RequestInit = { method, signal: AbortSignal.timeout(10_000) };
    if (method === 'GET') {
      for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    } else {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(params ?? {});
    }

    const res = await this.fetchFn(url, init);
    if (!res.ok) {
      const text = await res.text();
      let body: { error?: string; message?: string } = {};
      try {
        body = JSON.parse(text);
      } catch {}
      throw new ProviderError(body.error ?? `http_${res.status}`, body.message ?? `Clinic API ${res.status}: ${text}`);
    }
    return (await res.json()) as T;
  }

  async findAvailableSlots(query: SlotQuery) {
    return (await this.request<{ slots: Slot[] }>('GET', '/slots', query)).slots;
  }
  async searchPatients(query: PatientQuery) {
    return (await this.request<{ patients: Patient[] }>('GET', '/patients', query)).patients;
  }
  bookAppointment(request: BookingRequest) {
    return this.request<Appointment>('POST', '/appointments', request);
  }
  rescheduleAppointment(appointmentId: number, slotId: number) {
    return this.request<Appointment>('POST', `/appointments/${appointmentId}/reschedule`, { slotId });
  }
  cancelAppointment(appointmentId: number) {
    return this.request<Appointment>('POST', `/appointments/${appointmentId}/cancel`);
  }
  confirmAppointment(appointmentId: number) {
    return this.request<Appointment>('POST', `/appointments/${appointmentId}/confirm`);
  }
  async dueReminders(date: string) {
    return (await this.request<{ appointments: DueReminder[] }>('GET', '/reminders/due', { date })).appointments;
  }
  async claimReminder(appointmentId: number) {
    return this.request<Appointment>('POST', `/appointments/${appointmentId}/reminder`);
  }
}
