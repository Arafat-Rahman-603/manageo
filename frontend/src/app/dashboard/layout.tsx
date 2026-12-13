import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { redirect } from "next/navigation";
import { Sidebar, type NavGroup } from "@/components/Sidebar";
import { MobileNav } from "@/components/MobileNav";
import { CommandMenu } from "@/components/CommandMenu";
import { ForceLogout } from "@/components/ForceLogout";
import { backendFetch, BackendHttpError } from "@/lib/backend-client";
import { sanitizePreferencesForClient } from "@/lib/sanitize-preferences";
import type { WorkspaceInfo } from "@/components/WorkspaceSwitcher";

import { SectionSecurityProvider, SectionLockConfig } from "@/context/SectionSecurityContext";
import { DashboardMainContent } from "@/components/DashboardMainContent";
import { AppLockProvider, AppLockSettings, BiometricConfig } from "@/context/AppLockContext";
import { AppLockGuard } from "@/components/security/AppLockGuard";
import { UploadProvider } from "@/context/UploadContext";
import { BackgroundUploadWidget } from "@/components/ui/BackgroundUploadWidget";
import { AiAssistantWidget } from "@/components/ai/AiAssistantWidget";
import { CommProvider } from "@/context/CommContext";
import { GlobalCallLayer } from "@/components/comm/GlobalCallLayer";
import { resolveUserAvatarUrl } from "@/lib/comm/avatars";
import { getNoIndexMetadata } from "@/lib/seo/metadata";

function maskEmailAddress(email?: string | null): string | undefined {
  if (!email || !email.includes("@")) return undefined;
  const [local, domain] = email.split("@");
  if (local.length <= 2) return `${local[0] || "*"}*@${domain}`;
  return `${local[0]}${"*".repeat(local.length - 2)}${local[local.length - 1]}@${domain}`;
}

// The authenticated app must never appear in search results.
export const metadata = getNoIndexMetadata("Dashboard");

interface BootstrapUser {
  _id?: string;
  id?: string;
  name?: string;
  email?: string;
  avatarUrl?: string;
  avatarPublicId?: string;
  accountType?: string;
  isPlatformAdmin?: boolean;
  isSupportTeam?: boolean;
  preferences?: Record<string, unknown>;
}

