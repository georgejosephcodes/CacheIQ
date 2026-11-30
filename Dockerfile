# ── Stage 1: builder ─────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

# ── Stage 2: production ───────────────────────────────────────────
FROM node:22-alpine AS production

WORKDIR /app

# Only copy what we need — keeps image lean (~180MB)
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/src ./src
COPY --from=builder /app/package.json ./package.json

# Non-root user for security
RUN addgroup -S cacheiq && adduser -S cacheiq -G cacheiq
USER cacheiq

EXPOSE 3000

CMD ["node", "src/server.js"]
