FROM node:22-alpine AS workspace
WORKDIR /app
RUN corepack enable
COPY . .

FROM workspace AS build
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @ticketera/reservas... build

FROM workspace AS production-dependencies
RUN pnpm --filter @ticketera/reservas... install --prod --frozen-lockfile

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production TZ=UTC SEED_FILE=/app/infra/seed/catalog.json

COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY --from=production-dependencies /app/packages/messaging/node_modules ./packages/messaging/node_modules
COPY --from=production-dependencies /app/packages/observability/node_modules ./packages/observability/node_modules
COPY --from=production-dependencies /app/services/reservas/node_modules ./services/reservas/node_modules
COPY --from=build /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/messaging/package.json ./packages/messaging/package.json
COPY --from=build /app/packages/messaging/dist ./packages/messaging/dist
COPY --from=build /app/packages/observability/package.json ./packages/observability/package.json
COPY --from=build /app/packages/observability/dist ./packages/observability/dist
COPY --from=build /app/services/reservas/package.json ./services/reservas/package.json
COPY --from=build /app/services/reservas/dist ./services/reservas/dist
COPY infra/seed/catalog.json ./infra/seed/catalog.json

EXPOSE 4002
USER node
CMD ["node", "services/reservas/dist/main.js"]
