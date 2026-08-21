# Deploying MarioX OS on a single EC2 instance

Everything runs on one box:

```
Browser ── :80 nginx ──┬── /            → landing page (portal chooser)
                       ├── /ceo/*       → CEO portal      (static build)
                       ├── /manager/*   → Manager portal  (static build)
                       ├── /employee/*  → Employee portal (static build)
                       └── /api/*       → Node API :4000 (systemd service)
                                              └── PostgreSQL (localhost)
```

Because all three portals and the API share one origin, cookies and CORS
"just work" — the production builds call the API at the relative path `/api`.

## 1. Launch the instance

- **AMI:** Ubuntu Server 22.04 or 24.04 LTS
- **Size:** t3.small minimum (Node + Postgres + builds; t3.micro will struggle
  with `vite build`)
- **Disk:** 20 GB gp3
- **Security group:** inbound TCP 22 (your IP), 80 (anywhere), 443 (anywhere,
  for HTTPS later)

## 2. Copy the project to the server

From the project root on Windows (PowerShell) — pack everything except
dependencies and builds, then upload:

```powershell
tar --exclude=node_modules --exclude=dist --exclude=.env -czf mariox.tgz .
scp -i your-key.pem mariox.tgz ubuntu@EC2_IP:/tmp/
```

On the server:

```bash
sudo mkdir -p /opt/mariox
sudo tar -xzf /tmp/mariox.tgz -C /opt/mariox
sudo chown -R ubuntu:ubuntu /opt/mariox
```

(If you push the repo to GitHub later, `git clone` into `/opt/mariox` instead —
updates become `git pull` + deploy.)

## 3. One-time provisioning

```bash
cd /opt/mariox
sudo bash deploy/setup-ec2.sh
```

This installs Node 20, nginx and PostgreSQL, creates the `marioxos` database
with a random password, generates `/etc/mariox/api.env` (random JWT secret,
`COOKIE_SECURE=false` for plain-HTTP serving), installs the systemd unit and
the nginx site. Review the env file afterwards:

```bash
sudo nano /etc/mariox/api.env    # change SEED_PASSWORD before seeding!
```

## 4. First deploy (build + seed + start)

```bash
cd /opt/mariox
sudo SEED=1 bash deploy/deploy.sh
```

The script runs `npm ci`, Prisma generate + `db push`, seeds demo data
(`SEED=1` only on the first run), builds the three portals, publishes them to
`/var/www/mariox`, restarts the API service and reloads nginx, then checks
`/api/health`.

Open `http://EC2_IP/` — the landing page links to the three portals. Seeded
logins are printed by the seed (e.g. `ceo@example.com` with the seed password).

## 5. Updating later

Re-upload the code (step 2), then:

```bash
cd /opt/mariox
sudo bash deploy/deploy.sh      # no SEED=1 — never reseed a live database
```

## 6. HTTPS (recommended)

With a domain pointed at the instance:

```bash
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d yourdomain.com
```

Then in `/etc/mariox/api.env` set `COOKIE_SECURE=true` and
`CORS_ORIGINS=https://yourdomain.com`, and:

```bash
sudo systemctl restart mariox-api
```

> **Note:** browser system notifications (the follow-up reminders) only work
> on secure origins — until HTTPS is set up, users get the in-app toast
> reminders but not OS-level notifications.

## 7. Operations cheat-sheet

```bash
sudo systemctl status mariox-api          # is the API running?
sudo journalctl -u mariox-api -n 100 -f   # API logs
sudo nginx -t && sudo systemctl reload nginx
sudo -u postgres psql marioxos            # database console
curl -s http://127.0.0.1:4000/api/health  # health probe
```

| Thing            | Where                                   |
|------------------|-----------------------------------------|
| Code             | `/opt/mariox`                           |
| API env/secrets  | `/etc/mariox/api.env` (chmod 600)       |
| Static portals   | `/var/www/mariox/{ceo,manager,employee}`|
| nginx site       | `/etc/nginx/sites-available/mariox`     |
| systemd unit     | `/etc/systemd/system/mariox-api.service`|
