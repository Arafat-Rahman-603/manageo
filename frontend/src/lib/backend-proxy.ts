import { cookies } from "next/headers";
import { getServerSession } from "next-auth";
import type { NextRequest } from "next/server";
import { authOptions } from "@/lib/auth";
import {
  type BackendJwtUser,
  getRustBackendUrl,
  signBackendJwt,
} from "@/lib/backend-client";

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-encoding",
  "content-length",
]);

export async function proxyToRustBackend(
  req: NextRequest,
  overridePath?: string
): Promise<Response> {
  try {
    const url = new URL(req.url);
    const targetPath = overridePath || `${url.pathname}${url.search}`;
    const upstreamUrl = `${getRustBackendUrl()}${targetPath}`;

    const forwardHeaders = new Headers();
    req.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (!HOP_BY_HOP_REQUEST_HEADERS.has(lower)) {
        forwardHeaders.set(key, value);
      }
    });

    // Attach NextAuth-derived Bearer JWT if caller didn't supply explicit Authorization
    if (!forwardHeaders.has("authorization")) {
      const session = await getServerSession(authOptions).catch(() => null);
      const sUser = session?.user as BackendJwtUser | undefined;
      if (sUser?.id) {
        forwardHeaders.set("authorization", `Bearer ${signBackendJwt(sUser)}`);
      }
    }

    if (!forwardHeaders.has("x-active-workspace-id")) {
      const cookieStore = await cookies().catch(() => null);
      const wsCookie = cookieStore?.get("activeWorkspaceId")?.value;
      if (wsCookie && wsCookie.trim()) {
        forwardHeaders.set("x-active-workspace-id", wsCookie.trim());
      }
    }

    const is_sse_request =
      targetPath.includes("/notifications/sse") ||
      (forwardHeaders.get("accept") || "").includes("text/event-stream");
    if (is_sse_request) {
      forwardHeaders.set("accept-encoding", "identity");
    }

    const method = req.method.toUpperCase();
    const hasBody = !["GET", "HEAD", "OPTIONS"].includes(method);
    const bodyBytes = hasBody ? await req.arrayBuffer() : undefined;

    const upstream = await fetch(upstreamUrl, {
      method,
      headers: forwardHeaders,
      body: bodyBytes && bodyBytes.byteLength > 0 ? bodyBytes : undefined,
      redirect: "manual",
      cache: "no-store",
      signal: is_sse_request ? req.signal : undefined,
    });

    const respHeaders = new Headers();
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (!HOP_BY_HOP_RESPONSE_HEADERS.has(lower) && lower !== "set-cookie") {
        respHeaders.set(key, value);
      }
    });

    // Preserve multi Set-Cookie headers cleanly
    const getSetCookie = (upstream.headers as unknown as { getSetCookie?: () => string[] })
      .getSetCookie;
    if (typeof getSetCookie === "function") {
      for (const sc of getSetCookie.call(upstream.headers)) {
        respHeaders.append("set-cookie", sc);
      }
    } else {
      const single = upstream.headers.get("set-cookie");
      if (single) respHeaders.append("set-cookie", single);
    }

    const contentType = upstream.headers.get("content-type") || "";
    if (contentType.includes("text/event-stream")) {
      respHeaders.set("Cache-Control", "no-cache, no-transform");
      respHeaders.set("Connection", "keep-alive");
      respHeaders.set("X-Accel-Buffering", "no");
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: respHeaders,
      });
    }

    // Pass 3xx redirects straight to client without consuming body
    if (upstream.status >= 300 && upstream.status < 400) {
      return new Response(null, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: respHeaders,
      });
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: respHeaders,
    });
  } catch (error) {
    console.error("BFF proxy error:", error);
    return Response.json(
      { success: false, error: "Backend service unavailable" },
      { status: 502 }
    );
  }
}
