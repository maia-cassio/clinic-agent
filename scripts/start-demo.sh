#!/usr/bin/env bash
# Starts the API and the agent in one container; if either exits, the container exits and the host restarts it.
set -euo pipefail
pnpm db:migrate
# Fresh fictitious data on every start, so the demo always has future slots (the free host restarts it often).
if [ "${SEED_ON_START:-false}" = "true" ]; then pnpm db:seed; fi
pnpm --filter @clinic-agent/api start &
AGENT_PORT="${PORT:-3000}" pnpm --filter @clinic-agent/agent start &
wait -n
exit 1
