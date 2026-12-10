import { NextRequest } from "next/server";
import {
  MCP_ACCESS_PRESETS,
  MCP_MODULE_KEYS,
  MCP_MODULE_METADATA,
  normalizeMcpScopes,
} from "@/lib/mcp-scopes";
import { proxyToRustBackend } from "@/lib/backend-proxy";

const mockGetServerSession = jest.fn();
jest.mock("next-auth", () => ({
  getServerSession: () => mockGetServerSession(),
}));

const mockCookies = jest.fn();
jest.mock("next/headers", () => ({
  cookies: () => mockCookies(),
}));

describe("MCP Scopes & OAuth 2.1 BFF Proxy Routing", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCookies.mockResolvedValue({ get: () => undefined });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("normalizes MCP scopes and module permissions safely", () => {
    const normalized = normalizeMcpScopes({ read: true, write: false }, false);
    expect(normalized.read).toBe(true);
    expect(normalized.write).toBe(false);
    expect(normalized.delete).toBe(false);
    expect(normalized.finance).toBe(false);
    for (const key of MCP_MODULE_KEYS) {
      expect(typeof normalized.modules[key]).toBe("boolean");
    }
    expect(MCP_MODULE_METADATA.length).toBe(MCP_MODULE_KEYS.length);
    expect(MCP_ACCESS_PRESETS.length).toBeGreaterThanOrEqual(3);
  });

  it("proxies OAuth token exchange to Rust backend without requiring NextAuth session", async () => {
    mockGetServerSession.mockResolvedValue(null);

    const fetchMock = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "mgo_at_test",
          token_type: "Bearer",
          expires_in: 3600,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const req = new NextRequest("http://localhost:3000/api/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=authorization_code&code=abc&redirect_uri=https://client.test/cb&code_verifier=v",
    });

    const res = await proxyToRustBackend(req);
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.access_token).toBe("mgo_at_test");

    const [upstreamUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(upstreamUrl).toBe("http://127.0.0.1:4000/api/oauth/token");
    expect(init.method).toBe("POST");
  });

  it("proxies authenticated OAuth consent decisions with NextAuth Bearer JWT", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "65f1a2b3c4d5e6f7a8b9c0d1", email: "owner@example.com" },
    });

    const fetchMock = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ redirectTo: "https://client.test/cb?code=mgo_code_123" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const req = new NextRequest("http://localhost:3000/api/oauth/authorize/decision", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decision: "approve",
        clientId: "mgo_client_1",
        redirectUri: "https://client.test/cb",
        codeChallenge: "challenge",
        codeChallengeMethod: "S256",
        workspaceId: "ws-1",
      }),
    });

    const res = await proxyToRustBackend(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.redirectTo).toContain("code=mgo_code_123");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(headers.get("authorization")).toMatch(/^Bearer /);
  });
});
