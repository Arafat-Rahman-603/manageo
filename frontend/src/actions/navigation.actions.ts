"use server";

import { BackendHttpError, backendFetch } from "@/lib/backend-client";

export async function getResolvedNavigation(_userModulesMap: Record<string, boolean>) {
  try {
    const res = await backendFetch<{ success: boolean; groups?: unknown[] }>("/api/navigation");
    return { success: true, groups: res.groups || [] };
  } catch (error) {
    if (error instanceof BackendHttpError && error.status === 401) {
      return { success: false, error: "Unauthorized", groups: [] };
    }
    console.error("Failed to resolve navigation:", error);
    return { success: false, error: "Failed to resolve navigation", groups: [] };
  }
}
