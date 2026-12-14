# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npx vite build

FROM node:24-slim AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-slim AS runtime
WORKDIR /app

LABEL org.opencontainers.image.title="SillyNexus" \
      org.opencontainers.image.description="Local-first story theatre for director/protagonist roleplay with an OpenAI-compatible model." \
      org.opencontainers.image.source="https://github.com/abisswrath/SillyNexus" \
      org.opencontainers.image.licenses="Apache-2.0"

ENV NODE_ENV=production \
    PORT=5173 \
    SILLYNEXUS_HOST=0.0.0.0 \
    SILLYNEXUS_DATA_DIR=/data \
    SILLYNEXUS_ENV_FILE=/data/.env.local \
    SILLYNEXUS_TLS_DIR=/data/.tls \
    SILLYNEXUS_DOCKER=1

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY package.json ./
COPY server ./server
COPY src/core ./src/core

RUN mkdir -p /data && chown -R node:node /data

VOLUME ["/data"]
EXPOSE 5173

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "const p=process.env.PORT||'5173';fetch(`http://127.0.0.1:${p}/api/health`).then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "server/index.ts"]
