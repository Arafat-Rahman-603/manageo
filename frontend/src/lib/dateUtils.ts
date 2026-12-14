/**
 * Date formatting utilities that produce consistent output on both server and client.
 * 
 * IMPORTANT: Never use new Date().toLocaleDateString() without a fixed locale in
 * SSR/hydrated React components — it produces different output on server (Node.js
 * locale) vs client (browser locale), causing hydration mismatches.
 * 
 * Always use these helpers instead.
 */

/**
 * Format a date as DD/MM/YYYY (e.g. 07/10/2026)
 */
export function formatDate(date: Date | string | null | undefined, timeZone?: string): string {
  if (!date) return "None";
  try {
    const d = typeof date === "string" ? new Date(date) : date;
    if (isNaN(d.getTime())) return "Invalid date";
    return d.toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      ...(timeZone ? { timeZone } : {}),
    });
  } catch {
    return "Invalid date";
  }
}

/**
 * Format a date as a readable string (e.g. "7 Oct 2026")
 */
export function formatDateLong(date: Date | string | null | undefined, timeZone?: string): string {
  if (!date) return "None";
  try {
    const d = typeof date === "string" ? new Date(date) : date;
    if (isNaN(d.getTime())) return "Invalid date";
    return d.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      ...(timeZone ? { timeZone } : {}),
    });
  } catch {
    return "Invalid date";
  }
}

/**
 * Format a time as HH:MM (e.g. "14:30")
 */
export function formatTime(date: Date | string | null | undefined, timeZone?: string): string {
  if (!date) return "";
  try {
    const d = typeof date === "string" ? new Date(date) : date;
    if (isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    });
  } catch {
    return "";
  }
}

/**
 * Format date + time together (e.g. "07/10/2026 at 14:30")
 */
export function formatDateTime(date: Date | string | null | undefined, timeZone?: string): string {
  if (!date) return "None";
  const d = formatDate(date, timeZone);
  const t = formatTime(date, timeZone);
  return t ? `${d} at ${t}` : d;
}

/**
 * Format a relative time (e.g. "2 hours ago", "in 3 days")
 * Uses Intl.RelativeTimeFormat with fixed locale for consistency.
 */
export function formatRelative(date: Date | string | null | undefined): string {
  if (!date) return "";
  try {
    const d = typeof date === "string" ? new Date(date) : date;
    if (isNaN(d.getTime())) return "";
    const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
    const diffMs = d.getTime() - Date.now();
    const diffSec = Math.round(diffMs / 1000);
    const diffMin = Math.round(diffSec / 60);
    const diffHour = Math.round(diffMin / 60);
    const diffDay = Math.round(diffHour / 24);

    if (Math.abs(diffDay) >= 1) return rtf.format(diffDay, "day");
    if (Math.abs(diffHour) >= 1) return rtf.format(diffHour, "hour");
    if (Math.abs(diffMin) >= 1) return rtf.format(diffMin, "minute");
    return rtf.format(diffSec, "second");
  } catch {
    return "";
  }
}

/**
 * Parse a YYYY-MM-DD date input (or Date/ISO string) into a local Date without UTC midnight drift.
 */
export function parseLocalDateInput(
  value: Date | string | null | undefined,
  endOfDay = false
): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    const d = new Date(value.getTime());
    if (endOfDay) d.setHours(23, 59, 59, 999);
    else d.setHours(0, 0, 0, 0);
    return d;
  }
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const y = Number(dateOnlyMatch[1]);
    const m = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    return new Date(
      y,
      m - 1,
      day,
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 999 : 0
    );
  }
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return null;
  if (endOfDay) parsed.setHours(23, 59, 59, 999);
  return parsed;
}

/**
 * Format a Date or ISO string as a local YYYY-MM-DD value suitable for <input type="date">.
 */
export function formatLocalDateInput(date: Date | string | null | undefined): string {
  if (!date) return "";
  try {
    if (typeof date === "string") {
      const trimmed = date.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    }
    const d = typeof date === "string" ? new Date(date) : date;
    if (isNaN(d.getTime())) return "";
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  } catch {
    return "";
  }
}
