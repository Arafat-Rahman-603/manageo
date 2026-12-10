"use server";

import { revalidatePath } from "next/cache";
import { backendFetch } from "@/lib/backend-client";

export async function getDashboardBlocks(sectionId: string) {
  try {
    const res = await backendFetch<{ success: boolean; blocks?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/custom-sections/${encodeURIComponent(sectionId)}/blocks`
    );

    return { blocks: res.blocks || [] };
  } catch {
    return { blocks: [] };
  }
}

export async function createDashboardBlock(sectionId: string, data: Record<string, unknown>) {
  try {
    const res = await backendFetch<{ success: boolean; block?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/custom-sections/${encodeURIComponent(sectionId)}/blocks`,
      {
        method: "POST",
        body: data,
      }
    );

    revalidatePath("/dashboard", "layout");
    return { success: true, block: res.block };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}

async function resolveSectionIdForBlock(blockId: string): Promise<string | null> {
  const secRes = await backendFetch<{
    success: boolean;
    sections?: Array<{ _id?: string }>;
  }>("/api/custom-sections?includeArchived=true");
  const sections = secRes.sections || [];

  const results = await Promise.all(
    sections.map(async (s) => {
      if (!s._id) return null;
      try {
        const res = await backendFetch<{
          success: boolean;
          blocks?: Array<{ _id?: string }>;
        }>(`/api/custom-sections/${encodeURIComponent(s._id)}/blocks?includeInactive=true`);
        if (res.blocks?.some((b) => b._id === blockId)) {
          return s._id;
        }
      } catch {
        // Ignore non-matching sections
      }
      return null;
    })
  );

  return results.find((id): id is string => Boolean(id)) || null;
}

export async function updateDashboardBlock(blockId: string, data: Record<string, unknown>) {
  try {
    const sectionId = await resolveSectionIdForBlock(blockId);
    if (!sectionId) {
      throw new Error("Block not found");
    }

    const res = await backendFetch<{ success: boolean; block?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/custom-sections/${encodeURIComponent(sectionId)}/blocks/${encodeURIComponent(blockId)}`,
      {
        method: "PATCH",
        body: data,
      }
    );

    revalidatePath("/dashboard", "layout");
    return { success: true, block: res.block };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}

export async function deleteDashboardBlock(blockId: string) {
  try {
    const sectionId = await resolveSectionIdForBlock(blockId);
    if (!sectionId) {
      throw new Error("Block not found");
    }

    await backendFetch(
      `/api/custom-sections/${encodeURIComponent(sectionId)}/blocks/${encodeURIComponent(blockId)}`,
      {
        method: "DELETE",
      }
    );

    revalidatePath("/dashboard", "layout");
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}

export async function reorderDashboardBlocks(sectionId: string, blockIds: string[]) {
  try {
    await Promise.all(
      blockIds.map((id, index) =>
        backendFetch(
          `/api/custom-sections/${encodeURIComponent(sectionId)}/blocks/${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            body: { order: index },
          }
        )
      )
    );

    revalidatePath("/dashboard", "layout");
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}
