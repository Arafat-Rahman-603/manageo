# Manageo GitHub & Production Hosting Guide

This workspace uses a 3-part architecture:
- **`backend/`**: Rust (Axum 0.8 + Tokio + MongoDB) — port `4000`
- **`frontend/`**: Next.js 16 (App Router + BFF Proxy) — port `3000`
- **`app/`**: Expo SDK 53 (React Native)

---

## 1. Create a New GitHub Repo & Push (Windows PowerShell)

Option A — **Create via Browser + Push** (no extra CLI required):
1. Open https://github.com/new and create an empty repository (for example: `manageo-platform`) **without** initializing README/.gitignore.
2. Run in PowerShell from the repo root:
```powershell
git remote set-url origin https://github.com/<YOUR_USERNAME>/manageo-platform.git
# (Or keep old origin and add a new remote: git remote add new-origin https://github.com/<YOUR_USERNAME>/manageo-platform.git)
git branch -M main
git push -u origin main
```

Option B — **Install GitHub CLI (`gh`) and create directly from terminal**:
```powershell
winget install --id GitHub.cli -e
gh auth login
gh repo create manageo-platform --private --source=. --remote=origin --push
```

---

## 2. Host `backend/` (Rust) on Ubuntu VPS (Systemd + Nginx SSE)

On your Ubuntu server:
```bash
sudo apt update && sudo apt install -y curl build-essential pkg-config nginx certbot python3-certbot-nginx
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"

git clone https://github.com/<YOUR_USERNAME>/manageo-platform.git
cd manageo-platform/backend
cp .env.example .env
# Edit .env with your MONGODB_URI, NEXTAUTH_SECRET, CLOUDINARY_*, RESEND_*, OPENROUTER_* keys
nano .env

cargo build --release
```

Create `/etc/systemd/system/manageo-backend.service`:
```ini
[Unit]
Description=Manageo Rust Backend
After=network.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/home/ubuntu/manageo-platform/backend
ExecStart=/home/ubuntu/manageo-platform/backend/target/release/manageo-backend
Restart=always
RestartSec=3
Environment=RUST_LOG=info

[Install]
WantedBy=multi-user.target
```
Enable & start:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now manageo-backend
```

Nginx reverse proxy (CRITICAL: keep `proxy_buffering off;` for real-time SSE calls & chat):
```nginx
server {
    server_name api.yourdomain.com;
    location / {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }
}
```
```bash
sudo certbot --nginx -d api.yourdomain.com
```

*(Alternatively, run Docker directly anywhere with `backend/Dockerfile`: `docker build -t manageo-backend ./backend && docker run -d -p 4000:4000 --env-file ./backend/.env manageo-backend`.)*

---

## 3. Host `frontend/` (Next.js) on Vercel OR Ubuntu VPS

### Option A: Vercel (Recommended for Next.js)
```bash
npm i -g vercel
cd frontend
vercel
vercel --prod
```
Set Vercel **Root Directory** to `frontend` and configure Environment Variables:
- `RUST_BACKEND_URL=https://api.yourdomain.com`
- `NEXTAUTH_SECRET=<EXACT_SAME_SECRET_AS_RUST_BACKEND>`
- `NEXTAUTH_URL=https://yourdomain.com`
- `NEXT_PUBLIC_APP_URL=https://yourdomain.com`

### Option B: Ubuntu VPS with PM2
```bash
cd ~/manageo-platform/frontend
npm ci
npm run build
pm2 start npm --name manageo-frontend -- run start
pm2 save
```

---

## 4. Build & Host `app/` (Expo Mobile App)

```bash
npm i -g eas-cli
cd app
eas login
# Build Android APK for testing:
EXPO_PUBLIC_API_URL=https://api.yourdomain.com eas build -p android --profile preview
# Build production store binaries:
EXPO_PUBLIC_API_URL=https://api.yourdomain.com eas build -p all --profile production
```
