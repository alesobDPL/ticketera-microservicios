FROM node:22-alpine AS workspace
WORKDIR /app
RUN corepack enable
COPY . .

FROM workspace AS build
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @ticketera/pasarela-simulada... build

FROM workspace AS production-dependencies
RUN pnpm --filter @ticketera/pasarela-simulada... install --prod --frozen-lockfile

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production TZ=UTC

COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY --from=production-dependencies /app/packages/messaging/node_modules ./packages/messaging/node_modules
COPY --from=production-dependencies /app/packages/observability/node_modules ./packages/observability/node_modules
COPY --from=production-dependencies /app/services/pasarela-simulada/node_modules ./services/pasarela-simulada/node_modules
COPY --from=build /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/messaging/package.json ./packages/messaging/package.json
COPY --from=build /app/packages/messaging/dist ./packages/messaging/dist
COPY --from=build /app/packages/observability/package.json ./packages/observability/package.json
COPY --from=build /app/packages/observability/dist ./packages/observability/dist
COPY --from=build /app/services/pasarela-simulada/package.json ./services/pasarela-simulada/package.json
COPY --from=build /app/services/pasarela-simulada/dist ./services/pasarela-simulada/dist

EXPOSE 4010
USER node
CMD ["node", "services/pasarela-simulada/dist/main.js"]
