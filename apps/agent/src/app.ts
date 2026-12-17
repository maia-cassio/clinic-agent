import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import { pipeUIMessageStreamToResponse, toUIMessageStream, validateUIMessages } from 'ai';
import Fastify from 'fastify';
import { z } from 'zod';
import { respond, type AgentDeps } from './agent.js';
import { EvolutionChannel, type InboundMessage, type SimulatorChannel } from './channels.js';

export interface WhatsAppRoutes {
  handle(msg: InboundMessage): Promise<void>;
  runReminders(): Promise<number>;
  /** Development stand-in: enables the /simulator routes and the /simulador page. */
  simulator?: SimulatorChannel;
  /** Evolution API: enables POST /webhooks/evolution, which must carry this value in x-webhook-secret. */
  webhookSecret?: string;
}

const sameSecret = (given: unknown, expected: string) => {
  const a = Buffer.from(typeof given === 'string' ? given : '');
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

// shortcut: no auth or rate limiting on /chat; add both before exposing it publicly (Milestone 4 deploy).
const MAX_MESSAGES = 60;
const MAX_BODY_BYTES = 256 * 1024;
const TURN_TIMEOUT_MS = 90_000; // a stuck provider ends the turn with an error instead of "typing" forever

export function buildApp(deps: AgentDeps, whatsapp?: WhatsAppRoutes) {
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

  const sim = whatsapp?.simulator;
  if (whatsapp && sim) {
    const phone = z.string().regex(/^[\d+()\s-]{10,20}$/);
    app.get('/simulator/messages', async (req) => ({ messages: sim.thread(z.object({ phone }).parse(req.query).phone) }));
    app.post('/simulator/messages', async (req, reply) => {
      const body = z.object({ phone, text: z.string().trim().min(1).max(2000) }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid_message' });
      sim.received(body.data.phone, body.data.text);
      await whatsapp.handle({ from: body.data.phone, text: body.data.text });
      return { messages: sim.thread(body.data.phone) };
    });
    // Demo shortcut: sends tomorrow's reminders now instead of waiting for the daily run.
    app.post('/simulator/reminders', async () => ({ sent: await whatsapp.runReminders() }));
  }

  const secret = whatsapp?.webhookSecret;
  if (whatsapp && secret) {
    app.post('/webhooks/evolution', async (req, reply) => {
      if (!sameSecret(req.headers['x-webhook-secret'], secret)) return reply.code(401).send({ error: 'unauthorized' });
      const msg = EvolutionChannel.parseWebhook(req.body);
      // Answer right away; the turn can take seconds and Evolution doesn't need to wait for it.
      if (msg) void whatsapp.handle(msg).catch((err) => app.log.error(err));
      return { ok: true };
    });
  }

  const webDist = fileURLToPath(new URL('../web/dist', import.meta.url));
  if (existsSync(webDist)) {
    app.register(fastifyStatic, { root: webDist });
    if (sim) app.get('/simulador', (_req, reply) => reply.sendFile('index.html'));
  }

  return app;
}
