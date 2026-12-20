FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS dependencies
WORKDIR /app
RUN npm install --global pnpm@12.4.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM dependencies AS build
COPY apps ./apps
ARG PUBLIC_ORIGIN
ARG CUSTOM_DOMAIN_ROUTING=0
ARG CHAT_API_ORIGIN=http://127.0.0.1:4331
ENV CORE_API_ORIGIN=http://127.0.0.1:4311 \
    CHAT_API_ORIGIN=${CHAT_API_ORIGIN} \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm build
RUN pnpm prune --prod
COPY scripts ./scripts
COPY services ./services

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
