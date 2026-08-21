#!/usr/bin/env bash
# MarioX OS — one-time provisioning for a fresh Ubuntu 22.04/24.04 EC2 box.
# Run as root AFTER the code is at /opt/mariox:   sudo bash deploy/setup-ec2.sh
set -euo pipefail

APP_DIR=/opt/mariox
WEB_ROOT=/var/www/mariox
DB_NAME=marioxos
DB_USER=mariox
DB_PASS="${DB_PASS:-$(openssl rand -hex 16)}"

if [ ! -f "$APP_DIR/package.json" ]; then
  echo "ERROR: put the project at $APP_DIR first (see DEPLOY.md)." >&2
  exit 1
fi

echo "==> Installing Node 20, nginx, PostgreSQL…"
if ! command -v node >/dev/null || [ "$(node -v | cut -c2-3)" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
fi
apt-get update -y
apt-get install -y nodejs nginx postgresql postgresql-contrib rsync

echo "==> Creating database ${DB_NAME} and user ${DB_USER}…"
sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${DB_USER}') THEN
    CREATE ROLE ${DB_USER} LOGIN PASSWORD '${DB_PASS}';
  ELSE
    ALTER ROLE ${DB_USER} WITH PASSWORD '${DB_PASS}';
  END IF;
END \$\$;
SQL
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1 \
  || sudo -u postgres createdb -O "${DB_USER}" "${DB_NAME}"
sudo -u postgres psql -d "${DB_NAME}" -c "GRANT ALL ON SCHEMA public TO ${DB_USER};"

echo "==> Writing /etc/mariox/api.env…"
mkdir -p /etc/mariox
if [ ! -f /etc/mariox/api.env ]; then
  JWT_SECRET=$(openssl rand -hex 32)
  PUBLIC_IP=$(curl -fs --max-time 3 http://169.254.169.254/latest/meta-data/public-ipv4 || echo "YOUR_EC2_IP")
  cat > /etc/mariox/api.env <<ENV
NODE_ENV=production
PORT=4000
DATABASE_URL="postgresql://${DB_USER}:${DB_PASS}@localhost:5432/${DB_NAME}?schema=public"
JWT_SECRET="${JWT_SECRET}"
CORS_ORIGINS="http://${PUBLIC_IP}"
COOKIE_SECURE=false
SEED_PASSWORD="Password123!"
ENV
  chmod 600 /etc/mariox/api.env
  echo "    created (db password and JWT secret generated)."
else
  echo "    /etc/mariox/api.env already exists — left untouched."
fi

echo "==> Installing systemd service and nginx site…"
cp "$APP_DIR/deploy/mariox-api.service" /etc/systemd/system/mariox-api.service
systemctl daemon-reload
systemctl enable mariox-api

mkdir -p "$WEB_ROOT"
cp "$APP_DIR/deploy/nginx-mariox.conf" /etc/nginx/sites-available/mariox
ln -sf /etc/nginx/sites-available/mariox /etc/nginx/sites-enabled/mariox
rm -f /etc/nginx/sites-enabled/default
nginx -t

echo ""
echo "Provisioning done. Next:  sudo bash deploy/deploy.sh   (build + start)"
