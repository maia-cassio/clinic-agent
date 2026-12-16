import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from '../env.js';
import * as schema from './schema.js';

export function createDb(url = env.databaseUrl) {
  const sql = postgres(url, { max: 5, onnotice: () => {} });
  return { db: drizzle(sql, { schema, casing: 'snake_case' }), close: () => sql.end() };
}

export type Db = ReturnType<typeof createDb>['db'];
