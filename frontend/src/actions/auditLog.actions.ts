"use server";

import { backendFetch } from "@/lib/backend-client";

export async function getWorkspaceAuditLogs(workspaceId: string, limit = 50) {
  try {
    const res = await backendFetch<{ success: boolean; logs?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/workspaces/${encodeURIComponent(workspaceId)}/audit-logs?limit=${encodeURIComponent(String(limit))}`
    );

    return { success: true, logs: res.logs || [] };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message || "Failed to fetch audit logs", logs: [] };
  }
}
