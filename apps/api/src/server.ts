import { buildApp } from './app.js';
import { createDb } from './db/client.js';
import { env } from './env.js';

const { db, close } = createDb();
const app = buildApp(db);
app.addHook('onClose', close);

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close());

await app.listen({ port: env.apiPort, host: '0.0.0.0' });
