# Manageo — Decoupled 3-Part Architecture

Manageo is a full-featured Personal & Team Operating System split into three standalone, clean-boundary projects sharing a unified MongoDB schema and JWT/HS256 security layer:

| Part | Directory | Stack | Default Port | Role |
| :--- | :--- | :--- | :--- | :--- |
| **Backend** | `backend/` | **Rust** (Axum 0.8 + Tokio + MongoDB 3.x + Rustls) | `4000` | All REST APIs, Vault AES-256-GCM crypto, cent-exact Finance engine, PDF/QR Invoices, SSE Hub, WebRTC Call Signaling, MCP Server (`/api/mcp`), OAuth 2.1, Multi-provider AI & RAG, Cron & Incidents |
| **Web Frontend** | `frontend/` | **Next.js 16.3.6** (React 19 + TypeScript + Tailwind v4 Stitch UI) | `3000` | Responsive Web App + NextAuth session layer + Streaming BFF Proxy (`/api/[...path]`, `/.well-known/[...path]`) calling `RUST_BACKEND_URL` |
| **Mobile App** | `app/` | **Expo SDK 53** (React Native + TypeScript + Stitch Light/Dark) | `8081` | Native companion & OS client (`Today`, `Tasks`, `Money & Investments`, `Messages & Calls`, `Notes & Ideas`, `Routines`, `Documents`, `Custom Sections`, `Vault`, `Notifications`, `Workspaces`, `Instant Support`, `Profile & Settings`) |

## Quick Start

### 1. Rust Backend (`backend/`)
Copy `backend/.env.example` to `backend/.env` (ensuring `MONGODB_URI` and `NEXTAUTH_SECRET` match `frontend/.env`):
```bash
npm run dev:backend
# or: cargo run --manifest-path backend/Cargo.toml
```

### 2. Next.js Web Frontend (`frontend/`)
Configure `RUST_BACKEND_URL=http://127.0.0.1:4000` and `NEXTAUTH_SECRET` in `frontend/.env.local`:
```bash
npm run dev:frontend
# or: npm --prefix frontend run dev
```

### 3. Expo Mobile App (`app/`)
Configure `EXPO_PUBLIC_API_URL=http://localhost:4000` (or LAN IP when testing on device):
```bash
npm run dev:app
# or: npm --prefix app run start
```

## Verification Commands
- **Backend**: `cargo clippy --manifest-path backend/Cargo.toml --all-targets -- -D warnings && cargo test --manifest-path backend/Cargo.toml && cargo build --manifest-path backend/Cargo.toml`
- **Frontend**: `npm --prefix frontend run lint && npm --prefix frontend test && npm --prefix frontend run build`
- **Expo App**: `npm --prefix app run typecheck && npm --prefix app test`
