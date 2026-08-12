#!/usr/bin/env bash
# Supermarket deploy script — rebuild frontend, restart API, reload nginx.
# Adjust PROJECT_DIR to wherever you cloned this on the VPS.
set -e

PROJECT_DIR="/var/www/supermarket"

echo "==> Pulling latest..."
cd "$PROJECT_DIR"
# api.ts sometimes conflicts on pull (same as DivineLink) — reset it first if needed:
# git checkout frontend/src/lib/api.ts
git pull

echo "==> Building frontend..."
cd "$PROJECT_DIR/frontend"
npm install
npm run build

echo "==> Restarting API..."
cd "$PROJECT_DIR/backend"
npm install
pm2 restart supermarket-api

echo "==> Reloading nginx..."
sudo nginx -t && sudo systemctl reload nginx

echo "==> Done. Health check:"
curl -s http://localhost:4000/api/health && echo
