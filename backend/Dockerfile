# ── Stage 1: builder ─────────────────────────────────────────────
FROM node:22-slim AS builder

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# ── Stage 2: production ───────────────────────────────────────────
FROM node:22-slim AS production

WORKDIR /app

# Only copy what we need — keeps image lean
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/src ./src
COPY --from=builder /app/sql ./sql
COPY --from=builder /app/package.json ./package.json

# Non-root user for security
RUN groupadd -r cacheiq && useradd -r -g cacheiq -m cacheiq
USER cacheiq

EXPOSE 3000

CMD ["node", "src/server.js"]

