#!/usr/bin/env bash
# MarioX OS — build & release. Run as root from /opt/mariox on every deploy:
#   sudo bash deploy/deploy.sh
# First deploy: run once with SEED=1 to load demo data:
#   sudo SEED=1 bash deploy/deploy.sh
set -euo pipefail

APP_DIR=/opt/mariox
WEB_ROOT=/var/www/mariox
cd "$APP_DIR"

echo "==> Installing dependencies…"
npm ci

echo "==> Prisma generate + schema push…"
set -a; source /etc/mariox/api.env; set +a
npm --workspace @mariox/api exec prisma generate
npm --workspace @mariox/api exec prisma db push --skip-generate

if [ "${SEED:-0}" = "1" ]; then
  echo "==> Seeding database…"
  npm run db:seed
fi

echo "==> Building portals…"
npm run build

echo "==> Publishing static files to ${WEB_ROOT}…"
mkdir -p "$WEB_ROOT"/{ceo,manager,employee}
rsync -a --delete apps/ceo-portal/dist/      "$WEB_ROOT/ceo/"
rsync -a --delete apps/manager-portal/dist/  "$WEB_ROOT/manager/"
rsync -a --delete apps/employee-portal/dist/ "$WEB_ROOT/employee/"
cp deploy/landing.html "$WEB_ROOT/index.html"

echo "==> Restarting services…"
chown -R ubuntu:ubuntu "$APP_DIR"
systemctl restart mariox-api
systemctl reload nginx

sleep 2
if curl -fs http://127.0.0.1:4000/api/health >/dev/null; then
  echo "API is up."
else
  echo "WARNING: API health check failed — check: journalctl -u mariox-api -n 50" >&2
  exit 1
fi

echo ""
echo "Deployed. Portals:  http://<server>/ceo/   /manager/   /employee/"
