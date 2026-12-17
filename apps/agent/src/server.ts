import { randomBytes } from 'node:crypto';
import { HttpScheduleProvider } from '@clinic-agent/mcp-server';
import { connectClinicTools, defaultModel } from './agent.js';
import { createLimiter } from './limits.js';
import { buildApp } from './app.js';
import { phoneKey } from './approval.js';
import { EvolutionChannel, SimulatorChannel, type Channel } from './channels.js';
import { createPgConversationStore } from './conversations.js';
import { env } from './env.js';
import { startDailyJobs, sendDueReminders } from './reminders.js';
import { handleWhatsAppMessage } from './whatsapp.js';

const api = new HttpScheduleProvider(env.clinicApiUrl);
const clinic = await connectClinicTools(api);
const store = await createPgConversationStore(env.databaseUrl);
const deps = {
  model: defaultModel(),
  clinicTools: clinic.tools,
  approvalSecret: env.approvalSecret || randomBytes(32).toString('base64'),
  store,
};

const { whatsapp: wa } = env;
let channel: Channel;
let simulator: SimulatorChannel | undefined;
if (wa.channel === 'evolution') {
  if (!wa.evolutionApiKey || wa.webhookSecret.length < 16) {
    throw new Error('WHATSAPP_CHANNEL=evolution needs EVOLUTION_API_KEY and an EVOLUTION_WEBHOOK_SECRET of 16+ characters');
  }
  channel = new EvolutionChannel({
    url: wa.evolutionUrl,
    instance: wa.evolutionInstance,
    apiKey: wa.evolutionApiKey,
    allowedNumbers: new Set(wa.allowedNumbers.map(phoneKey)),
  });
} else {
  channel = simulator = new SimulatorChannel();
}

const whatsappDeps = { ...deps, channel };
const reminderDeps = { source: api, channel, store, timeZone: env.timeZone };
const app = buildApp(deps, {
  handle: (msg) => handleWhatsAppMessage(whatsappDeps, msg),
  runReminders: () => sendDueReminders(reminderDeps),
  simulator,
  webhookSecret: wa.channel === 'evolution' ? wa.webhookSecret : undefined,
}, { sql: store.sql, password: env.dashboardPassword, clinicApiUrl: env.clinicApiUrl, timeZone: env.timeZone },
  createLimiter({ perIp: env.limitPerIp, windowMs: 10 * 60_000, daily: env.dailyMessageLimit }));
if (env.dashboardPassword && env.dashboardPassword.length < 12) throw new Error('DASHBOARD_PASSWORD must have 12+ characters');
const stopJobs = startDailyJobs({
  ...reminderDeps,
  hour: env.reminderHour,
  untilHour: env.reminderUntilHour,
  retentionDays: env.retentionDays,
});
app.addHook('onClose', async () => {
  stopJobs();
  await clinic.close();
  await store.close();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close());

await app.listen({ port: env.port, host: '0.0.0.0' });
app.log.info(`LLM: ${env.provider}/${env.model} · WhatsApp: ${wa.channel} · D-1 reminders ${env.reminderHour}:00–${env.reminderUntilHour}:00`);
