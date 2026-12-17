import { ProviderError, type DueReminder, type ReminderSource } from '@clinic-agent/mcp-server';
import { phoneKey } from './approval.js';
import type { Channel } from './channels.js';
import type { ConversationStore } from './conversations.js';
import { CHANNEL, enqueue } from './whatsapp.js';

export interface ReminderDeps {
  source: ReminderSource;
  channel: Channel;
  store: ConversationStore;
  timeZone: string;
}

const isoDay = (d: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(d);

/** The clinic-time-zone date after `now`, as YYYY-MM-DD. */
export function tomorrow(now: Date, timeZone: string) {
  const [y, m, d] = isoDay(now, timeZone).split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

export function reminderText(a: DueReminder, timeZone: string) {
  const firstName = a.patient.name.split(' ')[0];
  const when = new Intl.DateTimeFormat('pt-BR', { timeZone, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    .format(new Date(a.startsAt))
    .replace(/,\s(\d{2}:\d{2})$/, ' às $1');
  return (
    `Olá, ${firstName}! Lembrete da sua consulta de ${a.specialty} com ${a.professional.name} amanhã, ${when}.\n` +
    'Responda SIM para confirmar presença, ou me diga se precisa remarcar ou cancelar.'
  );
}

/**
 * Sends the D-1 reminder for every appointment tomorrow that is still unconfirmed. Each one is claimed in the API
 * before sending, so overlapping runs or restarts never send it twice; if sending fails after the claim, that
 * reminder is skipped rather than retried (at most once beats spamming a patient).
 */
export async function sendDueReminders(deps: ReminderDeps, now = new Date()) {
  let sent = 0;
  for (const appointment of await deps.source.dueReminders(tomorrow(now, deps.timeZone))) {
    try {
      await deps.source.claimReminder(appointment.id);
    } catch (err) {
      if (err instanceof ProviderError && err.code === 'reminder_already_sent') continue;
      throw err;
    }
    const contact = phoneKey(appointment.patient.phone);
    const text = reminderText(appointment, deps.timeZone);
    try {
      // The reminder goes into the conversation, so a reply like "sim" or "preciso remarcar" has its context.
      await enqueue(contact, async () => {
        const conversation = await deps.store.load(CHANNEL, contact);
        await deps.store.save(CHANNEL, contact, {
          messages: [...conversation.messages, { role: 'assistant', content: text }],
          // Lets the guardrail accept confirm_appointment for this appointment straight from a "sim".
          observed: [...conversation.observed, { patients: [{ ...appointment.patient, upcomingAppointments: [appointment] }], reminderFor: appointment.id }],
        });
        await deps.channel.send(contact, text);
      });
      sent++;
    } catch (err) {
      console.error(`[reminders] appointment ${appointment.id} not sent`, err);
    }
  }
  return sent;
}

/**
 * Once a day, at or after `hour` (clinic time): sends reminders and purges conversations past the retention window.
 * Checks every minute, so a restart after that hour still runs that day; the API claim keeps it idempotent.
 */
export function startDailyJobs(deps: ReminderDeps & { hour: number; retentionDays: number }) {
  let lastRun = '';
  const tick = async () => {
    const now = new Date();
    const today = isoDay(now, deps.timeZone);
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: deps.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));
    if (today === lastRun || hour < deps.hour) return;
    lastRun = today;
    try {
      console.info(`[reminders] sent ${await sendDueReminders(deps, now)} D-1 reminders`);
      console.info(`[retention] deleted ${await deps.store.purgeOlderThan(deps.retentionDays)} idle conversations`);
    } catch (err) {
      lastRun = ''; // try again next minute
      console.error('[reminders] run failed', err);
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 60_000);
  return () => clearInterval(timer);
}
