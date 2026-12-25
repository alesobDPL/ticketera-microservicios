FROM node:22-alpine AS build
WORKDIR /app
RUN npm install --global pnpm@12.21.0
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @ticketera/gateway... build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production TZ=UTC PORT=4000
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/contracts ./packages/contracts
COPY --from=build /app/packages/messaging ./packages/messaging
COPY --from=build /app/packages/observability ./packages/observability
COPY --from=build /app/services/gateway/node_modules ./services/gateway/node_modules
COPY --from=build /app/services/gateway/dist ./services/gateway/dist
WORKDIR /app/services/gateway
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
