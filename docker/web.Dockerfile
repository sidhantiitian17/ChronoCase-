FROM node:22-bookworm-slim AS builder

WORKDIR /app

# Install shared package first, then web (install-links=true in apps/web/.npmrc copies @chronocase/shared).
COPY packages/shared/package.json packages/shared/package-lock.json ./packages/shared/
COPY packages/shared/src ./packages/shared/src
RUN npm ci --prefix packages/shared --omit=dev

COPY apps/web/package.json apps/web/package-lock.json apps/web/.npmrc ./apps/web/
RUN npm ci --prefix apps/web --omit=dev

# Everything else in apps/web (.dockerignore keeps node_modules and .next out).
COPY apps/web ./apps/web

ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build --prefix apps/web

FROM node:22-bookworm-slim AS runner

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

COPY --from=builder --chown=node:node /app/packages/shared ./packages/shared
COPY --from=builder --chown=node:node /app/apps/web/package.json ./apps/web/package.json
COPY --from=builder --chown=node:node /app/apps/web/next.config.mjs ./apps/web/next.config.mjs
COPY --from=builder --chown=node:node /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=builder --chown=node:node /app/apps/web/.next ./apps/web/.next

USER node
WORKDIR /app/apps/web

EXPOSE 3000
CMD ["./node_modules/.bin/next", "start", "-p", "3000"]
