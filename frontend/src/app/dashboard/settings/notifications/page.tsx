import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { backendFetch } from "@/lib/backend-client";
import { getCustomSections } from "@/actions/customSection.actions";
import type { NavGroup } from "@/components/Sidebar";
import type { WorkspaceInfo } from "@/components/WorkspaceSwitcher";
import SettingsClient, { type SettingsUser } from "../SettingsClient";

export const dynamic = "force-dynamic";

interface BootstrapSettingsData {
  user?: SettingsUser | null;
  navGroups?: NavGroup[];
  activeWorkspace?: WorkspaceInfo | null;
}

export default async function NotificationsSettingsPage() {
  const session = await getServerSession(authOptions);
  if (!session || !session.user) {
    return <div className="p-4 text-on-surface">Please log in to view settings.</div>;
  }

  const [bootstrap, { sections }] = await Promise.all([
    backendFetch<BootstrapSettingsData>("/api/v1/bootstrap").catch(() => null),
    getCustomSections(),
  ]);

  const user = bootstrap?.user;
  if (!user) {
    return <div className="p-4 text-on-surface">User not found.</div>;
  }

  const rawModules = (user.preferences as Record<string, unknown> | undefined)?.modules;
  const userModulesMap =
    rawModules && typeof rawModules === "object"
      ? (rawModules as Record<string, boolean>)
      : {};

  return (
    <div className="w-full min-h-full px-4 pt-4">
      <SettingsClient 
        user={user}
        initialModules={userModulesMap}
        customSections={sections || []}
        navGroups={bootstrap?.navGroups || []}
        activeWorkspace={bootstrap?.activeWorkspace ?? null}
        initialTab="notifications"
      />
    </div>
  );
}
