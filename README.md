# clinic-agent

An open-source **AI front-desk agent for medical clinics**: it books, confirms, reschedules and cancels
appointments through conversation (web chat → WhatsApp → voice), using its own **MCP server** on top of a
**fictitious clinic API**. Patients talk to it in Brazilian Portuguese.

> Status: **Milestone 3** — the agent also works over WhatsApp (Evolution API, or a built-in simulator) and sends
> D-1 confirmation reminders on its own.
> See [Roadmap](#roadmap).

All data is 100% fictitious. No real clinic, ERP or patient is involved.

## Architecture

```
 Web chat (React)   WhatsApp (Evolution webhook,   Claude Desktop / MCP Inspector
      │ POST /chat     │ or the /simulador page)        │ MCP (stdio)
      ▼                ▼                                │
 apps/agent ── Vercel AI SDK ── LLM (Anthropic | OpenAI | Google)
      │  └─ D-1 reminder job; WhatsApp history in Postgres (schema agent)
      │ MCP (in-memory transport)             │
      ▼                                       ▼
 packages/mcp-server ── ScheduleProvider ──► HttpScheduleProvider
                                                  │ HTTP
                                                  ▼
                                    apps/api (Fastify) ──► Postgres
```

| Path | What it is |
|---|---|
| `apps/api` | Fictitious clinic ERP: REST API (Fastify), Drizzle ORM schema, migrations, seed and scheduling rules |
| `packages/mcp-server` | MCP server exposing the scheduling tools to any MCP client |
| `apps/agent` | The agent (prompt, tools, approval guardrail), its channels (web chat, WhatsApp), the D-1 reminder job, and the web UI in `web/` |
| `apps/dashboard`, `packages/evals` | Placeholders for later milestones |

**One set of tools, two clients.** The agent talks to the same MCP server Claude Desktop uses, over an in-memory
MCP transport (same protocol, no extra process).

**Adapter pattern.** The MCP tools depend only on the `ScheduleProvider` interface
([`packages/mcp-server/src/provider.ts`](packages/mcp-server/src/provider.ts)). The fictitious API is the first
implementation. To plug in a real clinic ERP (or Google Calendar), implement `ScheduleProvider` against it and pass
it to `createServer()` — the tools and the agent don't change.

**Provider-agnostic LLM.** `LLM_PROVIDER=anthropic|openai|google` and `LLM_MODEL` pick the model
(defaults: `claude-sonnet-5-5`, `gpt-5`, `gemini-3.5-flash-lite`). To try it for free, use `google` with a
[Google AI Studio](https://aistudio.google.com/apikey) key.

**Stack:** TypeScript (strict), pnpm workspaces + Turborepo, Fastify, Drizzle ORM + drizzle-kit, Postgres 16,
zod, `@modelcontextprotocol/sdk`, Vercel AI SDK, React + Vite + Tailwind, Vitest.

## Running locally

Requirements: Node ≥ 22, pnpm 10, Docker, and an API key for Anthropic, OpenAI or Google (Google AI Studio has a free tier).

```bash
pnpm install
cp .env.example .env      # set LLM_PROVIDER and that provider's API key
pnpm db:up                # docker compose up -d --wait (Postgres 16)
pnpm db:migrate
pnpm db:seed              # 3 specialties, 5 professionals, 20 patients, 2 weeks of slots
pnpm build                # MCP server + web chat
pnpm dev:api              # terminal 1 — clinic API on http://localhost:3333
pnpm dev:agent            # terminal 2 — agent + web chat on http://localhost:3000
pnpm test                 # API tests reseed the database
```

Open http://localhost:3000 and try *"Quero marcar uma consulta com a dermatologia amanhã. Meu telefone é
(11) 90000-0001"*. Seeded patients use phones `(11) 90000-0001` to `(11) 90000-0020`; any other number is treated
as a first visit.

For hot reload of the web chat, run `pnpm dev:web` too and open http://localhost:5173.

## WhatsApp

The agent answers WhatsApp messages with the same tools and guardrails as the web chat, with three differences:

- **The number is the identity.** The sender's number comes from the channel, so the agent doesn't ask for it, and
  the guardrail only lets it look up and change appointments of that number ("check my sister's appointment" is
  refused).
- **Approval by text.** There are no buttons, so a pending change is sent as a summary ending in *Responda SIM para
  confirmar ou NÃO para voltar*. Only a "sim" (or similar) runs it; any other reply declines it and goes on to the
  model, so *"não, prefiro às 10h"* works.
- **History on the server.** Conversations live in Postgres (schema `agent`) together with the structured tool
  outputs the guardrail checks against, and are deleted after `CONVERSATION_RETENTION_DAYS` idle days.

### Simulator (default)

With `WHATSAPP_CHANNEL=simulator`, open http://localhost:3000/simulador: you play the patient on any number and the
agent answers as it would on WhatsApp. *Enviar lembretes de amanhã* runs the reminder job on demand.

### D-1 reminders

Every day from `REMINDER_HOUR` (09:00 by default, clinic time) the agent asks the API for tomorrow's appointments that
are still `scheduled` or `rescheduled` and messages each patient. Each reminder is claimed in the API first
(`POST /appointments/:id/reminder`, `409` if already sent), so restarts or a second agent instance never send it
twice. The reminder becomes part of the conversation: a "sim" confirms the appointment, and "preciso remarcar" starts a
reschedule.

### Real WhatsApp with Evolution API

[Evolution API](https://github.com/EvolutionAPI/evolution-api) connects a WhatsApp number by QR code. It is
**unofficial**: WhatsApp may ban the number, so use a spare one, never your personal number. This path is covered by
unit tests but has not been run end to end against a real number yet.

1. In `.env`, set `WHATSAPP_CHANNEL=evolution`, `EVOLUTION_API_KEY`, `EVOLUTION_WEBHOOK_SECRET` and
   `WHATSAPP_ALLOWED_NUMBERS` (the numbers you'll test with; nothing is sent to anyone else).
2. `docker compose --profile whatsapp up -d` (Evolution on http://localhost:8080, plus Redis).
3. Create the instance; scan the QR code it returns with the spare phone:
   ```bash
   curl -X POST localhost:8080/instance/create -H "apikey: $EVOLUTION_API_KEY" -H 'content-type: application/json' \
     -d '{"instanceName":"clinic","integration":"WHATSAPP-BAILEYS","qrcode":true}'
   ```
4. Point its webhook at the agent (replace the secret):
   ```bash
   curl -X POST localhost:8080/webhook/set/clinic -H "apikey: $EVOLUTION_API_KEY" -H 'content-type: application/json' \
     -d '{"webhook":{"enabled":true,"url":"http://host.docker.internal:3000/webhooks/evolution",
          "headers":{"x-webhook-secret":"<EVOLUTION_WEBHOOK_SECRET>"},"events":["MESSAGES_UPSERT"]}}'
   ```
5. Restart the agent and send a message to the connected number.

The adapter lives in [`apps/agent/src/channels.ts`](apps/agent/src/channels.ts) behind a small `Channel` interface,
so the official WhatsApp Cloud API could be added the same way.

## The agent

The system prompt ([`apps/agent/src/prompt.ts`](apps/agent/src/prompt.ts)) is in Brazilian Portuguese and carries
the current date and time in `America/Sao_Paulo`, so "amanhã" or "quinta que vem" resolve correctly.

Guardrails:

- **No medical advice.** Symptoms, medication and "is this serious?" questions are declined and handed to the staff
  with `transfer_to_human`; emergencies are pointed to SAMU (192).
- **Confirm before acting, in code.** Booking, rescheduling and cancelling go through the AI SDK's tool approval:
  the stream pauses and the chat shows a card with the patient, professional, date and time; the tool runs only after
  the patient clicks *Confirmar*, or replies *SIM* on WhatsApp (see `apps/agent/src/approval.ts`). The summary is
  built from tool results, not model text; calls on slots or appointments no tool returned in the conversation are
  denied outright; and approval requests are HMAC-signed, so a client can't forge an "approved".
- **Never invent times.** Slots only come from `find_available_slots`; the API enforces availability anyway
  (atomic slot claim, `409` on conflicts), and the agent explains the error and offers alternatives.
- **Minimal data.** Only phone, full name and birth date are asked for.

### Tools

| Tool | Where | What it does |
|---|---|---|
| `find_available_slots` | MCP | Open slots by professional, specialty and/or date |
| `search_patient` | MCP | Patient by phone or name, with upcoming appointments |
| `book_appointment` | MCP | Books for a registered patient, or registers a first-time patient (`newPatient`) |
| `reschedule_appointment` | MCP | Moves to another slot and releases the old one, in one transaction |
| `cancel_appointment` | MCP | Cancels and releases the slot |
| `confirm_appointment` | MCP | Confirms attendance |
| `transfer_to_human` | agent | Hands off to staff (logged for now; a staff inbox comes with the dashboard) |

## Clinic API

| Endpoint | Notes |
|---|---|
| `GET /health` | Database ping |
| `GET /slots?professionalId=&specialty=&date=` | Available future slots; `date` is a local date in `America/Sao_Paulo` |
| `GET /patients?phone=&name=` | Phone in any common format; partial, case-insensitive name |
| `POST /appointments` | `{ slotId, patientId }` or `{ slotId, patient: { name, phone, birthDate } }` |
| `POST /appointments/:id/reschedule` | `{ slotId }` |
| `POST /appointments/:id/cancel` | |
| `POST /appointments/:id/confirm` | Only `scheduled` or `rescheduled` appointments |
| `GET /reminders/due?date=` | Appointments on that local date still needing the D-1 reminder, with the patient's phone |
| `POST /appointments/:id/reminder` | Marks the reminder sent; `409 reminder_already_sent` for the second caller |

Errors use `{ error, message }` with `400` (invalid input), `404` (unknown patient or appointment) and `409`
(`slot_unavailable`, `invalid_status`, `appointment_in_past`, `same_slot`, `reminder_already_sent`).

## Using the MCP server in Claude Desktop

Build it once with `pnpm build`, then add to `claude_desktop_config.json` (Settings → Developer → Edit Config),
using the absolute path to your clone:

```json
{
  "mcpServers": {
    "clinic-agent": {
      "command": "node",
      "args": ["/absolute/path/to/clinic-agent/packages/mcp-server/dist/index.js"],
      "env": { "CLINIC_API_URL": "http://localhost:3333" }
    }
  }
}
```

On Windows use a path like `C:\\path\\to\\clinic-agent\\packages\\mcp-server\\dist\\index.js`.
Restart Claude Desktop and ask: *"Quais horários tem com a pediatria amanhã?"*

To inspect the tools directly: `pnpm --filter @clinic-agent/mcp-server inspect` (with the API running).

## Roadmap

- [x] **Milestone 1** — monorepo, Postgres in Docker, schema + seed, `GET /slots`, MCP `find_available_slots`
- [x] **Milestone 2** — agent + web chat with the full booking flow (book, reschedule, cancel, confirm, first visit, handoff)
- [x] **Milestone 3** — proactive D-1 confirmation job + WhatsApp adapter (Evolution API) + WhatsApp simulator
- [ ] **Milestone 4** — dashboard (conversations, cost per conversation), evals in GitHub Actions, deploy, demo GIF
- [ ] **v2** — voice, multi-clinic, follow-up reminders, Google Calendar adapter

## LGPD considerations

This project only ever handles fictitious data. A production deployment would process health data, which is
*sensitive personal data* under LGPD (Art. 11). Choices already made with that in mind:

- The agent asks only for the data scheduling needs (phone, name, birth date) and never for CPF or address.
- The web chat self-hosts its font instead of loading it from a third-party CDN, so no patient IP leaks to it.
- Web chat conversations stay in the browser. WhatsApp conversations are stored on the server (they have no other
  home) and deleted after `CONVERSATION_RETENTION_DAYS` (30) idle days.
- On WhatsApp the sender can only see and change appointments of their own number.
- Messages go only to numbers in `WHATSAPP_ALLOWED_NUMBERS`: the seed's fictitious phones could belong to real people.
- Conversation content is sent to the configured LLM provider; a real deployment needs a data processing agreement
  with it and a privacy notice for patients. Free tiers such as Google AI Studio's may use content to improve the
  provider's models, which is acceptable here only because every record is fictitious.

## License

[MIT](LICENSE)
