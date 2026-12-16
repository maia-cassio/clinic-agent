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

/** What the agent needs from a clinic's scheduling system. Implement it to plug in a real ERP. */
export interface ScheduleProvider {
  findAvailableSlots(query: SlotQuery): Promise<Slot[]>;
}

/** Talks to the fictitious clinic REST API in apps/api. */
export class HttpScheduleProvider implements ScheduleProvider {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async findAvailableSlots(query: SlotQuery): Promise<Slot[]> {
    const url = new URL('/slots', this.baseUrl);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));

    const res = await this.fetchFn(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Clinic API ${res.status}: ${await res.text()}`);
    return ((await res.json()) as { slots: Slot[] }).slots;
  }
}
