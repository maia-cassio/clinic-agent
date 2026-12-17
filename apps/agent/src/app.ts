import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import { pipeUIMessageStreamToResponse, toUIMessageStream, validateUIMessages } from 'ai';
import Fastify from 'fastify';
import { respond, type AgentDeps } from './agent.js';

// shortcut: no auth or rate limiting on /chat; add both before exposing it publicly (Milestone 4 deploy).
const MAX_MESSAGES = 60;
const MAX_BODY_BYTES = 256 * 1024;
const TURN_TIMEOUT_MS = 90_000; // a stuck provider ends the turn with an error instead of "typing" forever

export function buildApp(deps: AgentDeps) {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test', bodyLimit: MAX_BODY_BYTES });

  app.get('/health', async () => ({ status: 'ok' }));

  app.post('/chat', async (req, reply) => {
    const body = req.body as { messages?: unknown };
    let messages;
    try {
      messages = await validateUIMessages({ messages: body?.messages });
    } catch {
      return reply.code(400).send({ error: 'invalid_messages' });
    }
    if (messages.length > MAX_MESSAGES) return reply.code(413).send({ error: 'conversation_too_long' });

    const abort = new AbortController();
    reply.raw.on('close', () => abort.abort());
    const result = await respond(deps, messages, AbortSignal.any([abort.signal, AbortSignal.timeout(TURN_TIMEOUT_MS)]));

    reply.hijack();
    await pipeUIMessageStreamToResponse({
      response: reply.raw,
      stream: toUIMessageStream({
        stream: result.stream,
        onError: (err) => {
          app.log.error(err);
          return 'Desculpe, tive um problema técnico. Pode tentar de novo em instantes?';
        },
      }),
    });
  });

  const webDist = fileURLToPath(new URL('../web/dist', import.meta.url));
  if (existsSync(webDist)) app.register(fastifyStatic, { root: webDist });

  return app;
}
