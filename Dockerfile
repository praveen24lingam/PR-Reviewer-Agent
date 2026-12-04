# Multi-stage Dockerfile for NavGurukul PR Reviewer (Node.js 26 LTS)
FROM node:26-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma/

RUN npm ci && npx prisma generate

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src/

RUN npm run build

FROM node:26-bookworm-slim AS runner

WORKDIR /app
ENV NODE_ENV=production
# Probot binds to "localhost" by default, which inside a container is unreachable from the
# host platform (Render health checks and GitHub webhooks). Listen on all interfaces.
ENV HOST=0.0.0.0

# Prisma's migration engine needs OpenSSL to detect the TLS library (not in the slim image).
RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma/

# The Prisma CLI is a production dependency (pinned by package-lock.json) so that both
# `prisma generate` here and Render's `preDeployCommand: npx prisma migrate deploy` use the
# locked version instead of downloading an unpinned one at deploy time.
RUN npm ci --omit=dev && npx prisma generate && npm cache clean --force

COPY --from=builder /app/dist ./dist

USER node

EXPOSE 3000

CMD ["node", "dist/index.js"]
