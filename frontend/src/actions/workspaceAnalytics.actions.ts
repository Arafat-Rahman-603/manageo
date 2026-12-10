"use server";

import { IWorkspacePermissions } from "@/lib/workspacePermissions";
import { backendFetch } from "@/lib/backend-client";

export interface MemberPerformanceMetric {
  userId: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  role: string;
  customRoleName: string | null;
  assignedCount: number;
  completedCount: number;
  pendingCount: number;
  cancelledCount: number;
  completionRate: number;
  onTimeCompletedCount: number;
  lateCompletedCount: number;
  currentlyOverdueCount: number;
  onTimeRate: number | null;
  avgCompletionHours: number | null;
  productivityStatus: "Top Performer" | "On Track" | "Needs Attention" | "No Tasks";
  tasks: Array<{
    _id: string;
    title: string;
    slug: string;
    status: string;
    priority: string;
    dueDate?: string | null;
    completedAt?: string | null;
    performanceStatus: "on_time" | "late" | "overdue" | "pending" | "cancelled";
  }>;
}

export interface WorkspacePerformanceSummary {
  totalTasks: number;
  totalCompleted: number;
  totalPending: number;
  totalCancelled: number;
  overallCompletionRate: number;
  totalOnTime: number;
  totalLate: number;
  overallOnTimeRate: number;
  totalCurrentlyOverdue: number;
  activeMembersCount: number;
  topPerformerName: string | null;
  members: MemberPerformanceMetric[];
}

export async function getWorkspaceMemberPerformance(
  workspaceId: string,
  timeRange: "7d" | "30d" | "all" = "all"
): Promise<{ success: boolean; data?: WorkspacePerformanceSummary; error?: string }> {
  try {
    const res = await backendFetch<{
      success: boolean;
      data?: WorkspacePerformanceSummary;
      error?: string;
    }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/analytics?timeRange=${encodeURIComponent(timeRange)}`
    );

    return {
      success: Boolean(res.success),
      data: res.data,
      error: res.error,
    };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Error in getWorkspaceMemberPerformance:", error);
    return {
      success: false,
      error: err.message || "Failed to calculate workspace performance",
    };
  }
}

export async function getSingleMemberPerformance(
  workspaceId: string,
  targetUserId: string
): Promise<{
  success: boolean;
  data?: {
    member: MemberPerformanceMetric;
    joinedAt: string;
    status: string;
    workspaceName: string;
    permissions?: Record<string, unknown> | IWorkspacePermissions;
    permissionSource?: string;
  };
  error?: string;
}> {
  try {
    const res = await backendFetch<{
      success: boolean;
      data?: {
        member: MemberPerformanceMetric;
        joinedAt: string;
        status: string;
        workspaceName: string;
        permissions?: Record<string, unknown> | IWorkspacePermissions;
        permissionSource?: string;
      };
      error?: string;
    }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/analytics?userId=${encodeURIComponent(targetUserId)}`
    );

    return {
      success: Boolean(res.success),
      data: res.data,
      error: res.error,
    };
  } catch (err: unknown) {
    const error = err as Error;
    console.error("Error in getSingleMemberPerformance:", err);
    return {
      success: false,
      error: error.message || "Failed to load member details",
    };
  }
}
