"use server";

import { cookies } from "next/headers";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { backendFetch } from "@/lib/backend-client";

export async function setActiveWorkspace(workspaceId: string) {
  await backendFetch("/api/workspaces/active", {
    method: "POST",
    body: { workspaceId },
  });

  (await cookies()).set("activeWorkspaceId", workspaceId, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
  });
  return { success: true };
}

export async function getActiveWorkspaceInfo() {
  const session = await getServerSession(authOptions);
  if (!session || !session.user) return null;

  const res = await backendFetch<{
    success: boolean;
    workspaces?: Array<{
      _id: string;
      name: string;
      type: string;
      role: string;
      subscription?: Record<string, unknown>;
      [key: string]: unknown;
    }>;
    activeWorkspace?: {
      _id: string;
      name: string;
      type: string;
      role: string;
      subscription?: Record<string, unknown>;
      [key: string]: unknown;
    } | null;
  }>("/api/workspaces/active");

  return {
    workspaces: res.workspaces || [],
    activeWorkspace: res.activeWorkspace ?? undefined,
  };
}

export async function createWorkspace(data: { name: string; description?: string }) {
  if (!data.name || data.name.trim().length === 0) {
    throw new Error("Workspace name is required");
  }

  const res = await backendFetch<{ success: boolean; workspaceId: string }>("/api/workspaces", {
    method: "POST",
    body: {
      name: data.name.trim(),
      description: data.description?.trim(),
    },
  });

  // Automatically switch to it
  (await cookies()).set("activeWorkspaceId", res.workspaceId, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
  });

  return { success: true, workspaceId: res.workspaceId };
}

export async function renameWorkspace(workspaceId: string, newName: string) {
  const trimmed = newName?.trim();
  if (!trimmed || trimmed.length < 2 || trimmed.length > 60) {
    throw new Error("Workspace name must be between 2 and 60 characters.");
  }

  const res = await backendFetch<{ success: boolean; name?: string }>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}`,
    {
      method: "PATCH",
      body: { name: trimmed },
    }
  );

  return { success: true, name: res.name || trimmed };
}

export async function archiveWorkspace(workspaceId: string) {
  const res = await backendFetch<{ success: boolean; switchedToWorkspaceId?: string | null }>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}`,
    {
      method: "PATCH",
      body: { action: "archive", isArchived: true },
    }
  );

  const fallbackId = res.switchedToWorkspaceId || null;
  if (fallbackId) {
    (await cookies()).set("activeWorkspaceId", fallbackId, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
    });
  }

  return { success: true, switchedToWorkspaceId: fallbackId };
}

export async function deleteWorkspace(workspaceId: string) {
  const res = await backendFetch<{ success: boolean; switchedToWorkspaceId?: string | null }>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}`,
    {
      method: "DELETE",
    }
  );

  const fallbackId = res.switchedToWorkspaceId || null;
  if (fallbackId) {
    (await cookies()).set("activeWorkspaceId", fallbackId, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
    });
  }

  return { success: true, switchedToWorkspaceId: fallbackId };
}

export async function requestUpgrade(_workspaceId: string, plan: string) {
  const session = await getServerSession(authOptions);
  if (!session || !session.user) throw new Error("Unauthorized");

  await backendFetch("/api/upgrade-request", {
    method: "POST",
    body: {
      name: session.user.name || "Manageo User",
      email: session.user.email || "",
      plan,
    },
  });

  return { success: true };
}
