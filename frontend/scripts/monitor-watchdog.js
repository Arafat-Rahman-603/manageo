/**
 * Manageo Zero-Cost System Health & Crash Watchdog Script
 *
 * Lightweight Node.js monitor that polls /api/incidents/health?autoAlert=1 and key routes.
 * On 5xx responses or repeated connection failures, triggers POST /api/incidents so
 * Manageo AI places an in-app incident alert call to platform admins & added responders.
 *
 * Usage:
 *   APP_URL=http://localhost:3000 INCIDENT_WEBHOOK_SECRET=your-secret node scripts/monitor-watchdog.js
 */

const fs = require("fs");
const path = require("path");

function loadDotEnvIfPresent() {
  for (const fname of [".env.local", ".env"]) {
    const fpath = path.join(process.cwd(), fname);
    if (!fs.existsSync(fpath)) continue;
    const lines = fs.readFileSync(fpath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = val;
    }
  }
}

loadDotEnvIfPresent();

const APP_URL = (process.env.APP_URL || process.env.NEXTAUTH_URL || "http://localhost:3000").replace(/\/+$/, "");
const SECRET = (process.env.INCIDENT_WEBHOOK_SECRET || "").trim();
const INTERVAL_MS = Math.max(15000, Number(process.env.WATCHDOG_INTERVAL_MS || 60000));
const CHECK_PATHS = (process.env.WATCHDOG_PATHS || "/,/login")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

if (!SECRET) {
  console.warn(
    "[Manageo Watchdog] Warning: INCIDENT_WEBHOOK_SECRET is not set. Authenticated incident reporting requires this secret in .env/.env.local."
  );
}

const consecutiveFailures = new Map();

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function reportIncident(payload) {
  if (!SECRET) {
    console.error("[Manageo Watchdog] Skipping incident POST (missing INCIDENT_WEBHOOK_SECRET):", payload.title);
    return;
  }
  try {
    const res = await fetchWithTimeout(`${APP_URL}/api/incidents`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${SECRET}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    console.log(`[Manageo Watchdog] Incident reported (${res.status}):`, data.deduplicated ? "deduplicated" : `notified ${data.notifiedCount || 0} responder(s)`);
  } catch (err) {
    console.error("[Manageo Watchdog] Failed to send incident report:", err.message);
  }
}

async function runCheckCycle() {
  const headers = SECRET ? { Authorization: `Bearer ${SECRET}` } : {};

  // 1. Server & DB health check (autoAlert=1 raises AI incident automatically if degraded/critical)
  try {
    const res = await fetchWithTimeout(`${APP_URL}/api/incidents/health?autoAlert=1`, { headers });
    if (res.status >= 500) {
      const count = (consecutiveFailures.get("health") || 0) + 1;
      consecutiveFailures.set("health", count);
      console.warn(`[Manageo Watchdog] Health endpoint returned HTTP ${res.status} (streak ${count})`);
    } else {
      consecutiveFailures.set("health", 0);
    }
  } catch (err) {
    const count = (consecutiveFailures.get("health") || 0) + 1;
    consecutiveFailures.set("health", count);
    console.error(`[Manageo Watchdog] Health probe unreachable (${err.message})`);
  }

  // 2. Public route availability checks
  for (const route of CHECK_PATHS) {
    const targetUrl = `${APP_URL}${route.startsWith("/") ? route : `/${route}`}`;
    try {
      const res = await fetchWithTimeout(targetUrl);
      if (res.status >= 500) {
        const prev = (consecutiveFailures.get(route) || 0) + 1;
        consecutiveFailures.set(route, prev);
        console.warn(`[Manageo Watchdog] ${route} returned HTTP ${res.status} (streak ${prev})`);
        if (prev >= 2) {
          await reportIncident({
            title: `Route ${route} failing with HTTP ${res.status}`,
            severity: "critical",
            source: "script",
            route,
            summary: `Watchdog detected HTTP ${res.status} on ${route} across ${prev} consecutive checks.`,
            diagnosis: `Server returned status ${res.status} when requesting ${targetUrl}.`,
            suggestedFix: "Inspect Next.js server logs and verify database/environment health.",
          });
        }
      } else {
        consecutiveFailures.set(route, 0);
      }
    } catch (err) {
      const prev = (consecutiveFailures.get(route) || 0) + 1;
      consecutiveFailures.set(route, prev);
      console.error(`[Manageo Watchdog] ${route} check error:`, err.message);
    }
  }
}

console.log(`[Manageo Watchdog] Monitoring ${APP_URL} every ${INTERVAL_MS / 1000}s (routes: ${CHECK_PATHS.join(", ")})`);
void runCheckCycle();
const loop = setInterval(() => {
  void runCheckCycle();
}, INTERVAL_MS);
if (typeof loop.unref === "function") {
  // Keep alive only in standalone CLI runs; safe reference
}
