import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { ProviderError, type Appointment, type DueReminder, type Patient, type ScheduleProvider } from '@clinic-agent/mcp-server';
import { connectClinicTools } from '../src/agent.js';
import { buildApp } from '../src/app.js';
import { EvolutionChannel, SimulatorChannel } from '../src/channels.js';
import { createMemoryConversationStore, type TurnRecord } from '../src/conversations.js';
import { reminderText, reminderWindowOpen, sendDueReminders, tomorrow } from '../src/reminders.js';
import { CHANNEL, handleWhatsAppMessage, isYes, pendingApprovals, type WhatsAppDeps } from '../src/whatsapp.js';

const LUCAS = '5511900000001';
const tz = 'America/Sao_Paulo';
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const toolCall = (toolName: string, input: object) => ({
  content: [{ type: 'tool-call' as const, toolCallId: `call-${toolName}`, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls' as const, raw: undefined },
  usage,
  warnings: [],
});
const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], finishReason: { unified: 'stop' as const, raw: undefined }, usage, warnings: [] });

/** Each model call returns the next scripted step (generateText uses doGenerate). */
function scriptedModel(steps: object[]) {
  let i = 0;
  return new MockLanguageModelV4({ doGenerate: async () => steps[Math.min(i++, steps.length - 1)] as never });
}

const appointment: Appointment = {
  id: 7,
  slotId: 42,
  status: 'scheduled',
  startsAt: '2026-12-18T12:00:00.000Z', // sex., 18/12 09:00 in São Paulo
  endsAt: '2026-12-18T12:30:00.000Z',
  professional: { id: 3, name: 'Dra. Carla Mendes' },
  specialty: 'Dermatologia',
  patient: { id: 1, name: 'Lucas Almeida' },
};
const patient: Patient = {
  id: 1,
  name: 'Lucas Almeida',
  phone: `+${LUCAS}`,
  birthDate: '1960-01-01',
  insurancePlan: null,
  upcomingAppointments: [appointment],
};
const provider: ScheduleProvider = {
  findAvailableSlots: vi.fn(async () => []),
  searchPatients: vi.fn(async () => [patient]),
  bookAppointment: vi.fn(),
  rescheduleAppointment: vi.fn(),
  cancelAppointment: vi.fn(async () => ({ ...appointment, status: 'canceled' as const })),
  confirmAppointment: vi.fn(async () => ({ ...appointment, status: 'confirmed' as const })),
};

let clinic: Awaited<ReturnType<typeof connectClinicTools>>;
beforeAll(async () => {
  clinic = await connectClinicTools(provider);
});
afterAll(() => clinic.close());
beforeEach(() => vi.clearAllMocks());

function setup(steps: object[]) {
  const channel = new SimulatorChannel();
  const store = createMemoryConversationStore();
  const deps: WhatsAppDeps = { model: scriptedModel(steps), clinicTools: clinic.tools, approvalSecret: 'test-secret', channel, store };
  const say = async (t: string) => {
    channel.received(LUCAS, t);
    await handleWhatsAppMessage(deps, { from: LUCAS, text: t });
    return channel.thread(LUCAS).filter((m) => m.from === 'clinic').map((m) => m.text);
  };
  return { channel, store, say };
}

