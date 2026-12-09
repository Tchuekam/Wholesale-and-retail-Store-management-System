#!/usr/bin/env bash
# MAGIDA Store Hub deploy script — clean install, build frontend, restart API, reload nginx, verify health.
# Adjust PROJECT_DIR to wherever you cloned this on the VPS.
set -euo pipefail

PROJECT_DIR="${PROJECT_DIR:-/var/www/supermarket}"

echo "==> Pulling latest..."
cd "$PROJECT_DIR"
git pull --ff-only

echo "==> Installing & building frontend..."
cd "$PROJECT_DIR/frontend"
npm ci
npm run build:prod

echo "==> Installing backend production dependencies..."
cd "$PROJECT_DIR/backend"
npm ci --omit=dev

echo "==> Restarting API..."
pm2 restart supermarket-api --update-env

echo "==> Reloading nginx..."
sudo nginx -t && sudo systemctl reload nginx

echo "==> Verifying health check..."
sleep 2
curl -sf http://localhost:4000/api/health
echo ""
echo "==> Deploy succeeded."
