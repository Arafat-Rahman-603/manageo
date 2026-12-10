"use server";

import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { cookies } from "next/headers";
import { BackendHttpError, backendFetch, backendFetchUnauthed } from "@/lib/backend-client";
import { getActiveWorkspaceInfo } from "./workspace.actions";

export async function createInvitation(data: {
  workspaceId: string;
  role: "admin" | "member" | "viewer";
  email?: string;
  permissions?: Record<string, unknown>;
  customRoleId?: string;
  customRoleName?: string;
  maxUses?: number;
  expiresInDays?: number;
}) {
  const res = await backendFetch<{
    success: boolean;
    token: string;
    invitationId: string;
    emailSent: boolean;
  }>(`/api/workspaces/${encodeURIComponent(data.workspaceId)}/invitations`, {
    method: "POST",
    body: {
      role: data.role,
      email: data.email,
      permissions: data.permissions,
      customRoleId: data.customRoleId,
      customRoleName: data.customRoleName,
      maxUses: data.maxUses,
      expiresInDays: data.expiresInDays,
    },
  });

  return {
    success: true,
    token: res.token,
    invitationId: res.invitationId,
    emailSent: Boolean(res.emailSent),
  };
}

async function getCandidateWorkspaceIds(): Promise<string[]> {
  const info = await getActiveWorkspaceInfo();
  const ids: string[] = [];
  if (info?.activeWorkspace?._id) {
    ids.push(info.activeWorkspace._id);
  }
  for (const ws of info?.workspaces || []) {
    if (ws._id && !ids.includes(ws._id) && ["owner", "admin"].includes(ws.role)) {
      ids.push(ws._id);
    }
  }
  return ids;
}

export async function resendWorkspaceInvitation(invitationId: string) {
  const candidates = await getCandidateWorkspaceIds();
  if (candidates.length === 0) {
    throw new Error("No workspace found");
  }

  let lastErr: unknown;
  for (const wsId of candidates) {
    try {
      const res = await backendFetch<{
        success: boolean;
        token: string;
        emailSent: boolean;
      }>(`/api/workspaces/${encodeURIComponent(wsId)}/invitations`, {
        method: "POST",
        body: {
          action: "resend",
          invitationId,
        },
      });
      return { success: true, token: res.token, emailSent: Boolean(res.emailSent) };
    } catch (err) {
      if (err instanceof BackendHttpError && err.status === 404) {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error("Invitation not found");
}

export interface InvitationDetailsResult {
  valid: boolean;
  reason?: "NOT_FOUND" | "EXPIRED" | "MAX_USES_REACHED" | "REVOKED";
  invitation?: {
    role: string;
    expiresAt: string;
    intendedEmail?: string | null;
    email?: string | null;
    permissions?: Record<string, unknown> | null;
  };
  workspace?: {
    id: string;
    name: string;
    type: string;
    description?: string;
    memberCount: number;
  };
  inviter?: {
    name: string;
    email: string | null;
  };
  userState?: {
    isLoggedIn: boolean;
    user: {
      name?: string | null;
      email?: string | null;
    } | null;
    isMember: boolean;
    currentRole: string | null;
    emailMismatch?: boolean;
    intendedEmail?: string | null;
  };
}

export async function getInvitationDetails(token: string): Promise<InvitationDetailsResult> {
  if (!token || typeof token !== "string") {
    return { valid: false, reason: "NOT_FOUND" };
  }

  try {
    return await backendFetchUnauthed<InvitationDetailsResult>(
      `/api/invitations/${encodeURIComponent(token.trim())}`
    );
  } catch {
    return { valid: false, reason: "NOT_FOUND" };
  }
}

export async function acceptInvitation(
  token: string
): Promise<{ success: boolean; workspaceId?: string; error?: string; message?: string }> {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user) {
      return { success: false, error: "Unauthorized: Please log in to accept this invitation." };
    }

    const res = await backendFetch<{
      success: boolean;
      workspaceId?: string;
      message?: string;
    }>(`/api/invitations/${encodeURIComponent(token.trim())}`, {
      method: "POST",
      body: { action: "accept" },
    });

    if (res.workspaceId) {
      (await cookies()).set("activeWorkspaceId", res.workspaceId, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
      });
    }

    return {
      success: true,
      workspaceId: res.workspaceId,
      message: res.message,
    };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message || "Failed to accept invitation." };
  }
}

export async function switchAndOpenWorkspace(workspaceId: string) {
  try {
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
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message || "Not a member of this workspace" };
  }
}

export async function getActiveInvitations(workspaceId: string) {
  try {
    const res = await backendFetch<{ success: boolean; invitations?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`
    );
    return res.invitations || [];
  } catch {
    return [];
  }
}

export async function revokeInvitation(invitationId: string, _workspaceId?: string) {
  const candidates = _workspaceId ? [_workspaceId] : await getCandidateWorkspaceIds();
  if (candidates.length === 0) {
    throw new Error("No workspace found");
  }

  let lastErr: unknown;
  for (const wsId of candidates) {
    try {
      await backendFetch(
        `/api/workspaces/${encodeURIComponent(wsId)}/invitations?invitationId=${encodeURIComponent(invitationId)}`,
        {
          method: "DELETE",
        }
      );
      return { success: true };
    } catch (err) {
      if (err instanceof BackendHttpError && err.status === 404) {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error("Invitation not found");
}
