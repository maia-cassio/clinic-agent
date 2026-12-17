import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { simulateReadableStream, type UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { Patient, ScheduleProvider } from '@clinic-agent/mcp-server';
import { connectClinicTools, respond, type AgentDeps } from '../src/agent.js';
import { buildApp } from '../src/app.js';
import { buildInstructions } from '../src/prompt.js';

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const finish = (unified: 'stop' | 'tool-calls') => ({ type: 'finish' as const, finishReason: { unified, raw: undefined }, usage });

const toolCallStep = (toolName: string, input: object) => [
  { type: 'tool-call' as const, toolCallId: `call-${toolName}`, toolName, input: JSON.stringify(input) },
  finish('tool-calls'),
];
const textStep = (text: string) => [
  { type: 'text-start' as const, id: 't' },
  { type: 'text-delta' as const, id: 't', delta: text },
  { type: 'text-end' as const, id: 't' },
  finish('stop'),
];

/** A scripted model: each call to the model streams the next step. */
function scriptedModel(steps: object[][]) {
  let i = 0;
  return new MockLanguageModelV4({
    doStream: async () => ({ stream: simulateReadableStream({ chunks: steps[Math.min(i++, steps.length - 1)] as never[] }) }),
  });
}

const patient: Patient = {
  id: 1,
  name: 'Lucas Almeida',
  phone: '+5511900000001',
  birthDate: '1960-01-01',
  insurancePlan: null,
  upcomingAppointments: [],
};
const provider: ScheduleProvider = {
  findAvailableSlots: vi.fn(async () => []),
  searchPatients: vi.fn(async () => [patient]),
  bookAppointment: vi.fn(),
  rescheduleAppointment: vi.fn(),
  cancelAppointment: vi.fn(),
  confirmAppointment: vi.fn(),
};

const userMessage = (text: string): UIMessage => ({ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] });

let clinic: Awaited<ReturnType<typeof connectClinicTools>>;
beforeAll(async () => {
  clinic = await connectClinicTools(provider);
});
afterAll(() => clinic.close());

describe('buildInstructions', () => {
  it('anchors relative dates to the clinic time zone', () => {
    // 02:00 UTC on Dec 18 is still Dec 17 in São Paulo.
    const text = buildInstructions({ now: new Date('2026-12-18T02:00:00Z'), timeZone: 'America/Sao_Paulo', clinicName: 'Clínica X' });
    expect(text).toContain('(2026-12-17)');
    expect(text).toContain('23:00');
    expect(text).toContain('Clínica X');
  });
});

describe('respond', () => {
  it('exposes the six MCP tools plus transfer_to_human to the model', async () => {
    const model = scriptedModel([textStep('Olá!')]);
    const result = await respond({ model, clinicTools: clinic.tools }, [userMessage('oi')]);
    await result.consumeStream?.();
    await result.text;
    const tools = (model.doStreamCalls[0]!.tools ?? []).map((t) => t.name).sort();
    expect(tools).toEqual([
      'book_appointment',
      'cancel_appointment',
      'confirm_appointment',
      'find_available_slots',
      'reschedule_appointment',
      'search_patient',
      'transfer_to_human',
    ]);
  });

  it('runs a tool through the MCP server and continues to a final answer', async () => {
    const model = scriptedModel([toolCallStep('search_patient', { phone: '(11) 90000-0001' }), textStep('Encontrei seu cadastro, Lucas.')]);
    const deps: AgentDeps = { model, clinicTools: clinic.tools, now: () => new Date('2026-12-17T12:00:00Z') };
    const result = await respond(deps, [userMessage('Meu telefone é (11) 90000-0001')]);

    expect(await result.text).toBe('Encontrei seu cadastro, Lucas.');
    expect(provider.searchPatients).toHaveBeenCalledWith({ phone: '(11) 90000-0001', name: undefined });
    expect(model.doStreamCalls).toHaveLength(2);
    // The second model call sees the tool result coming back from the MCP server.
    expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain('patient 1: Lucas Almeida');
  });

  it('lets the model hand off to a human', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const model = scriptedModel([
      toolCallStep('transfer_to_human', { reason: 'medical_question', summary: 'Paciente pergunta sobre dose de remédio' }),
      textStep('Vou te passar para a equipe.'),
    ]);
    const result = await respond({ model, clinicTools: clinic.tools }, [userMessage('Posso tomar 2 comprimidos?')]);
    expect(await result.text).toBe('Vou te passar para a equipe.');
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('[handoff] medical_question'));
    spy.mockRestore();
  });
});

describe('POST /chat', () => {
  const app = buildApp({ model: scriptedModel([textStep('Olá! Como posso ajudar?')]), clinicTools: {} });
  afterAll(() => app.close());

  it('streams the reply as a UI message stream', async () => {
    const res = await app.inject({ method: 'POST', url: '/chat', payload: { messages: [userMessage('oi')] } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.body).toContain('Olá! Como posso ajudar?');
  });

  it.each([[{}], [{ messages: 'oi' }], [{ messages: [{ role: 'user' }] }]])('rejects invalid body %j', async (payload) => {
    const res = await app.inject({ method: 'POST', url: '/chat', payload });
    expect(res.statusCode).toBe(400);
  });

  it('refuses very long conversations', async () => {
    const messages = Array.from({ length: 61 }, (_, i) => userMessage(`msg ${i}`));
    expect((await app.inject({ method: 'POST', url: '/chat', payload: { messages } })).statusCode).toBe(413);
  });
});