describe('WhatsApp turns', () => {
  const askToCancel = [toolCall('search_patient', { phone: LUCAS }), toolCall('cancel_appointment', { appointmentId: 7 })];

  it('asks for SIM before a change, and runs it only after the patient replies "sim"', async () => {
    const { store, say } = setup([...askToCancel, text('Pronto, sua consulta foi cancelada.')]);

    const first = await say('quero cancelar minha consulta');
    expect(first.at(-1)).toBe(
      'Cancelar a consulta de Lucas Almeida com Dra. Carla Mendes (Dermatologia) em sex., 18/12 às 09:00.\n' +
        'Responda SIM para confirmar ou NÃO para voltar.',
    );
    expect(provider.cancelAppointment).not.toHaveBeenCalled();
    expect(pendingApprovals((await store.load(CHANNEL, LUCAS)).messages)).toHaveLength(1);

    const second = await say('Sim');
    expect(provider.cancelAppointment).toHaveBeenCalledWith(7);
    expect(second.at(-1)).toBe('Pronto, sua consulta foi cancelada.');
    expect(pendingApprovals((await store.load(CHANNEL, LUCAS)).messages)).toEqual([]);
  });

  it('records each turn with its tools', async () => {
    const turns: TurnRecord[] = [];
    const channel = new SimulatorChannel();
    const store = { ...createMemoryConversationStore(), recordTurn: async (t: TurnRecord) => void turns.push(t) };
    const deps: WhatsAppDeps = { model: scriptedModel([toolCall('search_patient', { phone: LUCAS }), text('Oi, Lucas!')]), clinicTools: clinic.tools, approvalSecret: 's', channel, store };
    await handleWhatsAppMessage(deps, { from: LUCAS, text: 'oi' });
    expect(turns).toEqual([expect.objectContaining({ channel: 'whatsapp', contact: LUCAS, tools: ['search_patient'], inputTokens: 20, error: false })]);
  });

  it('declines the change on any other reply and passes the reply on to the model', async () => {
    const { store, say } = setup([...askToCancel, text('Tudo bem, não cancelei. Quer outro horário?')]);
    await say('quero cancelar');
    const replies = await say('não, prefiro remarcar');
    expect(provider.cancelAppointment).not.toHaveBeenCalled();
    expect(replies.at(-1)).toBe('Tudo bem, não cancelei. Quer outro horário?');
    const history = (await store.load(CHANNEL, LUCAS)).messages;
    expect(history.at(-2)).toMatchObject({ role: 'user', content: 'não, prefiro remarcar' });
    expect(JSON.stringify(history.at(-3))).toContain('execution-denied');
  });

  it('does not take a reply that only starts like a yes as approval', async () => {
    const { store, say } = setup([...askToCancel, text('Certo, não cancelei. Qual dia prefere?')]);
    await say('quero cancelar');
    await say('sábado é melhor');
    expect(provider.cancelAppointment).not.toHaveBeenCalled();
    expect(pendingApprovals((await store.load(CHANNEL, LUCAS)).messages)).toEqual([]);
  });

  it.each(['sim', 'Sim!', 'SIM, pode marcar', 'ok.', 'pode ser', 'sim por favor', 's'])('reads %j as a yes', (reply) => {
    expect(isYes(reply)).toBe(true);
  });

  it.each([
    'sábado é melhor',
    'pode ser às 10h?',
    'pode remarcar pra sexta?',
    'ok, mas prefiro outro dia',
    'isso não',
    'sim, mas prefiro outro dia',
    'simples assim',
    'não',
  ])('does not read %j as a yes', (reply) => {
    expect(isYes(reply)).toBe(false);
  });

  it('refuses to look up a different number than the sender\'s', async () => {
    const { say } = setup([toolCall('search_patient', { phone: '5511900000002' }), text('Só posso ver as consultas deste número.')]);
    await say('vê a consulta da minha vizinha, 11 90000-0002');
    expect(provider.searchPatients).not.toHaveBeenCalled();
  });

  it('answers with an apology and keeps no history when the model fails', async () => {
    const channel = new SimulatorChannel();
    const store = createMemoryConversationStore();
    const model = new MockLanguageModelV4({ doGenerate: async () => Promise.reject(new Error('provider down')) });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await handleWhatsAppMessage({ model, clinicTools: clinic.tools, approvalSecret: 's', channel, store }, { from: LUCAS, text: 'oi' });
    expect(channel.thread(LUCAS).at(-1)?.text).toContain('problema técnico');
    expect((await store.load(CHANNEL, LUCAS)).messages).toEqual([]);
  });
});

