/**
 * Manageo Adaptive Precision Reminder Scheduler (VPS / PM2)
 *
 * - Zero external dependencies (no dotenv needed — parses env files directly via node:fs)
 * - Uses adaptive sleep intervals based on `nextDueInMs` from `/api/notifications/cron`:
 *   wakes up right as the next reminder becomes due (min 1s, max 15s idle cap).
 * - Single-flight guard + exponential backoff on transient failures.
 * - Triggers `/api/cron/morning-summary` cleanly once at the top of each hour.
 */

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import https from "node:https";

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
      let val = cleaned.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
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

for (const candidate of [
  "/home/ubuntu/configs/manageo/frontend.env",
  "/home/ubuntu/configs/manageo/backend.env",
  "/home/ubuntu/apps/manageo/backend/.env",
  "/home/ubuntu/apps/manageo/frontend/.env",
  path.resolve(process.cwd(), "backend/.env"),
  path.resolve(process.cwd(), "frontend/.env"),
]) {
  loadEnvFile(candidate);
}

const CRON_URL =
  process.env.CRON_URL || "http://127.0.0.1:4000/api/notifications/cron";
const CRON_SECRET = process.env.CRON_SECRET || "";

const MIN_INTERVAL_MS = 1000;
const MAX_IDLE_INTERVAL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 15_000;

let inFlight = false;
let consecutiveFailures = 0;
let lastMorningHourKey = "";
let timerId = null;

console.log("[Scheduler] Starting Manageo Adaptive Precision Cron Worker");
console.log(`[Scheduler] Target URL: ${CRON_URL}`);
console.log(
  `[Scheduler] Adaptive cadence: 1s near due reminders, ${MAX_IDLE_INTERVAL_MS / 1000}s max idle poll`
);

function requestJson(targetUrl) {
  return new Promise((resolve, reject) => {
    try {
      const reqUrl = new URL(targetUrl);
      if (CRON_SECRET) {
        reqUrl.searchParams.set("key", CRON_SECRET);
      }
      const client = reqUrl.protocol === "https:" ? https : http;
      const headers = { Accept: "application/json" };
      if (CRON_SECRET) {
        headers["x-cron-secret"] = CRON_SECRET;
      }

      const req = client.get(reqUrl.toString(), { headers }, (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            parsed = null;
          }
          resolve({ status: res.statusCode || 0, raw: data, json: parsed });
        });
        res.on("error", reject);
      });

      req.setTimeout(REQUEST_TIMEOUT_MS, () => {
        req.destroy(new Error(`Timed out after ${REQUEST_TIMEOUT_MS}ms`));
      });
      req.on("error", reject);
    } catch (err) {
      reject(err);
    }
  });
}

function getMorningSummaryUrl() {
  const u = new URL(CRON_URL);
  u.pathname = u.pathname.replace(
    /\/api\/notifications\/cron\/?$/,
    "/api/cron/morning-summary"
  );
  if (!u.pathname.endsWith("/morning-summary")) {
    u.pathname = "/api/cron/morning-summary";
  }
  return u.toString();
}

function scheduleNext(delayMs) {
  if (timerId) clearTimeout(timerId);
  const clamped = Math.max(MIN_INTERVAL_MS, Math.round(delayMs));
  timerId = setTimeout(() => {
    void tick();
  }, clamped);
}

async function tick() {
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
      }

      if (typeof nextDueInMs === "number" && Number.isFinite(nextDueInMs) && nextDueInMs > 0) {
        nextDelayMs = Math.min(Math.max(nextDueInMs + 250, MIN_INTERVAL_MS), MAX_IDLE_INTERVAL_MS);
      } else if (processed > 0) {
        nextDelayMs = 2000;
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

    // Trigger hourly morning summary sweep once per UTC hour
    const now = new Date();
    const hourKey = now.toISOString().slice(0, 13);
    if (hourKey !== lastMorningHourKey && now.getUTCMinutes() <= 2) {
      lastMorningHourKey = hourKey;
      requestJson(getMorningSummaryUrl()).catch((err) => {
        console.warn(
          `[Scheduler] Morning summary error: ${err instanceof Error ? err.message : String(err)}`
        );
      });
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
    scheduleNext(nextDelayMs);
  }
}

void tick();
