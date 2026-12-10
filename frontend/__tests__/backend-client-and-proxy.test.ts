import crypto from "crypto";
import { NextRequest } from "next/server";

const mockGetServerSession = jest.fn();
jest.mock("next-auth", () => ({
  getServerSession: () => mockGetServerSession(),
}));

const mockCookies = jest.fn();
jest.mock("next/headers", () => ({
  cookies: () => mockCookies(),
}));

import {
  BackendHttpError,
  backendFetch,
  backendFetchUnauthed,
  backendFetchWithInternalSecret,
  getRustBackendUrl,
  getSessionAndWorkspaceHeaders,
  signBackendJwt,
} from "@/lib/backend-client";
import { proxyToRustBackend } from "@/lib/backend-proxy";
import * as catchAllRoute from "@/app/api/[...path]/route";

function verifyHs256Jwt(token: string, secret: string): Record<string, unknown> {
  const parts = token.split(".");
  expect(parts).toHaveLength(3);
  const [headerB64, payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  expect(sigB64).toBe(expectedSig);
  const payloadJson = Buffer.from(
    payloadB64.replace(/-/g, "+").replace(/_/g, "/"),
    "base64"
  ).toString("utf8");
  return JSON.parse(payloadJson) as Record<string, unknown>;
}

describe("Backend Client (signBackendJwt, backendFetch) & BFF Proxy", () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      NEXTAUTH_SECRET: "test-signing-secret-2026",
      RUST_BACKEND_URL: "http://127.0.0.1:4123/",
    };
    mockCookies.mockResolvedValue({
      get: (name: string) => {
        if (name === "activeWorkspaceId") return { value: "ws-active-99" };
        if (name === "NEXT_LOCALE") return { value: "bn" };
        return undefined;
      },
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
  });

  it("normalizes getRustBackendUrl trailing slashes", () => {
    expect(getRustBackendUrl()).toBe("http://127.0.0.1:4123");
    delete process.env.RUST_BACKEND_URL;
    process.env.NEXT_PUBLIC_BACKEND_URL = "https://api.manageo.test///";
    expect(getRustBackendUrl()).toBe("https://api.manageo.test");
  });

  it("mints valid HS256 JWTs in signBackendJwt and throws if NEXTAUTH_SECRET is missing", () => {
    const token = signBackendJwt(
      {
        id: "user-123",
        name: "Jony",
        email: "jony@example.com",
        isPlatformAdmin: true,
        isSupportTeam: false,
        language: "bn",
        accountType: "team_owner",
        timezone: "Asia/Dhaka",
      },
      120
    );

    const claims = verifyHs256Jwt(token, "test-signing-secret-2026");
    expect(claims.sub).toBe("user-123");
    expect(claims.id).toBe("user-123");
    expect(claims.email).toBe("jony@example.com");
    expect(claims.isPlatformAdmin).toBe(true);
    expect(claims.isSupportTeam).toBe(false);
    expect(claims.language).toBe("bn");
    expect(claims.accountType).toBe("team_owner");
    expect(claims.timezone).toBe("Asia/Dhaka");
    expect(Number(claims.exp) - Number(claims.iat)).toBe(120);

    process.env.NEXTAUTH_SECRET = "   ";
    expect(() => signBackendJwt({ id: "user-123" })).toThrow(
      "NEXTAUTH_SECRET is not configured"
    );
  });

  it("builds Authorization, X-Active-Workspace-Id, and X-Locale headers in getSessionAndWorkspaceHeaders", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "u-55", email: "u55@example.com", name: "User 55" },
    });

    const ctx = await getSessionAndWorkspaceHeaders();
    expect(ctx.user?.id).toBe("u-55");
    expect(ctx.headers["X-Active-Workspace-Id"]).toBe("ws-active-99");
    expect(ctx.headers["X-Locale"]).toBe("bn");
    const token = ctx.headers["Authorization"].replace(/^Bearer /, "");
    const claims = verifyHs256Jwt(token, "test-signing-secret-2026");
    expect(claims.sub).toBe("u-55");
  });

  it("enforces authentication in backendFetch, supports internal secret & unauthed calls, and throws BackendHttpError", async () => {
    mockGetServerSession.mockResolvedValue(null);
    await expect(backendFetch("/api/v1/bootstrap")).rejects.toMatchObject({
      status: 401,
    });

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ synced: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Forbidden module" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const pub = await backendFetchUnauthed<{ ok: boolean }>("/api/plans");
    expect(pub.ok).toBe(true);

    const internal = await backendFetchWithInternalSecret<{ synced: boolean }>(
      "/api/auth/google-sync",
      { method: "POST", body: { email: "a@b.com" } }
    );
    expect(internal.synced).toBe(true);
    const [, internalInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect((internalInit.headers as Record<string, string>)["X-Internal-Secret"]).toBe(
      "test-signing-secret-2026"
    );

    mockGetServerSession.mockResolvedValue({ user: { id: "u-55" } });
    await expect(backendFetch("/api/admin/overview")).rejects.toBeInstanceOf(
      BackendHttpError
    );
  });

  it("proxies requests via proxyToRustBackend with cookies, headers, SSE streams, and 502 fallback", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "u-77", email: "u77@example.com" },
    });

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        new Response("data: {\"type\":\"ping\"}\n\n", {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        })
      )
      .mockRejectedValueOnce(new Error("ECONNREFUSED"));
    global.fetch = fetchMock as unknown as typeof fetch;

    const sseReq = new NextRequest(
      "http://localhost:3000/api/notifications/sse?foo=bar",
      { method: "GET" }
    );
    const sseRes = await catchAllRoute.GET(sseReq);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(sseRes.headers.get("x-accel-buffering")).toBe("no");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:4123/api/notifications/sse?foo=bar");
    const fwdHeaders = init.headers as Headers;
    expect(fwdHeaders.get("authorization")).toMatch(/^Bearer /);
    expect(fwdHeaders.get("x-active-workspace-id")).toBe("ws-active-99");
    expect(fwdHeaders.get("accept-encoding")).toBe("identity");
    expect(init.signal).toBeDefined();

    const errReq = new NextRequest("http://localhost:3000/api/tasks", {
      method: "POST",
      body: JSON.stringify({ title: "Test" }),
    });
    const errRes = await proxyToRustBackend(errReq);
    expect(errRes.status).toBe(502);
    expect(await errRes.json()).toEqual({
      success: false,
      error: "Backend service unavailable",
    });
  });
});
