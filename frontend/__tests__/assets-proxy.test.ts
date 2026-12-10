import { NextRequest } from "next/server";
import { proxyToRustBackend } from "@/lib/backend-proxy";
import { buildAssetProxyUrl } from "@/lib/media-utils";

const mockGetServerSession = jest.fn();
jest.mock("next-auth", () => ({
  getServerSession: () => mockGetServerSession(),
}));

const mockCookies = jest.fn();
jest.mock("next/headers", () => ({
  cookies: () => mockCookies(),
}));

describe("Asset Proxy BFF Routing & Authenticated URL Builder", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCookies.mockResolvedValue({
      get: () => undefined,
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("builds authenticated asset proxy URLs with normalized resourceType", () => {
    expect(buildAssetProxyUrl("manageo/docs/report")).toBe(
      "/api/assets/manageo/docs/report?resourceType=image"
    );
    expect(
      buildAssetProxyUrl("manageo/audio/note.webm", null, { resourceType: "video" })
    ).toBe("/api/assets/manageo/audio/note.webm?resourceType=video");
  });

  it("forwards /api/assets requests to Rust backend with Bearer JWT and preserves 307 redirects", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "65f1a2b3c4d5e6f7a8b9c0d1", email: "alice@example.com" },
    });

    const fetchMock = jest.fn().mockResolvedValue(
      new Response(null, {
        status: 307,
        headers: {
          Location: "https://res.cloudinary.com/demo/image/authenticated/s--abc--/v1/doc.png",
        },
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const req = new NextRequest(
      "http://localhost:3000/api/assets/manageo/docs/doc?resourceType=image"
    );
    const res = await proxyToRustBackend(req);

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://res.cloudinary.com/demo/image/authenticated/s--abc--/v1/doc.png"
    );

    const [upstreamUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(upstreamUrl).toBe(
      "http://127.0.0.1:4000/api/assets/manageo/docs/doc?resourceType=image"
    );
    const headers = init.headers as Headers;
    expect(headers.get("authorization")).toMatch(/^Bearer /);
  });

  it("forwards unauthenticated /api/assets requests without fabricating a token and surfaces upstream 401", async () => {
    mockGetServerSession.mockResolvedValue(null);

    const fetchMock = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const req = new NextRequest("http://localhost:3000/api/assets/someId");
    const res = await proxyToRustBackend(req);

    expect(res.status).toBe(401);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(headers.get("authorization")).toBeNull();
  });
});
