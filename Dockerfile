# =============================================================================
# PlayPulse Dockerfile (hardened, allowlist multi-stage)
# =============================================================================
# Stage 1 installs production deps only. Stage 2 builds the OpenAPI spec
# from an allowlist of sources (no tests/bruno/examples in the image).
# Stage 3 is a slim runtime: non-root, dumb-init PID 1, NODE_ENV=production,
# and only the files the server needs at runtime. LICENSE + NOTICE ship in
# the image (AGPL distribution requirement); .dockerignore must not exclude
# them.
# =============================================================================

FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM deps AS build
COPY server.js ./
COPY lib ./lib
COPY scripts ./scripts
COPY docs ./docs
COPY LICENSE NOTICE ./
RUN mkdir -p openapi && npm run generateoas

FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS runtime
LABEL maintainer="Srikanth <srikanth@cashlessconsumer.in>" \
      version="0.0.1" \
      description="Docker image for running PlayPulse (Google Play sentiment API)" \
      org.opencontainers.image.title="PlayPulse" \
      org.opencontainers.image.description="Google Play sentiment API: reviews, ratings and listings as REST + GraphQL" \
      org.opencontainers.image.version="0.0.1" \
      org.opencontainers.image.vendor="Cashless Consumer" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/srikanthlogic/PlayPulse.git" \
      org.opencontainers.image.documentation="https://github.com/srikanthlogic/PlayPulse/blob/main/README.md"

RUN apk add --no-cache dumb-init ca-certificates && rm -rf /var/cache/apk/*

WORKDIR /app
RUN addgroup -g 1001 -S nodejs && adduser -S nodejs -u 1001

ENV NODE_ENV=production \
    PORT=3000

COPY --from=deps --chown=nodejs:nodejs /app/node_modules ./node_modules
COPY --from=build --chown=nodejs:nodejs /app/server.js ./server.js
COPY --from=build --chown=nodejs:nodejs /app/lib ./lib
COPY --from=build --chown=nodejs:nodejs /app/docs ./docs
COPY --from=build --chown=nodejs:nodejs /app/openapi ./openapi
COPY --from=build --chown=nodejs:nodejs /app/scripts ./scripts
COPY --from=build --chown=nodejs:nodejs /app/LICENSE /app/NOTICE ./

USER nodejs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD node -e "require('http').get('http://localhost:3000/healthz', (res) => { process.exit(res.statusCode === 200 ? 0 : 1) })"

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "server.js"]
