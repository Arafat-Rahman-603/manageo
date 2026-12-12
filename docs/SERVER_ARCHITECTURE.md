# Manageo & Production Server Architecture Guide

Complete infrastructure, directory layout, process management, backup, and operations documentation for the Ubuntu production VPS (`13.233.105.191`).

---

## 1. Server Overview & Resource Profile

| Specification | Value |
| --- | --- |
| **OS** | Ubuntu 26.04.1 LTS (`x86_64`) |
| **Compute** | 2 vCPU |
| **Memory** | 1.9 GiB RAM + 4.5 GiB Swap |
| **Root Disk** | 19 GB (`/dev/root`) — **69% used (~5.8 GB free)** after reorganization cleanup (down from 81% / 3.6 GB free) |
| **Node / PM2** | Node.js `v24.22.1`, npm `12.2.3`, PM2 `7.0.4` |
| **Rust Toolchain** | `rustc 1.93.1` / `cargo 1.93.1` |
| **Web Server / TLS** | Nginx + Certbot (Let's Encrypt) |

> **Resource Constraint Rule:** Because the VPS runs on 1.9 GiB RAM + 4.5 GiB Swap, builds must always run sequentially with bounded parallelism (`CARGO_BUILD_JOBS=1` for Rust, `NODE_OPTIONS="--max-old-space-size=1536"` for Next.js) and `backend/target/` is deleted immediately after copying the stripped release binary.

---

## 2. Directory Layout (`/home/ubuntu/`)

Everything under `/home/ubuntu/` is separated by responsibility so codebases stay clean, secrets stay isolated outside Git repositories, logs stay rotated, and backups stay predictable:

```text
/home/ubuntu/
├── SERVER_GUIDE.md                  # On-server copy of this documentation
├── apps/                            # Active production codebases ONLY
│   ├── manageo/                     # https://github.com/Arafat-Rahman-603/manageo.git (branch: main)
│   │   ├── backend/                 # Rust Axum API source (.env -> symlink to ~/configs/manageo/backend.env)
│   │   ├── bin/
│   │   │   └── manageo-backend      # Stripped Rust release binary (~28 MB)
│   │   └── frontend/                # Built Next.js 16 frontend (.env -> symlink to ~/configs/manageo/frontend.env)
│   └── netspeedcheck/               # NetSpeedCheck Next.js web + speedtest server
├── configs/                         # Centralized secrets, PM2 config & Nginx snapshots (chmod 700)
│   ├── manageo/
│   │   ├── backend.env              # Manageo backend environment variables (chmod 600)
│   │   └── frontend.env             # Manageo frontend & scheduler environment variables (chmod 600)
│   ├── nginx/                       # Reference copies of active /etc/nginx/sites-available/ configs
│   └── pm2/
│       └── ecosystem.config.cjs     # Single source of truth for all 5 PM2 processes
├── backups/                         # Automated snapshots & rollback artifacts (chmod 700)
│   ├── daily/YYYY-MM-DD/            # Automated daily snapshots (env, nginx, pm2; 14-day retention)
│   ├── releases/                    # Previous compiled manageo-backend rollback binaries (last 3 kept)
│   ├── env/                         # Timestamped pre-migration & legacy env backups (chmod 600)
│   ├── nginx/                       # Archived Nginx .bak / pre-reorg site backups
│   └── pm2/                         # Pre-reorg PM2 process dump backups
├── scripts/                         # Executable deployment, backup & health scripts
│   ├── deploy-manageo.sh            # 1-command pull, Rust+Next build, reload & healthcheck
│   ├── backup-server.sh             # Daily config/env/Nginx/PM2 backup script (runs via cron)
│   ├── server-status.sh             # Instant system RAM/disk/PM2/ports/HTTP health dashboard
│   └── manageo-scheduler.mjs        # Continuous 60s notification cron worker
└── logs/                            # Structured per-app logs (rotated daily by logrotate)
    ├── backup.log                   # Output from daily cron backup
    ├── manageo/                     # backend-out/error, frontend-out/error, scheduler-out/error
    └── netspeedcheck/               # web-out/error, speedserver-out/error
```

### Why Each Folder Exists
- **`apps/`**: Only live repositories and compiled runtime artifacts live here. Because `.env` files are symlinks pointing to `~/configs/`, `git pull` never hits untracked secret conflicts and rotating a secret only touches one file.
- **`configs/` (`700`)**: Holds all secrets (`600`), the unified PM2 ecosystem file, and Nginx reference configs in one backed-up location.
- **`backups/` (`700`)**: Isolates rollback binaries (`releases/`), pre-reorg archives, and automated daily snapshots (`daily/`) with strict file permissions.
- **`scripts/`**: Standardizes deployments, backups, status checks, and the notification scheduler so manual ad-hoc commands are unnecessary.
- **`logs/`**: Centralizes all application logs outside `~/.pm2/logs` so `logrotate` cleanly compresses and truncates them.

---

## 3. Active Services, Domains & Port Map

| Service / Process | Manager | Bind Address / Port | Public Domain / Purpose | Memory Cap |
| --- | --- | --- | --- | --- |
| `manageo-backend` | PM2 | `127.0.0.1:4000` | Rust Axum REST, SSE & WebRTC API | `300M` |
| `manageo` | PM2 | `*:3000` (Nginx upstream) | `https://manageo.axiomixs.com` (Next.js 16) | `512M` |
| `manageo-scheduler` | PM2 | Background worker | Triggers `/api/notifications/cron` every 60s | `150M` |
| `netspeedcheck-web` | PM2 | `*:3003` (Nginx upstream) | `https://netspeedcheck.online` | `450M` |
| `netspeedcheck-speedserver` | PM2 | `127.0.0.1:4010` | `https://speed1.netspeedcheck.online` | `200M` |
| `nginx` | Systemd | `0.0.0.0:80, 443` | Reverse proxy + Certbot TLS termination | — |
| `redis-server` | Systemd | `127.0.0.1:6379` | Local Redis instance | — |
| Coturn TURN/STUN | Systemd | `3478`, `3479`, `5349`, `5350` | WebRTC relay & NAT traversal | — |

---

## 4. Environment, Security & Nginx Configuration

### Secret Isolation & File Permissions
- `~/configs/`, `~/configs/manageo/`, `~/backups/`, `~/backups/env/`, and `~/backups/daily/*` are locked down with `chmod 700`.
- All `.env` files inside `~/configs/manageo/` and `~/backups/` are `chmod 600`.
- Symlinks in the Manageo app:
  - `/home/ubuntu/apps/manageo/backend/.env` → `/home/ubuntu/configs/manageo/backend.env`
  - `/home/ubuntu/apps/manageo/frontend/.env` → `/home/ubuntu/configs/manageo/frontend.env`
- `~/configs/manageo/backend.env` includes `CORS_ALLOWED_ORIGINS=https://manageo.axiomixs.com` for explicit CORS origin enforcement.

### Nginx Routing (`/etc/nginx/sites-available/`)
- Active enabled symlinks in `/etc/nginx/sites-enabled/`: `manageo`, `netspeedcheck`, `productvideostudio.com`.
- `manageo` reverse proxy config (`/etc/nginx/sites-available/manageo`):
  - Terminates HTTPS via Certbot certificates.
  - Enforces `client_max_body_size 50M`.
  - Dedicated `location = /api/notifications/sse` block with `proxy_buffering off`, `proxy_cache off`, `gzip off`, `proxy_read_timeout 3600s`, and `proxy_send_timeout 3600s` for uninterrupted real-time SSE streams (messages, calls, reminders).
  - Security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`) are emitted by Next.js `next.config.ts`.

---

## 5. PM2 Ecosystem & Boot Persistence

All 5 production processes are defined in `/home/ubuntu/configs/pm2/ecosystem.config.cjs`.

- **Boot Auto-Start:** `pm2-ubuntu.service` is registered and `enabled` in `/etc/systemd/system/pm2-ubuntu.service`, running `pm2 resurrect` on reboot from `/home/ubuntu/.pm2/dump.pm2`.
- Whenever PM2 processes or ecosystem configs change:
  ```bash
  pm2 reload /home/ubuntu/configs/pm2/ecosystem.config.cjs
  pm2 save
  ```

---

## 6. Automated Backups & Log Rotation

### Daily Backup Cron
- **Schedule:** `30 3 * * * /home/ubuntu/scripts/backup-server.sh >> /home/ubuntu/logs/backup.log 2>&1` (03:30 UTC daily)
- **What is backed up:** `~/configs/manageo/*.env` (`chmod 600`), `~/configs/pm2/ecosystem.config.cjs`, `~/.pm2/dump.pm2`, and `/etc/nginx/sites-available/*` into `/home/ubuntu/backups/daily/YYYY-MM-DD/`.
- **Retention:** Daily backup folders older than **14 days** are automatically pruned.

### Log Rotation (`/etc/logrotate.d/ubuntu-apps`)
Rotates `/home/ubuntu/logs/*/*.log` and `/home/ubuntu/logs/*.log` automatically:
- `daily`, `rotate 7`, `compress`, `delaycompress`, `copytruncate`, `maxsize 25M`, `missingok`, `notifempty`.

---

## 7. Operations & Troubleshooting Playbook

### Check Full Server Status
```bash
/home/ubuntu/scripts/server-status.sh
```
Prints uptime, RAM/swap, disk usage, `pm2 list`, listening ports, Manageo Git HEAD, and HTTP status codes for local (`:4000`, `:3000`, `:3003`) and public HTTPS domains.

### Deploy Latest Manageo Update (1 Command)
```bash
/home/ubuntu/scripts/deploy-manageo.sh
```
This script automatically:
1. Snapshots the current `manageo-backend` binary (keeps last 3) and triggers `backup-server.sh`.
2. Pulls `origin/main` cleanly with `git pull --ff-only`.
3. Verifies `.env` symlinks.
4. Compiles Rust release binary with `CARGO_BUILD_JOBS=1`, strips `/home/ubuntu/apps/manageo/bin/manageo-backend`, and removes `backend/target/`.
5. Installs frontend dependencies (`npm install --no-audit --no-fund`) and builds Next.js with `NODE_OPTIONS="--max-old-space-size=1536"`.
6. Reloads `manageo-backend`, `manageo`, and `manageo-scheduler` in PM2, saves `dump.pm2`, and verifies HTTP `200` on `:4000/api/health`, `:3000/login`, and `https://manageo.axiomixs.com/login`.

### Rollback Backend Binary (If Ever Needed)
```bash
ls -lt /home/ubuntu/backups/releases/
cp -p /home/ubuntu/backups/releases/<previous-binary> /home/ubuntu/apps/manageo/bin/manageo-backend
pm2 restart manageo-backend
```

### Run Manual Backup Immediately
```bash
/home/ubuntu/scripts/backup-server.sh
```

### Inspect Logs or Test Nginx
```bash
pm2 logs manageo --lines 50
tail -n 100 /home/ubuntu/logs/manageo/backend-error.log
sudo nginx -t && sudo systemctl reload nginx
```
