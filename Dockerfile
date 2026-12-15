# MAGIDA — Full-Stack Production Image for Railway
# Stage 1: Build Vite + React + PWA frontend bundle
FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ ./
RUN npm run build:prod

# Stage 2: Production Node.js Express Hub serving /api/* + built frontend/dist
FROM node:22-alpine AS runtime
WORKDIR /app/backend

ENV NODE_ENV=production
ENV SERVE_STATIC=true
ENV TRUST_PROXY=1
ENV DISABLE_HUB_DISCOVERY=true
ENV PORT=4000

COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY backend/ ./
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

EXPOSE 4000

CMD ["node", "server.js"]
