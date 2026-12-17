import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import { pipeUIMessageStreamToResponse, toUIMessageStream, validateUIMessages } from 'ai';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { registerAdmin, type AdminDeps } from './admin.js';
import { recordTurn, respond, type AgentDeps } from './agent.js';
import type { Limiter } from './limits.js';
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

// /chat has no login (patients are identified in the conversation); a per-IP and daily limit protects the LLM quota.
const MAX_MESSAGES = 60;
const MAX_OBSERVED = 30; // tool outputs kept per web chat for the guardrail
const MAX_BODY_BYTES = 256 * 1024;
const TURN_TIMEOUT_MS = 90_000; // a stuck provider ends the turn with an error instead of "typing" forever

export function buildApp(deps: AgentDeps, whatsapp?: WhatsAppRoutes, admin?: AdminDeps, limiter?: Limiter) {
  // Behind a hosting proxy (Render) the client IP is in X-Forwarded-For; only trust it when told to.
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test', bodyLimit: MAX_BODY_BYTES, trustProxy: process.env.TRUST_PROXY === 'true' });
  /** Answers 429 when the visitor (or the whole demo, today) is over the limit. */
  const overLimit = (req: FastifyRequest, reply: FastifyReply) => {
    const result = limiter?.(req.ip) ?? 'ok';
    if (result === 'ok') return false;
    reply.code(429).send({ error: result });
    return true;
  };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'invalid_request' });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? 'internal_error' : (err as Error).message });
  });

  app.get('/health', async () => ({ status: 'ok' }));

  app.post('/chat', async (req, reply) => {
    const body = req.body as { id?: unknown; messages?: unknown };
    const chatId = typeof body?.id === 'string' && /^[\w-]{1,100}$/.test(body.id) ? body.id : null;
    let messages;
    try {
      messages = await validateUIMessages({ messages: body?.messages });
    } catch {
      return reply.code(400).send({ error: 'invalid_messages' });
    }
    if (messages.length > MAX_MESSAGES) return reply.code(413).send({ error: 'conversation_too_long' });
    if (overLimit(req, reply)) return reply;

    const abort = new AbortController();
    reply.raw.on('close', () => abort.abort());
    // Tool outputs the server saw in this chat; without an id (or a store) the turn starts from none.
    const observed = chatId && deps.store ? (await deps.store.load('web', chatId)).observed : [];
    const result = await respond(deps, messages, AbortSignal.any([abort.signal, AbortSignal.timeout(TURN_TIMEOUT_MS)]), observed);

    reply.hijack();
    await pipeUIMessageStreamToResponse({
      response: reply.raw,
      stream: toUIMessageStream({
        stream: result.stream,
        originalMessages: messages,
        onEnd: async ({ messages: transcript }) => {
          if (!chatId) return;
          let outcome: Parameters<typeof recordTurn>[3];
          try {
            outcome = { usage: await result.usage, steps: await result.steps };
          } catch {
            outcome = { error: true };
          }
          await recordTurn(deps, 'web', chatId, outcome);
          try {
            await deps.store?.saveWebTranscript(chatId, transcript, observed.slice(-MAX_OBSERVED));
          } catch (err) {
            app.log.error(err);
          }
        },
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
      if (overLimit(req, reply)) return reply;
      sim.received(body.data.phone, body.data.text);
      await whatsapp.handle({ from: body.data.phone, text: body.data.text });
      return { messages: sim.thread(body.data.phone) };
    });
    // Demo shortcut: sends tomorrow's reminders now instead of waiting for the daily run.
    app.post('/simulator/reminders', async (req, reply) => {
      if (overLimit(req, reply)) return reply;
      return { sent: await whatsapp.runReminders() };
    });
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

  // Without a password the dashboard API doesn't exist at all, rather than being open.
  if (admin?.password) registerAdmin(app, admin);
  const dashboardDist = fileURLToPath(new URL('../../dashboard/dist', import.meta.url));
  if (admin?.password && existsSync(dashboardDist)) {
    app.register(fastifyStatic, { root: dashboardDist, prefix: '/painel/', decorateReply: false });
    app.get('/painel', (_req, reply) => reply.redirect('/painel/'));
  }

  const webDist = fileURLToPath(new URL('../web/dist', import.meta.url));
  if (existsSync(webDist)) {
    app.register(fastifyStatic, { root: webDist });
    if (sim) app.get('/simulador', (_req, reply) => reply.sendFile('index.html'));
  }

  return app;
}
