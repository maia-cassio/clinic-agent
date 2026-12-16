import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ScheduleProvider } from './provider.js';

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

export function createServer(provider: ScheduleProvider) {
  const server = new McpServer({ name: 'clinic-agent', version: '0.1.0' });

  server.registerTool(
    'find_available_slots',
    {
      title: 'Find available appointment slots',
      description:
        'Lists open appointment slots at the clinic. Always call this before offering a time to a patient; never invent times. ' +
        `Times are in ${TIME_ZONE}. Filter by professional, specialty (e.g. "Cardiologia", "Dermatologia", "Pediatria") and/or date.`,
      inputSchema: {
        professionalId: z.number().int().positive().optional().describe('Professional id'),
        specialty: z.string().min(1).optional().describe('Specialty name in Portuguese, e.g. "Cardiologia"'),
        date: z.iso.date().optional().describe('Local date, YYYY-MM-DD'),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const slots = await provider.findAvailableSlots(args);
        const text = slots.length
          ? slots
              .map((s) => `- slot ${s.id}: ${fmt.format(new Date(s.startsAt))} · ${s.professional.name} (${s.specialty}, id ${s.professional.id})`)
              .join('\n')
          : 'No available slots match these filters.';
        return { content: [{ type: 'text', text }], structuredContent: { slots } };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: `Could not fetch slots: ${(err as Error).message}` }] };
      }
    },
  );

  return server;
}
