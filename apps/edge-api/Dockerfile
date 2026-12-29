FROM node:22-alpine AS base
RUN npm install -g pnpm@10.34.10
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/edge-api/package.json apps/edge-api/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/themes/package.json packages/themes/package.json
COPY packages/ui/package.json packages/ui/package.json
RUN pnpm install --frozen-lockfile --filter @pebble/edge-api...
COPY apps/edge-api apps/edge-api
COPY sql sql
RUN pnpm --filter @pebble/edge-api build

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/edge-api/package.json apps/edge-api/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/themes/package.json packages/themes/package.json
COPY packages/ui/package.json packages/ui/package.json
RUN pnpm install --prod --frozen-lockfile --filter @pebble/edge-api...

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787
COPY --from=prod-deps /app/package.json ./package.json
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/edge-api/package.json ./apps/edge-api/package.json
COPY --from=prod-deps /app/apps/edge-api/node_modules ./apps/edge-api/node_modules
COPY --from=build /app/apps/edge-api/dist ./apps/edge-api/dist
COPY --from=build /app/apps/edge-api/sql ./apps/edge-api/sql
COPY --from=build /app/sql ./sql
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '8787') + '/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["sh", "-c", "node apps/edge-api/dist/migrate-cli.js && exec node apps/edge-api/dist/node.js"]
