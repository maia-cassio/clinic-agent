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
    // Not claimed either, so the dashboard doesn't count a reminder nobody received as unanswered.
    if (deps.channel.canSend?.(appointment.patient.phone) === false) continue;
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

const RERUN_MS = 10 * 60_000;

/** Whether the reminder job should run now: between `from` and `until` (clinic hours), at most every `RERUN_MS`. */
export function reminderWindowOpen(now: Date, timeZone: string, from: number, until: number, lastRunAt: number) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  return hour >= from && hour < until && now.getTime() - lastRunAt >= RERUN_MS;
}

/**
 * From `hour` until `untilHour` (clinic time), every 10 minutes: sends the D-1 reminders still due, so an appointment
 * booked for tomorrow after the first run is reminded too (the API claim keeps it to one reminder each). Once a day it
 * also purges conversations past the retention window.
 */
export function startDailyJobs(deps: ReminderDeps & { hour: number; untilHour?: number; retentionDays: number }) {
  let lastReminders = 0;
  let lastPurge = '';
  const tick = async () => {
    const now = new Date();
    try {
      if (reminderWindowOpen(now, deps.timeZone, deps.hour, deps.untilHour ?? 20, lastReminders)) {
        lastReminders = now.getTime();
        const sent = await sendDueReminders(deps, now);
        if (sent) console.info(`[reminders] sent ${sent} D-1 reminders`);
      }
      const today = isoDay(now, deps.timeZone);
      if (today !== lastPurge) {
        lastPurge = today;
        console.info(`[retention] deleted ${await deps.store.purgeOlderThan(deps.retentionDays)} idle conversations`);
      }
    } catch (err) {
      lastReminders = 0; // try again next minute
      lastPurge = '';
      console.error('[reminders] run failed', err);
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 60_000);
  return () => clearInterval(timer);
}
