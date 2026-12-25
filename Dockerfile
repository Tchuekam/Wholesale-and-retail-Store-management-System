# MAGIDA — Full-Stack Production Image for Railway
# Stage 1: Build Vite + React + PWA frontend bundle
FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend

ARG GIT_COMMIT=unknown
ARG RAILWAY_GIT_COMMIT_SHA=
ENV GIT_COMMIT=$GIT_COMMIT
ENV RAILWAY_GIT_COMMIT_SHA=$RAILWAY_GIT_COMMIT_SHA

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ ./
RUN npm run build:prod

# Stage 2: Build Super-Admin Private Command Center bundle
FROM node:22-alpine AS command-center-builder
WORKDIR /app/private-command-center

COPY private-command-center/package.json private-command-center/package-lock.json ./
RUN npm ci

COPY private-command-center/ ./
RUN npm run build

# Stage 3: Production Node.js Express Hub serving /api/* + frontend/dist + /command-center
FROM node:22-alpine AS runtime
WORKDIR /app/backend

ARG GIT_COMMIT=unknown
ARG RAILWAY_GIT_COMMIT_SHA=
ENV GIT_COMMIT=$GIT_COMMIT
ENV RAILWAY_GIT_COMMIT_SHA=$RAILWAY_GIT_COMMIT_SHA
ENV NODE_ENV=production
ENV SERVE_STATIC=true
ENV SERVE_COMMAND_CENTER=true
ENV TRUST_PROXY=1
ENV DISABLE_HUB_DISCOVERY=true
ENV PORT=4000

COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY backend/ ./
COPY --from=frontend-builder /app/frontend/package.json /app/frontend/package.json
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist
COPY --from=command-center-builder /app/private-command-center/dist /app/private-command-center/dist

RUN chown -R node:node /app
USER node

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-4000}/api/health" >/dev/null 2>&1 || exit 1

CMD ["node", "server.js"]
