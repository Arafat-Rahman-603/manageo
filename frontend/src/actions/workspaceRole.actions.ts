"use server";

import { IWorkspacePermissions } from "@/lib/workspacePermissions";
import { backendFetch } from "@/lib/backend-client";

export async function getWorkspaceRoles(workspaceId: string) {
  const res = await backendFetch<{ success: boolean; roles?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
    `/api/workspaces/${encodeURIComponent(workspaceId)}/roles`
  );
  return res.roles || [];
}

export async function createWorkspaceRole(data: {
  workspaceId: string;
  name: string;
  description?: string;
  color?: string;
  baseRole: "admin" | "member" | "viewer";
  permissions: IWorkspacePermissions;
}) {
  const res = await backendFetch<{ success: boolean; role?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
    `/api/workspaces/${encodeURIComponent(data.workspaceId)}/roles`,
    {
      method: "POST",
      body: {
        name: data.name,
        description: data.description,
        color: data.color,
        baseRole: data.baseRole,
        permissions: data.permissions,
      },
    }
  );

  return { success: true, role: res.role };
}

export async function updateWorkspaceRole(data: {
  workspaceId: string;
  roleId: string;
  name: string;
  description?: string;
  color?: string;
  permissions: IWorkspacePermissions;
}) {
  const res = await backendFetch<{ success: boolean; role?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
    `/api/workspaces/${encodeURIComponent(data.workspaceId)}/roles/${encodeURIComponent(data.roleId)}`,
    {
      method: "PATCH",
      body: {
        name: data.name,
        description: data.description,
        color: data.color,
        permissions: data.permissions,
      },
    }
  );

  return { success: true, role: res.role };
}

export async function deleteWorkspaceRole(workspaceId: string, roleId: string) {
  await backendFetch(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/roles/${encodeURIComponent(roleId)}`,
    {
      method: "DELETE",
    }
  );

  return { success: true };
}
