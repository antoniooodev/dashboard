FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS dependencies
WORKDIR /app
RUN npm install --global pnpm@12.10.0
COPY backend/package.json backend/pnpm-lock.yaml backend/pnpm-workspace.yaml ./backend/
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./frontend/
RUN pnpm -C backend install --frozen-lockfile && pnpm -C frontend install --frozen-lockfile

FROM dependencies AS build
COPY backend ./backend
COPY frontend ./frontend
ARG PUBLIC_ORIGIN
ARG CUSTOM_DOMAIN_ROUTING=0
ARG CHAT_API_ORIGIN=http://127.0.0.1:4331
ENV CORE_API_ORIGIN=http://127.0.0.1:4311 \
    CHAT_API_ORIGIN=${CHAT_API_ORIGIN} \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm -C backend build && pnpm -C frontend build
RUN pnpm -C backend prune --prod && pnpm -C frontend prune --prod
COPY scripts ./scripts

FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=8080 \
    WEB_BIND_HOST=0.0.0.0
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 8080
CMD ["node", "scripts/serve-release.mjs"]
