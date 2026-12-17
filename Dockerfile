# One container for the public demo: clinic API (internal port 3333) + agent (public $PORT).
# shortcut: keeps dev dependencies (tsx runs the TypeScript sources); prune them if image size starts to matter.
FROM node:24-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
RUN pnpm install --frozen-lockfile && pnpm build
COPY scripts/start-demo.sh ./scripts/start-demo.sh
ENV NODE_ENV=production CLINIC_API_URL=http://localhost:3333
EXPOSE 3000
CMD ["bash", "scripts/start-demo.sh"]
