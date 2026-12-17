import { HttpScheduleProvider } from '@clinic-agent/mcp-server';
import { connectClinicTools, defaultModel } from './agent.js';
import { buildApp } from './app.js';
import { env } from './env.js';

const clinic = await connectClinicTools(new HttpScheduleProvider(env.clinicApiUrl));
const app = buildApp({ model: defaultModel(), clinicTools: clinic.tools });
app.addHook('onClose', clinic.close);

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close());

await app.listen({ port: env.port, host: '0.0.0.0' });
app.log.info(`LLM: ${env.provider}/${env.model}`);
