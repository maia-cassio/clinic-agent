import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

// Defaults match docker-compose.yml so `pnpm db:up && pnpm dev:api` works without a .env.
export const env = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://clinic:clinic@localhost:5432/clinic',
  apiPort: Number(process.env.API_PORT ?? 3333),
  timeZone: 'America/Sao_Paulo',
};
