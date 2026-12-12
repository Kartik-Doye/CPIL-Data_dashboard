# Stage 1: Build Frontend & Compiled Node.js Server Bundles
FROM node:22-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY patches ./patches
RUN npm ci

COPY . .
RUN npm run build

# Stage 2: Minimal Production Runtime Image
FROM node:22-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=5050

# Chromium dependencies for optional whatsapp-web.js mode (or use meta_cloud_api)
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

ENV WHATSAPP_CHROME_EXECUTABLE_PATH=/usr/bin/chromium

COPY package.json package-lock.json ./
COPY patches ./patches
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY --from=builder /app/product-config.json ./product-config.json
COPY --from=builder /app/Analytical\ Dashboard/company_logo.jpeg ./Analytical\ Dashboard/company_logo.jpeg
COPY --from=builder /app/Analytical\ Dashboard/email_signature.png ./Analytical\ Dashboard/email_signature.png
COPY --from=builder /app/Analytical\ Dashboard/SQL ./Analytical\ Dashboard/SQL
COPY --from=builder /app/Manual\ Work ./Manual\ Work

RUN mkdir -p /app/logs /app/backups /app/.wwebjs_auth && chown -R node:node /app
USER node

EXPOSE 5050
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:5050/api/health || exit 1

CMD ["node", "dist-server/server.mjs"]
