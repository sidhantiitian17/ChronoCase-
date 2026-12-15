# ChronoCase web app (Next.js). It proxies /api/* to the API on loopback, so in Compose it shares
# the API container's network (see deploy/compose.full.yml).
# NOT VERIFIED: Docker isn't available in the sandbox where this was written. See deploy/README.md.
# Build from the repository root:  docker build -f deploy/web.Dockerfile -t chronocase-web .
FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN chown node:node /app
USER node
ENV NEXT_TELEMETRY_DISABLED=1
COPY --chown=node:node packages/shared/package.json packages/shared/package-lock.json packages/shared/
COPY --chown=node:node apps/web/package.json apps/web/package-lock.json apps/web/.npmrc apps/web/
RUN cd packages/shared && npm ci && cd ../../apps/web && npm ci
COPY --chown=node:node packages/shared packages/shared
COPY --chown=node:node apps/web apps/web
RUN cd apps/web && npm run build

FROM node:24-bookworm-slim
WORKDIR /app
USER node
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 CHRONOCASE_API_ORIGIN=http://127.0.0.1:4000
COPY --from=build --chown=node:node /app /app
WORKDIR /app/apps/web
EXPOSE 3101
CMD ["./node_modules/.bin/next", "start", "--hostname", "0.0.0.0", "--port", "3101"]
