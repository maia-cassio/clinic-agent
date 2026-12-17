# apps/dashboard

Staff dashboard for the clinic: conversations (web chat and WhatsApp) with their transcripts, the week's agenda, the
D-1 confirmation rate and the LLM cost per conversation. A Vite + React + Tailwind app, built to `dist/` and served
by the agent at `/painel` when `DASHBOARD_PASSWORD` is set. Development: `pnpm --filter @clinic-agent/dashboard dev`
(http://localhost:5174/painel/, proxied to the agent on port 3000).
