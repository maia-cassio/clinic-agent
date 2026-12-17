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

export const env = {
  provider,
  model: process.env.LLM_MODEL || DEFAULT_MODELS[provider],
  port: Number(process.env.AGENT_PORT ?? 3000),
  clinicApiUrl: process.env.CLINIC_API_URL ?? 'http://localhost:3333',
  clinicName: process.env.CLINIC_NAME ?? 'Clínica Horizonte',
  timeZone: 'America/Sao_Paulo',
};
