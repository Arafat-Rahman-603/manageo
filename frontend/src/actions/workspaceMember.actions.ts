"use server";

import { Role, IWorkspacePermissions } from "@/lib/workspacePermissions";
import { backendFetch } from "@/lib/backend-client";

export async function getWorkspaceMembers(workspaceId: string) {
  const res = await backendFetch<{ success: boolean; members?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
    `/api/workspaces/${encodeURIComponent(workspaceId)}/members`
  );
  return res.members || [];
}

export async function updateMemberRole(
  workspaceId: string,
  targetUserId: string,
  newRole: Role,
  customPermissions?: IWorkspacePermissions,
  customRoleId?: string | null
) {
  await backendFetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`, {
    method: "PATCH",
    body: {
      targetUserId,
      role: newRole,
      customPermissions,
      customRoleId: customRoleId ?? undefined,
    },
  });

  return { success: true };
}

export async function removeWorkspaceMember(workspaceId: string, targetUserId: string) {
  await backendFetch(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/members?targetUserId=${encodeURIComponent(targetUserId)}`,
    {
      method: "DELETE",
    }
  );

  return { success: true };
}

export async function toggleMemberStatus(
  workspaceId: string,
  targetUserId: string,
  newStatus: "active" | "suspended"
) {
  const res = await backendFetch<{ success: boolean; status?: string }>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/members`,
    {
      method: "PATCH",
      body: {
        targetUserId,
        status: newStatus,
      },
    }
  );

  return { success: true, status: (res.status as "active" | "suspended") || newStatus };
}

export async function transferWorkspaceOwnership(
  workspaceId: string,
  newOwnerUserId: string
) {
  await backendFetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`, {
    method: "POST",
    body: {
      action: "transfer_ownership",
      newOwnerUserId,
    },
  });

  return { success: true };
}
