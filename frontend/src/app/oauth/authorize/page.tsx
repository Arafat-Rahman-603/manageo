import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { backendFetch, BackendHttpError } from "@/lib/backend-client";
import { Logo } from "@/components/Logo";
import {
  OAuthConsentCard,
  type OAuthConsentScopes,
  type OAuthConsentWorkspace,
} from "@/components/ai/OAuthConsentCard";

export const dynamic = "force-dynamic";

interface AuthorizeSearchParams {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  scope?: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  resource?: string;
}

interface AuthorizeInfoPayload {
  clientId: string;
  clientName: string;
  redirectHost: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  state?: string;
  resource?: string;
  userEmail?: string;
  userName?: string;
  workspaces: OAuthConsentWorkspace[];
  initialScopes: OAuthConsentScopes;
}

function isValidOAuthRedirectUri(uri: string): boolean {
  if (!uri || uri.length > 2048) return false;
  try {
    const parsed = new URL(uri);
    if (parsed.hash) return false;
    if (parsed.protocol === "https:") {
      return Boolean(parsed.hostname);
    }
    if (parsed.protocol === "http:") {
      return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(parsed.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

function buildQueryString(params: AuthorizeSearchParams): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string" && value.length > 0) {
      qs.set(key, value);
    }
  }
  return qs.toString();
}

function buildReturnPath(params: AuthorizeSearchParams): string {
  const serialized = buildQueryString(params);
  return serialized ? `/oauth/authorize?${serialized}` : "/oauth/authorize";
}

function OAuthErrorView({
  title,
  message,
}: {
  title: string;
  message: string;
}) {
  return (
    <main className="min-h-screen bg-stitch-background text-on-surface flex flex-col items-center justify-center p-4">
      <div className="mb-6">
        <Logo variant="header" />
      </div>
      <div className="w-full max-w-md rounded-2xl border border-outline-variant bg-surface-container p-6 shadow-xl text-center">
        <h1 className="text-lg font-semibold text-on-surface">{title}</h1>
        <p className="mt-2 text-sm text-on-surface-variant">{message}</p>
      </div>
    </main>
  );
}

export default async function OAuthAuthorizePage({
  searchParams,
}: {
  searchParams: Promise<AuthorizeSearchParams>;
}) {
  const params = await searchParams;
  const {
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: responseType,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallengeMethod,
    resource,
  } = params;

  if (!clientId || !redirectUri) {
    return (
      <OAuthErrorView
        title="Invalid Authorization Request"
        message="Required OAuth parameters (client_id and redirect_uri) are missing."
      />
    );
  }

  if (responseType !== "code") {
    return (
      <OAuthErrorView
        title="Unsupported Response Type"
        message="Only OAuth 2.1 authorization_code flow (response_type=code) is supported."
      />
    );
  }

  if (!codeChallenge || codeChallengeMethod !== "S256") {
    return (
      <OAuthErrorView
        title="PKCE S256 Required"
        message="OAuth 2.1 requires PKCE with code_challenge_method=S256."
      />
    );
  }

  if (!isValidOAuthRedirectUri(redirectUri)) {
    return (
      <OAuthErrorView
        title="Invalid Redirect URI"
        message="The provided redirect_uri does not meet OAuth 2.1 security requirements."
      />
    );
  }

  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    const returnTo = buildReturnPath(params);
    redirect(`/login?callbackUrl=${encodeURIComponent(returnTo)}`);
  }

  let info: AuthorizeInfoPayload;
  try {
    const qs = buildQueryString(params);
    info = await backendFetch<AuthorizeInfoPayload>(
      `/api/oauth/authorize/info?${qs}`
    );
  } catch (err) {
    if (err instanceof BackendHttpError && err.status === 401) {
      const returnTo = buildReturnPath(params);
      redirect(`/login?callbackUrl=${encodeURIComponent(returnTo)}`);
    }
    const msg =
      err instanceof BackendHttpError
        ? err.message
        : "This client_id or redirect_uri is not registered with Manageo.";
    return (
      <OAuthErrorView
        title="Unrecognized OAuth Client"
        message={msg}
      />
    );
  }

  const redirectHost = info.redirectHost || new URL(redirectUri).host;

  return (
    <main className="min-h-screen bg-stitch-background text-on-surface flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="mb-6">
        <Logo variant="header" />
      </div>
      <OAuthConsentCard
        clientId={info.clientId || clientId}
        clientName={info.clientName || "MCP Client"}
        redirectHost={redirectHost}
        redirectUri={info.redirectUri || redirectUri}
        codeChallenge={info.codeChallenge || codeChallenge}
        codeChallengeMethod="S256"
        state={info.state ?? state}
        resource={info.resource ?? resource}
        userEmail={info.userEmail || session.user.email || undefined}
        userName={info.userName || session.user.name || undefined}
        workspaces={info.workspaces || []}
        initialScopes={info.initialScopes}
      />
    </main>
  );
}
