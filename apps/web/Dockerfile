FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile

ARG GATEWAY_URL=http://gateway:4000
ENV GATEWAY_URL=${GATEWAY_URL} NEXT_OUTPUT=standalone NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @ticketera/web... build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production TZ=UTC PORT=3000 HOSTNAME=0.0.0.0

COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static

EXPOSE 3000
USER node
CMD ["node", "apps/web/server.js"]
