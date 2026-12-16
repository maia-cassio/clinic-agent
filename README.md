# clinic-agent

An open-source **AI front-desk agent for medical clinics**: it books, confirms, reschedules and cancels
appointments through conversation (web chat → WhatsApp → voice), using its own **MCP server** on top of a
**fictitious clinic API**. Patients talk to it in Brazilian Portuguese.

> Status: **Milestone 1** — monorepo, Postgres, schema + seed, clinic API (`GET /slots`), and an MCP server
> with `find_available_slots`. See [Roadmap](#roadmap).

All data is 100% fictitious. No real clinic, ERP or patient is involved.

## Architecture

```
 Claude Desktop / MCP Inspector / (soon) the agent
              │  MCP (stdio)
              ▼
 packages/mcp-server ── ScheduleProvider ──► HttpScheduleProvider
                                                  │  HTTP
                                                  ▼
                                    apps/api (Fastify) ──► Postgres
```

| Path | What it is |
|---|---|
| `apps/api` | Fictitious clinic ERP: REST API (Fastify), Drizzle ORM schema, migrations and seed |
| `packages/mcp-server` | MCP server exposing scheduling tools to any MCP client |
| `apps/agent`, `apps/dashboard`, `packages/evals` | Placeholders for later milestones |

**Adapter pattern.** The MCP tools depend only on the `ScheduleProvider` interface
([`packages/mcp-server/src/provider.ts`](packages/mcp-server/src/provider.ts)). The fictitious API is the first
implementation. To plug in a real clinic ERP (or Google Calendar), implement `ScheduleProvider` against it and pass
it to `createServer()` — the tools don't change.

**Stack:** TypeScript (strict), pnpm workspaces + Turborepo, Fastify, Drizzle ORM + drizzle-kit, Postgres 16,
zod, `@modelcontextprotocol/sdk`, Vitest.

## Running locally

Requirements: Node ≥ 22, pnpm 10, Docker.

```bash
pnpm install
cp .env.example .env      # optional: defaults already match docker-compose.yml
pnpm db:up                # docker compose up -d --wait (Postgres 16)
pnpm db:migrate
pnpm db:seed              # 3 specialties, 5 professionals, 20 patients, 2 weeks of slots
pnpm dev:api              # http://localhost:3333
pnpm test                 # API tests reseed the database
```

```bash
curl localhost:3333/health
curl "localhost:3333/slots?specialty=Cardiologia&date=2026-12-17"
```

### `GET /slots`

Returns available, future slots, ordered by time (max 100).

| Query param | Example | Notes |
|---|---|---|
| `professionalId` | `3` | optional |
| `specialty` | `Pediatria` | optional, case-insensitive |
| `date` | `2026-12-17` | optional, local date in `America/Sao_Paulo` |

Invalid parameters return `400` with the offending fields.

## Using the MCP server

Build it once:

```bash
pnpm build
```

### MCP Inspector

With the API running:

```bash
pnpm --filter @clinic-agent/mcp-server inspect
```

Then **List Tools** → `find_available_slots` → **Run Tool**.

### Claude Desktop

Add to `claude_desktop_config.json` (Settings → Developer → Edit Config), using the absolute path to your clone:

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

### Tools

| Tool | Status |
|---|---|
| `find_available_slots` | ✅ |
| `search_patient`, `book_appointment`, `reschedule_appointment`, `cancel_appointment`, `confirm_appointment` | Milestone 2 |

## Roadmap

- [x] **Milestone 1** — monorepo, Postgres in Docker, schema + seed, `GET /slots`, MCP `find_available_slots`
- [ ] **Milestone 2** — agent + web chat with the full booking flow
- [ ] **Milestone 3** — proactive D-1 confirmation job + WhatsApp adapter (Evolution API)
- [ ] **Milestone 4** — dashboard, evals in GitHub Actions, deploy, demo GIF
- [ ] **v2** — voice, multi-clinic, follow-up reminders, Google Calendar adapter

## LGPD considerations

This project only ever handles fictitious data. A production deployment would process health data, which is
*sensitive personal data* under LGPD (Art. 11); this section will document the required safeguards as the
agent and channels are built.

## License

[MIT](LICENSE)
