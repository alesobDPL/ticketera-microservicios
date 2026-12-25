FROM node:22-alpine AS workspace
WORKDIR /app
RUN corepack enable
COPY . .

FROM workspace AS build
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @ticketera/eventos... build

FROM workspace AS production-dependencies
RUN pnpm --filter @ticketera/eventos... install --prod --frozen-lockfile

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production TZ=UTC SEED_FILE=/app/infra/seed/catalog.json

COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY --from=production-dependencies /app/packages/messaging/node_modules ./packages/messaging/node_modules
COPY --from=production-dependencies /app/packages/observability/node_modules ./packages/observability/node_modules
COPY --from=production-dependencies /app/services/eventos/node_modules ./services/eventos/node_modules
COPY --from=build /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/messaging/package.json ./packages/messaging/package.json
COPY --from=build /app/packages/messaging/dist ./packages/messaging/dist
COPY --from=build /app/packages/observability/package.json ./packages/observability/package.json
COPY --from=build /app/packages/observability/dist ./packages/observability/dist
COPY --from=build /app/services/eventos/package.json ./services/eventos/package.json
COPY --from=build /app/services/eventos/dist ./services/eventos/dist
COPY infra/seed/catalog.json ./infra/seed/catalog.json

EXPOSE 4001
USER node
CMD ["node", "services/eventos/dist/main.js"]
