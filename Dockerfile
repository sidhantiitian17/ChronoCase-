FROM node:22-bookworm-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip

# Install workspace packages in dependency order using each package's lockfile.
COPY packages/shared/package.json packages/shared/package-lock.json ./packages/shared/
RUN npm ci --prefix packages/shared

COPY packages/engines/package.json packages/engines/package-lock.json ./packages/engines/
RUN npm ci --prefix packages/engines

COPY apps/api/package.json apps/api/package-lock.json ./apps/api/
RUN npm ci --prefix apps/api

COPY packages/shared/src ./packages/shared/src
COPY packages/engines/src ./packages/engines/src
COPY packages/engines/scripts ./packages/engines/scripts
COPY apps/api/prisma ./apps/api/prisma
COPY apps/api/src ./apps/api/src
COPY apps/api/scripts ./apps/api/scripts
COPY apps/api/seed-data ./apps/api/seed-data
COPY rules ./rules

RUN cd /app/apps/api && npx prisma generate

FROM node:22-bookworm-slim AS runner

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV CHRONOCASE_JUDGE_DEMO=1
ENV CHRONOCASE_EMBEDDER=hash
ENV CHRONOCASE_SIM=0
ENV SUPPLIER_PORTAL_REPLIES=0
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app

COPY --from=builder --chown=node:node /app/packages/shared ./packages/shared
COPY --from=builder --chown=node:node /app/packages/engines ./packages/engines
COPY --from=builder --chown=node:node /app/apps/api ./apps/api
COPY --from=builder --chown=node:node /app/rules ./rules

RUN chmod +x /app/apps/api/scripts/docker-start.sh

USER node
WORKDIR /app/apps/api

EXPOSE 4000
CMD ["./scripts/docker-start.sh"]