interface BootstrapResponse {
  success?: boolean;
  user?: BootstrapUser | null;
  activeWorkspace?: WorkspaceInfo | null;
  workspaces?: WorkspaceInfo[];
  navGroups?: NavGroup[];
  unreadSupportCount?: number;
  staffUnreadSupportCount?: number;
}

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession(authOptions);

  if (!session || !session.user) {
    redirect("/login");
  }

  let bootstrap: BootstrapResponse | null = null;
  try {
    bootstrap = await backendFetch<BootstrapResponse>("/api/v1/bootstrap");
  } catch (err) {
    if (err instanceof BackendHttpError && (err.status === 401 || err.status === 404)) {
      return <ForceLogout />;
    }
    throw err;
  }

  const user = bootstrap?.user;
  if (!user) {
    return <ForceLogout />;
  }

  const userId = String(user._id || user.id || (session.user as { id?: string }).id || "");
  const safePrefs = sanitizePreferencesForClient(user.preferences);
  const userModulesMap =
    safePrefs.modules && typeof safePrefs.modules === "object"
      ? (safePrefs.modules as Record<string, boolean>)
      : {};

  const safeSec = (safePrefs.sectionSecurity as Record<string, unknown> | undefined) || {};
  const initialLockedSections = Array.isArray(safeSec.lockedSections)
    ? (safeSec.lockedSections as string[])
    : [];
  const initialIsInitialized = Boolean(safeSec.isInitialized);
  const initialSectionConfigs =
    (safeSec.sectionConfigs as Record<string, SectionLockConfig> | undefined) || {};

  const rawLock = (safePrefs.appLockSettings as Record<string, unknown> | undefined) || {};
  const appLockSettings: AppLockSettings = {
    isEnabled: Boolean(rawLock.isEnabled),
    authMethod: (rawLock.authMethod as AppLockSettings["authMethod"]) || "password",
    timeoutMinutes: typeof rawLock.timeoutMinutes === "number" ? rawLock.timeoutMinutes : 5,
    lockOnBackground: rawLock.lockOnBackground !== undefined ? Boolean(rawLock.lockOnBackground) : true,
    requireBiometricWithoutFallback: Boolean(rawLock.requireBiometricWithoutFallback),
    strictSharedDeviceMode: Boolean(rawLock.strictSharedDeviceMode),
    hasCustomPin: Boolean(rawLock.hasCustomPin),
  };

  const rawBio = (safePrefs.biometricSettings as Record<string, unknown> | undefined) || {};
  const isBiometricEnrolled = Boolean(rawBio.isEnrolled);
  const biometricSettings: BiometricConfig = {
    isEnabled: rawBio.isEnabled !== undefined ? Boolean(rawBio.isEnabled) : isBiometricEnrolled,
    credentials: Array.isArray(rawBio.credentials)
      ? (rawBio.credentials as BiometricConfig["credentials"])
      : [],
    requireForVault: rawBio.requireForVault !== undefined ? Boolean(rawBio.requireForVault) : true,
    requireForSections: rawBio.requireForSections !== undefined ? Boolean(rawBio.requireForSections) : true,
    requireForAppLock: rawBio.requireForAppLock !== undefined ? Boolean(rawBio.requireForAppLock) : true,
    allowPasswordFallback: rawBio.allowPasswordFallback !== undefined ? Boolean(rawBio.allowPasswordFallback) : true,
    strictSharedDeviceProtection: Boolean(rawBio.strictSharedDeviceProtection),
    autoPromptAppLock: rawBio.autoPromptAppLock !== undefined ? Boolean(rawBio.autoPromptAppLock) : true,
    autoPromptVault: rawBio.autoPromptVault !== undefined ? Boolean(rawBio.autoPromptVault) : true,
  };

  const accountType = user.accountType || (session.user as { accountType?: string }).accountType || "individual";
  const isPlatformAdmin = Boolean(user.isPlatformAdmin);
  const isSupportTeam = Boolean(user.isSupportTeam);

  const groups = bootstrap?.navGroups || [];
  const workspaces = bootstrap?.workspaces || [];
  const activeWorkspace = bootstrap?.activeWorkspace ?? null;
  const unreadSupportCount = bootstrap?.unreadSupportCount ?? 0;
  const staffUnreadSupportCount = bootstrap?.staffUnreadSupportCount ?? 0;
  const rawAi = (safePrefs.aiSettings as Record<string, unknown> | undefined) || {};
  const initialAiSettings = {
    hasCustomApiKey: Boolean(rawAi.hasCustomApiKey),
    preferredModel: typeof rawAi.preferredModel === "string" ? rawAi.preferredModel : "gemini-4-hydrogen",
    permissionMode: (rawAi.permissionMode as "review" | "default_approved" | "turbo") || "default_approved",
    voiceAutoSpeak: rawAi.voiceAutoSpeak !== undefined ? Boolean(rawAi.voiceAutoSpeak) : true,
    voiceGender: (rawAi.voiceGender === "male" ? "male" : "female") as "female" | "male",
    voiceTone: (
      rawAi.voiceTone === "professional" ||
      rawAi.voiceTone === "calm" ||
      rawAi.voiceTone === "energetic"
        ? rawAi.voiceTone
        : "friendly"
    ) as "friendly" | "professional" | "calm" | "energetic",
    voiceSpeed: (
      rawAi.voiceSpeed === "slow" || rawAi.voiceSpeed === "fast"
        ? rawAi.voiceSpeed
        : "normal"
    ) as "slow" | "normal" | "fast",
    voiceLang: (rawAi.voiceLang === "bn-BD" ? "bn-BD" : "en-US") as "en-US" | "bn-BD",
  };
  const hasServerEnvKey = Boolean(
    process.env.OPENROUTER_API_KEY ||
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.GROQ_API_KEY
  );

  return (
    <AppLockProvider
      initialSettings={appLockSettings}
      initialBiometric={biometricSettings}
      initialIsEnrolled={isBiometricEnrolled}
      skipInitialFetch
    >
      <AppLockGuard>
        <SectionSecurityProvider
          initialLockedSections={initialLockedSections}
          initialIsInitialized={initialIsInitialized}
          initialSectionConfigs={initialSectionConfigs}
          initialUserEmail={maskEmailAddress(user.email)}
          initialStrictSharedDeviceProtection={biometricSettings.strictSharedDeviceProtection}
          skipInitialFetch
        >
          <UploadProvider>
            <CommProvider
              currentUser={{
                id: userId,
                name: user.name || "User",
                email: user.email || "",
                avatarUrl:
                  user.avatarUrl ||
                  resolveUserAvatarUrl({
                    id: userId,
                    name: user.name,
                    avatarUrl: user.avatarUrl,
                    avatarPublicId: user.avatarPublicId,
                  }),
              }}
            >
              {/* Use 100dvh so mobile browser chrome collapse/expand doesn't break layout */}
              {/* overflow-hidden on container + overflow-y-auto on main = one predictable scroll surface */}
              <div className="flex w-full overflow-hidden bg-stitch-background text-on-surface font-sans selection:bg-stitch-primary/20 selection:text-stitch-primary" style={{ height: "var(--manageo-vvh, 100dvh)" }}>
              <CommandMenu userModules={userModulesMap} />
              {/* Desktop sidebar */}
              <Sidebar
                navGroups={groups || []}
                workspaces={workspaces}
                activeWorkspace={activeWorkspace}
                accountType={accountType}
                isPlatformAdmin={isPlatformAdmin}
                isSupportTeam={isSupportTeam}
                unreadSupportCount={unreadSupportCount}
                staffUnreadSupportCount={staffUnreadSupportCount}
              />
              {/* Mobile nav drawer + fixed top bar & bottom bar */}
              <MobileNav
                navGroups={groups || []}
                workspaces={workspaces}
                activeWorkspace={activeWorkspace}
                accountType={accountType}
                isPlatformAdmin={isPlatformAdmin}
                isSupportTeam={isSupportTeam}
                unreadSupportCount={unreadSupportCount}
                staffUnreadSupportCount={staffUnreadSupportCount}
              />
              <DashboardMainContent>{children}</DashboardMainContent>
              {/* Persistent Background Upload Drawer / Widget */}
              <BackgroundUploadWidget />
              {/* Floating Manageo AI Assistant (Text & Voice) */}
              <AiAssistantWidget
                activeWorkspaceId={activeWorkspace?._id}
                activeWorkspaceName={activeWorkspace?.name}
                initialAiSettings={initialAiSettings}
                hasServerEnvKey={hasServerEnvKey}
              />
              {/* Global Incoming Call Dialog + Floating/Fullscreen Call Stage */}
              <GlobalCallLayer />
            </div>
            </CommProvider>
          </UploadProvider>
        </SectionSecurityProvider>
      </AppLockGuard>
    </AppLockProvider>
  );
}
