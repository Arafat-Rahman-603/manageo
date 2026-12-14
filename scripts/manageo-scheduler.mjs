/**
 * Manageo Adaptive Precision Reminder Scheduler (VPS / PM2)
 *
 * - Zero external dependencies (parses env files directly via node:fs)
 * - Authoritative env precedence: backend.env / backend/.env first, frontend.env fallback
 * - Uses direct local Rust loopback (`http://127.0.0.1:4000/api/notifications/cron`) by default
 *   to avoid routing 1s-15s cron ticks through public Nginx + Next.js session middleware
 * - Adaptive sleep intervals based on `nextDueInMs` (1s near due reminders, 15s max idle cap)
 * - Uses native `fetch` + `AbortSignal.timeout` + watchdog + clean signal handlers so it can never hang silently
 */

import fs from "node:fs";
import path from "node:path";

function stripInlineComment(rawVal) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < rawVal.length; i += 1) {
    const ch = rawVal[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(rawVal[i - 1]))) {
      return rawVal.slice(0, i).trim();
    }
  }
  return rawVal.trim();
}

function loadEnvFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const cleaned = trimmed.startsWith("export ")
        ? trimmed.slice(7).trimStart()
        : trimmed;
      const eqIdx = cleaned.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = cleaned.slice(0, eqIdx).trim();
      if (!/^[A-Za-z0-9_]+$/.test(key)) continue;
      let val = stripInlineComment(cleaned.slice(eqIdx + 1));
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn(
      `[Scheduler] Could not read env file ${filePath}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

// Backend env files MUST load before frontend env files so CRON_SECRET and PORT match the Rust backend.
for (const candidate of [
  "/home/ubuntu/configs/manageo/backend.env",
  "/home/ubuntu/apps/manageo/backend/.env",
  path.resolve(process.cwd(), "backend/.env"),
  path.resolve(process.cwd(), "../backend/.env"),
  "/home/ubuntu/configs/manageo/frontend.env",
  "/home/ubuntu/apps/manageo/frontend/.env",
  path.resolve(process.cwd(), "frontend/.env"),
  path.resolve(process.cwd(), ".env"),
]) {
  loadEnvFile(candidate);
}

const BACKEND_PORT = process.env.RUST_BACKEND_PORT || process.env.PORT || "4000";
const DEFAULT_LOCAL_CRON_URL = `http://127.0.0.1:${BACKEND_PORT}/api/notifications/cron`;

function resolveCronUrl() {
  const explicitLocal = (process.env.CRON_LOCAL_URL || "").trim();
  if (explicitLocal) return explicitLocal;

  const configured = (process.env.CRON_URL || "").trim();
  if (!configured) return DEFAULT_LOCAL_CRON_URL;

  try {
    const parsed = new URL(configured);
    const isLocalHost =
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1";
    if (!isLocalHost && process.env.CRON_FORCE_EXTERNAL !== "1") {
      console.warn(
        `[Scheduler] Ignoring external CRON_URL (${configured}); using local Rust loopback ${DEFAULT_LOCAL_CRON_URL}`
      );
      return DEFAULT_LOCAL_CRON_URL;
    }
  } catch {
    return DEFAULT_LOCAL_CRON_URL;
  }

  return configured;
}

const CRON_URL = resolveCronUrl();
const CRON_SECRET = (process.env.CRON_SECRET || "").trim();

if (!CRON_SECRET) {
  console.error(
    "[Scheduler] FATAL: CRON_SECRET is missing or empty. Exiting so PM2 highlights configuration error."
  );
  process.exit(1);
}

const MIN_INTERVAL_MS = 1000;
const MAX_IDLE_INTERVAL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 15_000;
const WATCHDOG_INTERVAL_MS = 30_000;
const WATCHDOG_STALE_MS = 120_000;
const HEARTBEAT_INTERVAL_MS = 15 * 60_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

let inFlight = false;
let shuttingDown = false;
let consecutiveFailures = 0;
let timerId = null;
let lastTickCompletedAt = Date.now();
let lastHeartbeatLogAt = Date.now();

console.log("[Scheduler] Starting Manageo Adaptive Precision Cron Worker");
console.log(`[Scheduler] Target URL: ${CRON_URL}`);
console.log(
  `[Scheduler] Adaptive cadence: 1s near due reminders, ${MAX_IDLE_INTERVAL_MS / 1000}s max idle poll`
);

async function requestJson(targetUrl) {
  const reqUrl = new URL(targetUrl);
  reqUrl.searchParams.set("key", CRON_SECRET);

  const res = await fetch(reqUrl.toString(), {
    method: "GET",
    headers: {
      Accept: "application/json",
      "x-cron-secret": CRON_SECRET,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const text = await res.text();
  const capped = text.length > MAX_RESPONSE_BYTES ? text.slice(0, MAX_RESPONSE_BYTES) : text;
  let json = null;
  try {
    json = capped ? JSON.parse(capped) : null;
  } catch {
    json = null;
  }
  return { status: res.status, raw: capped, json };
}

function scheduleNext(delayMs) {
  if (shuttingDown) return;
  if (timerId) clearTimeout(timerId);
  const clamped = Math.min(Math.max(MIN_INTERVAL_MS, Math.round(delayMs)), MAX_IDLE_INTERVAL_MS * 2);
  timerId = setTimeout(() => {
    void tick();
  }, clamped);
}

async function tick() {
  if (shuttingDown) return;
  if (inFlight) {
    scheduleNext(MIN_INTERVAL_MS);
    return;
  }
  inFlight = true;
  let nextDelayMs = MAX_IDLE_INTERVAL_MS;

  try {
    const res = await requestJson(CRON_URL);
    if (res.status >= 200 && res.status < 300) {
      consecutiveFailures = 0;
      const processed = Number(res.json?.processedCount || 0);
      const sent = Number(res.json?.sentCount || 0);
      const nextDueInMs = res.json?.nextDueInMs;

      if (processed > 0 || sent > 0) {
        console.log(
          `[Scheduler] ${new Date().toISOString()} processed=${processed} sent=${sent} nextDueInMs=${nextDueInMs ?? "null"}`
        );
        lastHeartbeatLogAt = Date.now();
      } else if (Date.now() - lastHeartbeatLogAt >= HEARTBEAT_INTERVAL_MS) {
        console.log(
          `[Scheduler] Heartbeat ${new Date().toISOString()} healthy idle nextDueInMs=${nextDueInMs ?? "null"}`
        );
        lastHeartbeatLogAt = Date.now();
      }

      if (typeof nextDueInMs === "number" && Number.isFinite(nextDueInMs) && nextDueInMs > 0) {
        nextDelayMs = Math.min(Math.max(nextDueInMs + 250, MIN_INTERVAL_MS), MAX_IDLE_INTERVAL_MS);
      } else if (processed > 0) {
        nextDelayMs = MIN_INTERVAL_MS;
      } else {
        nextDelayMs = MAX_IDLE_INTERVAL_MS;
      }
    } else {
      consecutiveFailures += 1;
      const backoff = Math.min(5000 * Math.pow(2, Math.min(consecutiveFailures - 1, 3)), 30_000);
      nextDelayMs = backoff;
      console.error(
        `[Scheduler] Cron HTTP ${res.status}: ${res.raw?.slice(0, 200) || "empty"} (retry in ${backoff}ms)`
      );
    }
  } catch (err) {
    consecutiveFailures += 1;
    const backoff = Math.min(5000 * Math.pow(2, Math.min(consecutiveFailures - 1, 3)), 30_000);
    nextDelayMs = backoff;
    console.error(
      `[Scheduler] Request error: ${err instanceof Error ? err.message : String(err)} (retry in ${backoff}ms)`
    );
  } finally {
    inFlight = false;
    lastTickCompletedAt = Date.now();
    scheduleNext(nextDelayMs);
  }
}

const watchdog = setInterval(() => {
  const stalledForMs = Date.now() - lastTickCompletedAt;
  if (stalledForMs > WATCHDOG_STALE_MS) {
    console.error(
      `[Scheduler] FATAL: Watchdog detected stalled tick loop (${Math.round(stalledForMs / 1000)}s without completion). Exiting for PM2 recovery.`
    );
    process.exit(1);
  }
}, WATCHDOG_INTERVAL_MS);
watchdog.unref?.();

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (timerId) clearTimeout(timerId);
  clearInterval(watchdog);
  console.log(`[Scheduler] Received ${signal}; exiting cleanly.`);
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (reason) => {
  console.error("[Scheduler] Unhandled rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[Scheduler] Uncaught exception:", err);
  process.exit(1);
});

void tick();
