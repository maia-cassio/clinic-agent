import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const provider = (process.env.LLM_PROVIDER ?? 'anthropic') as 'anthropic' | 'openai';
if (provider !== 'anthropic' && provider !== 'openai') {
  throw new Error(`LLM_PROVIDER must be "anthropic" or "openai", got "${provider}"`);
}

export const env = {
  provider,
  model: process.env.LLM_MODEL || (provider === 'anthropic' ? 'claude-sonnet-5-5' : 'gpt-5'),
  port: Number(process.env.AGENT_PORT ?? 3000),
  clinicApiUrl: process.env.CLINIC_API_URL ?? 'http://localhost:3333',
  clinicName: process.env.CLINIC_NAME ?? 'Clínica Horizonte',
  timeZone: 'America/Sao_Paulo',
};