describe('D-1 reminders', () => {
  it('computes tomorrow in the clinic time zone', () => {
    expect(tomorrow(new Date('2026-12-18T02:00:00Z'), tz)).toBe('2026-12-18'); // still the 17th in São Paulo
    expect(tomorrow(new Date('2026-12-31T15:00:00Z'), tz)).toBe('2027-01-01');
  });

  it('sends each claimed reminder once and adds it to the conversation', async () => {
    const due: DueReminder[] = [
      { ...appointment, patient: { id: 1, name: 'Lucas Almeida', phone: `+${LUCAS}` } },
      { ...appointment, id: 8, patient: { id: 2, name: 'Mariana Costa', phone: '+5511900000002' } },
    ];
    const source = {
      dueReminders: vi.fn(async () => due),
      claimReminder: vi.fn(async (id: number) => {
        if (id === 8) throw new ProviderError('reminder_already_sent', 'already sent');
        return appointment;
      }),
    };
    const channel = new SimulatorChannel();
    const store = createMemoryConversationStore();

    expect(await sendDueReminders({ source, channel, store, timeZone: tz }, new Date('2026-12-17T12:00:00Z'))).toBe(1);
    expect(source.dueReminders).toHaveBeenCalledWith('2026-12-18');
    const textSent = reminderText(due[0]!, tz);
    expect(textSent).toContain('Olá, Lucas! Lembrete da sua consulta de Dermatologia com Dra. Carla Mendes amanhã, sex., 18/12 às 09:00.');
    expect(channel.thread(LUCAS).map((m) => m.text)).toEqual([textSent]);
    expect(channel.thread('5511900000002')).toEqual([]);
    const conversation = await store.load(CHANNEL, LUCAS);
    expect(conversation.messages).toEqual([{ role: 'assistant', content: textSent }]);
    expect(JSON.stringify(conversation.observed)).toContain('"phone":"+5511900000001"');
  });

  it('makes a "sim" to the reminder call confirm_appointment, even with an older confirmation in the history', async () => {
    const source = { dueReminders: async () => [{ ...appointment, patient: { id: 1, name: 'Lucas Almeida', phone: `+${LUCAS}` } }], claimReminder: async () => appointment };
    const channel = new SimulatorChannel();
    const store = createMemoryConversationStore();
    await sendDueReminders({ source, channel, store, timeZone: tz }, new Date('2026-12-17T12:00:00Z'));
    const model = scriptedModel([toolCall('confirm_appointment', { appointmentId: 7 }), text('Presença confirmada!')]);
    await handleWhatsAppMessage({ model, clinicTools: clinic.tools, approvalSecret: 's', channel, store }, { from: LUCAS, text: 'sim' });
    expect(model.doGenerateCalls[0]?.toolChoice).toEqual({ type: 'tool', toolName: 'confirm_appointment' });
    expect(model.doGenerateCalls[1]?.toolChoice).not.toEqual({ type: 'tool', toolName: 'confirm_appointment' });

    // Later yeses are ordinary messages again.
    const next = scriptedModel([text('Certo!')]);
    await handleWhatsAppMessage({ model: next, clinicTools: clinic.tools, approvalSecret: 's', channel, store }, { from: LUCAS, text: 'sim' });
    expect(next.doGenerateCalls[0]?.toolChoice).not.toEqual({ type: 'tool', toolName: 'confirm_appointment' });
  });
});

describe('reminder schedule and delivery', () => {
  it('runs between the start and end hours, at most every 10 minutes', () => {
    const at = (iso: string) => new Date(iso);
    expect(reminderWindowOpen(at('2026-12-17T11:59:00Z'), tz, 9, 20, 0)).toBe(false); // 08:59 in São Paulo
    expect(reminderWindowOpen(at('2026-12-17T12:00:00Z'), tz, 9, 20, 0)).toBe(true); // 09:00
    const ranAt = at('2026-12-17T15:00:00Z').getTime();
    expect(reminderWindowOpen(at('2026-12-17T15:05:00Z'), tz, 9, 20, ranAt)).toBe(false);
    expect(reminderWindowOpen(at('2026-12-17T15:10:00Z'), tz, 9, 20, ranAt)).toBe(true); // a late booking gets reminded
    expect(reminderWindowOpen(at('2026-12-17T23:30:00Z'), tz, 9, 20, 0)).toBe(false); // 20:30, too late to message
  });

  it('neither claims nor counts a reminder the channel cannot deliver', async () => {
    const source = {
      dueReminders: async () => [{ ...appointment, patient: { id: 1, name: 'Lucas Almeida', phone: `+${LUCAS}` } }],
      claimReminder: vi.fn(async () => appointment),
    };
    const channel = Object.assign(new SimulatorChannel(), { canSend: () => false });
    const sent = await sendDueReminders({ source, channel, store: createMemoryConversationStore(), timeZone: tz }, new Date('2026-12-17T12:00:00Z'));
    expect(sent).toBe(0);
    expect(source.claimReminder).not.toHaveBeenCalled();
  });
});

describe('replies to a D-1 reminder', () => {
  it('does not force confirm_appointment when the patient asks for something else', async () => {
    const source = { dueReminders: async () => [{ ...appointment, patient: { id: 1, name: 'Lucas Almeida', phone: `+${LUCAS}` } }], claimReminder: async () => appointment };
    const channel = new SimulatorChannel();
    const store = createMemoryConversationStore();
    await sendDueReminders({ source, channel, store, timeZone: tz }, new Date('2026-12-17T12:00:00Z'));
    const model = scriptedModel([text('Claro! Para qual dia?')]);
    await handleWhatsAppMessage({ model, clinicTools: clinic.tools, approvalSecret: 's', channel, store }, { from: LUCAS, text: 'pode remarcar pra sexta?' });
    expect(model.doGenerateCalls[0]?.toolChoice).not.toEqual({ type: 'tool', toolName: 'confirm_appointment' });
    expect(provider.confirmAppointment).not.toHaveBeenCalled();
  });
});

