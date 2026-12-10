import crypto from "crypto";
import { cookies } from "next/headers";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

export function getRustBackendUrl(): string {
  const raw =
    process.env.RUST_BACKEND_URL ||
    process.env.NEXT_PUBLIC_BACKEND_URL ||
    "http://127.0.0.1:4000";
  return raw.trim().replace(/\/+$/, "");
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export interface BackendJwtUser {
  id: string;
  name?: string | null;
  email?: string | null;
  isPlatformAdmin?: boolean;
  isSupportTeam?: boolean;
  language?: string;
  accountType?: string;
  timezone?: string;
}

/**
 * Mints a short-lived HS256 JWT verifiable by Rust `auth::verify_jwt` using `NEXTAUTH_SECRET`.
 */
export function signBackendJwt(user: BackendJwtUser, ttlSeconds: number = 300): string {
  const secret = (process.env.NEXTAUTH_SECRET || "").trim();
  if (!secret) {
    throw new Error("NEXTAUTH_SECRET is not configured");
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: user.id,
      id: user.id,
      name: user.name || "Manageo User",
      email: user.email || "",
      isPlatformAdmin: Boolean(user.isPlatformAdmin),
      isSupportTeam: Boolean(user.isSupportTeam),
      language: user.language || "en",
      accountType: user.accountType || "individual",
      timezone: user.timezone || "UTC",
      iat: now,
      exp: now + ttlSeconds,
    })
  );

  const signingInput = `${header}.${payload}`;
  const sig = crypto
    .createHmac("sha256", secret)
    .update(signingInput)
    .digest();
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export interface BackendFetchOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  cache?: RequestCache;
  allowUnauthenticated?: boolean;
  internalSecret?: boolean;
}

export class BackendHttpError extends Error {
  status: number;
  payload: unknown;
  constructor(status: number, message: string, payload?: unknown) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

export async function getSessionAndWorkspaceHeaders(): Promise<{
  user: BackendJwtUser | null;
  headers: Record<string, string>;
}> {
  const headers: Record<string, string> = {};
  const session = await getServerSession(authOptions);
  const sUser = session?.user as BackendJwtUser | undefined;

  if (sUser?.id) {
    headers["Authorization"] = `Bearer ${signBackendJwt(sUser)}`;
  }

  try {
    const cookieStore = await cookies();
    const activeWs = cookieStore.get("activeWorkspaceId")?.value;
    if (activeWs && activeWs.trim()) {
      headers["X-Active-Workspace-Id"] = activeWs.trim();
    }
    const locale = cookieStore.get("NEXT_LOCALE")?.value;
    if (locale && locale.trim()) {
      headers["X-Locale"] = locale.trim();
    }
  } catch {
    // Static generation or request context without cookies
  }

  return { user: sUser?.id ? sUser : null, headers };
}

export async function backendFetch<T = Record<string, unknown>>(
  path: string,
  options: BackendFetchOptions = {}
): Promise<T> {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${getRustBackendUrl()}${cleanPath}`;

  const reqHeaders: Record<string, string> = {};
  if (!options.allowUnauthenticated && !options.internalSecret) {
    const ctx = await getSessionAndWorkspaceHeaders();
    if (!ctx.user) {
      throw new BackendHttpError(401, "Unauthorized");
    }
    Object.assign(reqHeaders, ctx.headers);
  } else if (!options.internalSecret) {
    const ctx = await getSessionAndWorkspaceHeaders().catch(() => ({
      user: null,
      headers: {} as Record<string, string>,
    }));
    Object.assign(reqHeaders, ctx.headers);
  }

  if (options.internalSecret) {
    const secret = (process.env.NEXTAUTH_SECRET || "").trim();
    if (!secret) throw new Error("NEXTAUTH_SECRET is not configured");
    reqHeaders["X-Internal-Secret"] = secret;
  }

  if (options.headers) {
    Object.assign(reqHeaders, options.headers);
  }

  let bodyInit: BodyInit | undefined;
  if (options.body !== undefined) {
    if (typeof FormData !== "undefined" && options.body instanceof FormData) {
      bodyInit = options.body;
    } else if (typeof options.body === "string" || options.body instanceof Uint8Array) {
      bodyInit = options.body as BodyInit;
    } else {
      reqHeaders["Content-Type"] = reqHeaders["Content-Type"] || "application/json";
      bodyInit = JSON.stringify(options.body);
    }
  }

  const res = await fetch(url, {
    method: options.method || "GET",
    headers: reqHeaders,
    body: bodyInit,
    cache: options.cache ?? "no-store",
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const errObj =
      parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    const msg =
      (errObj?.error as string) ||
      (errObj?.message as string) ||
      `Backend error (${res.status})`;
    throw new BackendHttpError(res.status, msg, parsed);
  }

  return (parsed ?? {}) as T;
}

export async function backendFetchUnauthed<T = Record<string, unknown>>(
  path: string,
  options: Omit<BackendFetchOptions, "allowUnauthenticated"> = {}
): Promise<T> {
  return backendFetch<T>(path, { ...options, allowUnauthenticated: true });
}

export async function backendFetchWithInternalSecret<T = Record<string, unknown>>(
  path: string,
  options: Omit<BackendFetchOptions, "internalSecret"> = {}
): Promise<T> {
  return backendFetch<T>(path, {
    ...options,
    allowUnauthenticated: true,
    internalSecret: true,
  });
}
