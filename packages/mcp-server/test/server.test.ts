import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer, HttpScheduleProvider, type ScheduleProvider, type Slot } from '../src/server.js';

const slot: Slot = {
  id: 42,
  startsAt: '2026-12-17T12:00:00.000Z', // 09:00 in São Paulo
  endsAt: '2026-12-17T12:30:00.000Z',
  professional: { id: 3, name: 'Dra. Carla Mendes' },
  specialty: 'Dermatologia',
};

async function connect(provider: ScheduleProvider) {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([createServer(provider).connect(serverT), client.connect(clientT)]);
  return client;
}

describe('find_available_slots tool', () => {
  it('is listed', async () => {
    const client = await connect({ findAvailableSlots: async () => [] });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['find_available_slots']);
  });

  it('passes filters to the provider and formats slots in local time', async () => {
    const findAvailableSlots = vi.fn(async () => [slot]);
    const client = await connect({ findAvailableSlots });
    const res = await client.callTool({
      name: 'find_available_slots',
      arguments: { specialty: 'Dermatologia', date: '2026-12-17' },
    });
    expect(findAvailableSlots).toHaveBeenCalledWith({ specialty: 'Dermatologia', date: '2026-12-17' });
    const text = (res.content as { text: string }[])[0]!.text;
    expect(text).toContain('slot 42');
    expect(text).toContain('09:00');
    expect(text).toContain('Dra. Carla Mendes');
    expect(res.structuredContent).toEqual({ slots: [slot] });
  });

  it('says so when nothing matches', async () => {
    const client = await connect({ findAvailableSlots: async () => [] });
    const res = await client.callTool({ name: 'find_available_slots', arguments: {} });
    expect((res.content as { text: string }[])[0]!.text).toMatch(/No available slots/);
  });

  it('returns a tool error instead of throwing when the API fails', async () => {
    const client = await connect({ findAvailableSlots: async () => Promise.reject(new Error('boom')) });
    const res = await client.callTool({ name: 'find_available_slots', arguments: {} });
    expect(res.isError).toBe(true);
  });

  it('rejects an invalid date before reaching the provider', async () => {
    const findAvailableSlots = vi.fn(async () => []);
    const client = await connect({ findAvailableSlots });
    const res = await client.callTool({ name: 'find_available_slots', arguments: { date: 'amanhã' } });
    expect(res.isError).toBe(true);
    expect(findAvailableSlots).not.toHaveBeenCalled();
  });
});

describe('HttpScheduleProvider', () => {
  it('builds the query string from defined filters only', async () => {
    const fetchFn = vi.fn(async () => Response.json({ slots: [slot] }));
    const provider = new HttpScheduleProvider('http://api.test', fetchFn as unknown as typeof fetch);
    expect(await provider.findAvailableSlots({ professionalId: 3, date: '2026-12-17' })).toEqual([slot]);
    expect(String((fetchFn.mock.calls[0] as unknown[])[0])).toBe('http://api.test/slots?professionalId=3&date=2026-12-17');
  });

  it('throws with the API status on non-2xx', async () => {
    const fetchFn = vi.fn(async () => new Response('bad', { status: 400 }));
    const provider = new HttpScheduleProvider('http://api.test', fetchFn as unknown as typeof fetch);
    await expect(provider.findAvailableSlots({})).rejects.toThrow('Clinic API 400');
  });
});
