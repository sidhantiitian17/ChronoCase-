# ChronoCase API (Fastify + Prisma) with the engines mounted in.
# NOT VERIFIED: Docker isn't available in the sandbox where this was written. See deploy/README.md.
# Build from the repository root:  docker build -f deploy/api.Dockerfile -t chronocase-api .
FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates postgresql-client \
  && apt-get clean
WORKDIR /app
RUN chown node:node /app
USER node

# Install each package from its lockfile first, so code changes don't reinstall dependencies.
COPY --chown=node:node packages/shared/package.json packages/shared/package-lock.json packages/shared/
COPY --chown=node:node packages/engines/package.json packages/engines/package-lock.json packages/engines/
COPY --chown=node:node apps/api/package.json apps/api/package-lock.json apps/api/
COPY --chown=node:node apps/api/prisma apps/api/prisma
RUN cd packages/shared && npm ci \
  && cd ../engines && npm ci \
  && cd ../../apps/api && npm ci && npx prisma generate

COPY --chown=node:node packages/shared packages/shared
COPY --chown=node:node packages/engines packages/engines
COPY --chown=node:node rules rules
COPY --chown=node:node apps/api apps/api
COPY --chown=node:node deploy/api-entrypoint.sh deploy/api-entrypoint.sh

ENV NODE_ENV=production PORT=4000 FASTEMBED_CACHE_DIR=/home/node/fastembed
WORKDIR /app/apps/api
EXPOSE 4000
ENTRYPOINT ["sh", "/app/deploy/api-entrypoint.sh"]
