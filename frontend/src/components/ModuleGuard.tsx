import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { backendFetch, BackendHttpError } from "@/lib/backend-client";
import { ModuleDisabled } from "./ModuleDisabled";
import { SYSTEM_MODULES } from "@/config/modules";
import { redirect } from "next/navigation";

export async function ModuleGuard({ moduleId, children }: { moduleId: string, children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  
  if (!session || !session.user) {
    redirect("/login");
  }

  const moduleDef = SYSTEM_MODULES[moduleId];
  if (!moduleDef) {
    return <>{children}</>;
  }

  let isEnabled = moduleDef.defaultEnabled;
  try {
    const res = await backendFetch<{ enabled?: boolean }>(
      `/api/user/module-check?moduleId=${encodeURIComponent(moduleId)}`
    );
    if (typeof res.enabled === "boolean") {
      isEnabled = res.enabled;
    }
  } catch (err) {
    if (err instanceof BackendHttpError && err.status === 401) {
      redirect("/login");
    }
  }

  if (!isEnabled) {
    return <ModuleDisabled moduleName={moduleDef.label} />;
  }

  return <>{children}</>;
}