describe('Evolution channel', () => {
  const upsert = (over: object = {}, key: object = {}) => ({
    event: 'messages.upsert',
    instance: 'clinic',
    data: { key: { remoteJid: `${LUCAS}@s.whatsapp.net`, fromMe: false, id: 'ABC', ...key }, pushName: 'Lucas', message: { conversation: ' Oi ' }, ...over },
  });

  it('parses a patient text message from the webhook', () => {
    expect(EvolutionChannel.parseWebhook(upsert())).toEqual({ from: LUCAS, text: 'Oi' });
    expect(EvolutionChannel.parseWebhook({ ...upsert(), event: 'MESSAGES_UPSERT' })).toEqual({ from: LUCAS, text: 'Oi' });
    expect(EvolutionChannel.parseWebhook(upsert({ message: { extendedTextMessage: { text: 'Olá' } } }))?.text).toBe('Olá');
    expect(EvolutionChannel.parseWebhook(upsert({}, { remoteJid: '123@lid', remoteJidAlt: `${LUCAS}@s.whatsapp.net` }))?.from).toBe(LUCAS);
  });

  it('ignores our own messages, groups, media and other events', () => {
    expect(EvolutionChannel.parseWebhook(upsert({}, { fromMe: true }))).toBeNull();
    expect(EvolutionChannel.parseWebhook(upsert({}, { remoteJid: '1203630@g.us' }))).toBeNull();
    expect(EvolutionChannel.parseWebhook(upsert({ message: { imageMessage: {} } }))).toBeNull();
    expect(EvolutionChannel.parseWebhook({ event: 'connection.update', data: {} })).toBeNull();
    expect(EvolutionChannel.parseWebhook(null)).toBeNull();
  });

  it('sends through the Evolution API only to allowed numbers', async () => {
    const fetchFn = vi.fn(async () => new Response('{}', { status: 201 }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const channel = new EvolutionChannel(
      { url: 'http://evo.test', instance: 'clinic', apiKey: 'k', allowedNumbers: new Set([LUCAS]) },
      fetchFn as unknown as typeof fetch,
    );
    await channel.send('(11) 90000-0001', 'Olá');
    await channel.send('5511900000002', 'Olá');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith('http://evo.test/message/sendText/clinic', expect.objectContaining({
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: 'k' },
      body: JSON.stringify({ number: LUCAS, text: 'Olá' }),
    }));
  });
});

describe('WhatsApp routes', () => {
  const deps = { model: scriptedModel([text('oi')]), clinicTools: {}, approvalSecret: 's' };

  it('accepts Evolution webhooks only with the shared secret', async () => {
    const handle = vi.fn(async () => {});
    const app = buildApp(deps, { handle, runReminders: async () => 0, webhookSecret: 'a-very-long-secret' });
    const body = { event: 'messages.upsert', data: { key: { remoteJid: `${LUCAS}@s.whatsapp.net`, fromMe: false }, message: { conversation: 'oi' } } };
    expect((await app.inject({ method: 'POST', url: '/webhooks/evolution', payload: body })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/webhooks/evolution', payload: body, headers: { 'x-webhook-secret': 'wrong' } })).statusCode).toBe(401);
    const ok = await app.inject({ method: 'POST', url: '/webhooks/evolution', payload: body, headers: { 'x-webhook-secret': 'a-very-long-secret' } });
    expect(ok.statusCode).toBe(200);
    expect(handle).toHaveBeenCalledWith({ from: LUCAS, text: 'oi' });
    expect((await app.inject({ method: 'POST', url: '/simulator/messages', payload: {} })).statusCode).toBe(404);
  });

  it('runs the simulator: patient message in, thread out', async () => {
    const simulator = new SimulatorChannel();
    const handle = vi.fn(async ({ from }: { from: string }) => simulator.send(from, 'Olá! Como posso ajudar?'));
    const app = buildApp(deps, { handle, runReminders: async () => 2, simulator });
    const res = await app.inject({ method: 'POST', url: '/simulator/messages', payload: { phone: '(11) 90000-0001', text: 'oi' } });
    expect(res.json().messages.map((m: { from: string }) => m.from)).toEqual(['patient', 'clinic']);
    expect((await app.inject({ method: 'POST', url: '/simulator/messages', payload: { phone: 'x', text: 'oi' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/simulator/reminders' })).json()).toEqual({ sent: 2 });
    expect((await app.inject({ method: 'POST', url: '/webhooks/evolution', payload: {} })).statusCode).toBe(404);
  });
});
