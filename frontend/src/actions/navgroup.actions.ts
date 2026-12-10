"use server";

import { revalidatePath } from "next/cache";
import { backendFetch } from "@/lib/backend-client";

// Create a new empty group
export async function createNavGroup(name: string) {
  try {
    const res = await backendFetch<{ success: boolean; group?: unknown }>("/api/nav-groups", {
      method: "POST",
      body: { name },
    });

    revalidatePath("/dashboard");
    return { success: true, group: res.group };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}

interface NavGroupInputItem {
  id: string;
  type?: string;
  label: string;
  href: string;
  isHidden?: boolean;
}
interface NavGroupInput {
  name: string;
  isCollapsed?: boolean;
  items: NavGroupInputItem[];
}

export async function updateNavGroupsBatch(groups: NavGroupInput[]) {
  try {
    await backendFetch("/api/nav-groups", {
      method: "POST",
      body: { groups },
    });

    revalidatePath("/dashboard");
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}

export async function deleteNavGroup(groupId: string) {
  try {
    await backendFetch(`/api/nav-groups/${encodeURIComponent(groupId)}`, {
      method: "DELETE",
    });

    revalidatePath("/dashboard");
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}

export async function resetNavGroups() {
  try {
    await backendFetch("/api/nav-groups", {
      method: "POST",
      body: { action: "reset" },
    });

    revalidatePath("/dashboard");
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}
