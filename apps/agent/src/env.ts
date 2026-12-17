import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const DEFAULT_MODELS = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-5', google: 'gemini-3.5-flash-lite' } as const;
type Provider = keyof typeof DEFAULT_MODELS;

const provider = (process.env.LLM_PROVIDER || 'anthropic') as Provider;
if (!(provider in DEFAULT_MODELS)) {
  throw new Error(`LLM_PROVIDER must be one of ${Object.keys(DEFAULT_MODELS).join(', ')}; got "${provider}"`);
}

const channel = (process.env.WHATSAPP_CHANNEL || 'simulator') as 'simulator' | 'evolution';
if (!['simulator', 'evolution'].includes(channel)) throw new Error('WHATSAPP_CHANNEL must be simulator or evolution');

export const env = {
  provider,
  model: process.env.LLM_MODEL || DEFAULT_MODELS[provider],
  port: Number(process.env.AGENT_PORT ?? 3000),
  clinicApiUrl: process.env.CLINIC_API_URL ?? 'http://localhost:3333',
  clinicName: process.env.CLINIC_NAME ?? 'Clínica Horizonte',
  timeZone: 'America/Sao_Paulo',
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://clinic:clinic@localhost:5432/clinic',
  /** Empty = a random key per process: approvals then don't survive a restart, which is fine for one instance. */
  approvalSecret: process.env.TOOL_APPROVAL_SECRET || '',
  /** Public demo protection for /chat and the simulator. */
  limitPerIp: Number(process.env.RATE_LIMIT_PER_IP ?? 20), // per 10 minutes
  dailyMessageLimit: Number(process.env.DAILY_MESSAGE_LIMIT ?? 300),
  /** Empty = no dashboard. */
  dashboardPassword: process.env.DASHBOARD_PASSWORD ?? '',
  reminderHour: Number(process.env.REMINDER_HOUR ?? 9),
  /** Reminders still due are sent until this hour (exclusive), so late bookings for tomorrow get one too. */
  reminderUntilHour: Number(process.env.REMINDER_UNTIL_HOUR ?? 20),
  retentionDays: Number(process.env.CONVERSATION_RETENTION_DAYS ?? 30),
  whatsapp: {
    channel,
    evolutionUrl: process.env.EVOLUTION_API_URL ?? 'http://localhost:8080',
    evolutionInstance: process.env.EVOLUTION_INSTANCE ?? 'clinic',
    evolutionApiKey: process.env.EVOLUTION_API_KEY ?? '',
    webhookSecret: process.env.EVOLUTION_WEBHOOK_SECRET ?? '',
    allowedNumbers: (process.env.WHATSAPP_ALLOWED_NUMBERS ?? '').split(',').map((n) => n.replace(/\D/g, '')).filter(Boolean),
  },
};
