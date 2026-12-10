"use server";

import { revalidatePath } from "next/cache";
import { backendFetch, backendFetchUnauthed } from "@/lib/backend-client";

export type TrashEntityType =
  | "Task"
  | "Project"
  | "Routine"
  | "Habit"
  | "Note"
  | "NoteGroup"
  | "Idea"
  | "Document"
  | "CustomSection"
  | "CustomRecord"
  | "DashboardBlock"
  | "Transaction"
  | "Account"
  | "Debt"
  | "Investment"
  | "FinancialReminder"
  | "Invoice"
  | "VaultItem"
  | "CalendarEvent";

export interface TrashItemRecord {
  _id: string;
  entityId: string;
  title: string;
  module: string;
  entityType: string;
  deletedAt: string;
  purgeAt: string;
  daysRemaining: number;
  hoursRemaining: number;
  expiresLabel: string;
  attachments?: unknown[];
  userId?: string;
  workspaceId?: string;
  status?: string;
  deletionBatchId?: string;
}

export async function executeInTransaction<T>(fn: (dbSession: null) => Promise<T>): Promise<T> {
  return fn(null);
}

export async function isAssetReferencedAcrossModels(
  _publicId: string,
  _excludeEntityId?: string
): Promise<boolean> {
  return false;
}

async function resolveCustomRecordSectionId(recordId: string): Promise<string | null> {
  const secRes = await backendFetch<{
    success: boolean;
    sections?: Array<{ _id?: string }>;
  }>("/api/custom-sections?includeArchived=true");
  const sections = secRes.sections || [];
  const results = await Promise.all(
    sections.map(async (s) => {
      if (!s._id) return null;
      try {
        const r = await backendFetch<{ success: boolean; record?: unknown }>(
          `/api/custom-sections/${encodeURIComponent(s._id)}/records/${encodeURIComponent(recordId)}`
        );
        if (r.record) return s._id;
      } catch {
        // Ignore
      }
      return null;
    })
  );
  return results.find((id): id is string => Boolean(id)) || null;
}

async function resolveDashboardBlockSectionId(blockId: string): Promise<string | null> {
  const secRes = await backendFetch<{
    success: boolean;
    sections?: Array<{ _id?: string }>;
  }>("/api/custom-sections?includeArchived=true");
  const sections = secRes.sections || [];
  const results = await Promise.all(
    sections.map(async (s) => {
      if (!s._id) return null;
      try {
        const r = await backendFetch<{
          success: boolean;
          blocks?: Array<{ _id?: string }>;
        }>(`/api/custom-sections/${encodeURIComponent(s._id)}/blocks?includeInactive=true`);
        if (r.blocks?.some((b) => b._id === blockId)) return s._id;
      } catch {
        // Ignore
      }
      return null;
    })
  );
  return results.find((id): id is string => Boolean(id)) || null;
}

/**
 * Move any supported record to the 7-Day Trash.
 */
export async function moveToTrash(
  entityType: TrashEntityType,
  entityId: string,
  _options: {
    deletionBatchId?: string;
    parentId?: string;
    parentType?: string;
    customTitle?: string;
  } = {}
): Promise<{ success: boolean; trashItem?: unknown; error?: string }> {
  try {
    const eid = encodeURIComponent(entityId);
    let deletePath: string | null = null;

    switch (entityType) {
      case "Task":
        deletePath = `/api/tasks/${eid}`;
        break;
      case "Project":
        deletePath = `/api/projects/${eid}`;
        break;
      case "Routine":
        deletePath = `/api/routines/${eid}`;
        break;
      case "Habit":
        deletePath = `/api/habits/${eid}`;
        break;
      case "Note":
        deletePath = `/api/notes/${eid}`;
        break;
      case "NoteGroup":
        deletePath = `/api/note-groups/${eid}`;
        break;
      case "Idea":
        deletePath = `/api/ideas/${eid}`;
        break;
      case "Document":
        deletePath = `/api/documents/${eid}?soft=true`;
        break;
      case "CustomSection":
        deletePath = `/api/custom-sections/${eid}`;
        break;
      case "CustomRecord": {
        const secId = await resolveCustomRecordSectionId(entityId);
        if (!secId) {
          return { success: false, error: "CustomRecord not found" };
        }
        deletePath = `/api/custom-sections/${encodeURIComponent(secId)}/records/${eid}`;
        break;
      }
      case "DashboardBlock": {
        const secId = await resolveDashboardBlockSectionId(entityId);
        if (!secId) {
          return { success: false, error: "DashboardBlock not found" };
        }
        deletePath = `/api/custom-sections/${encodeURIComponent(secId)}/blocks/${eid}`;
        break;
      }
      case "Transaction":
        deletePath = `/api/finance/transactions/${eid}`;
        break;
      case "Account":
        deletePath = `/api/finance/accounts/${eid}`;
        break;
      case "Debt":
        deletePath = `/api/finance/debts/${eid}`;
        break;
      case "Investment":
        deletePath = `/api/finance/investments/${eid}`;
        break;
      case "FinancialReminder":
        deletePath = `/api/finance/reminders/${eid}`;
        break;
      case "Invoice":
        deletePath = `/api/invoices/${eid}`;
        break;
      case "VaultItem":
        deletePath = `/api/vault/items/${eid}`;
        break;
      case "CalendarEvent":
        deletePath = `/api/calendar-events/${eid}`;
        break;
      default:
        return { success: false, error: `Unsupported entity type: ${entityType}` };
    }

    const res = await backendFetch<{ success: boolean; trashItem?: unknown }>(deletePath, {
      method: "DELETE",
    });

    revalidatePath("/dashboard/trash");
    revalidatePath("/dashboard");

    return { success: true, trashItem: res.trashItem };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("moveToTrash error:", error);
    return { success: false, error: err.message || "Failed to move item to trash" };
  }
}

/**
 * Get items currently in Trash for the authenticated user / workspace.
 */
export async function getTrashItems(
  options: {
    module?: string;
    page?: number;
    limit?: number;
  } = {}
): Promise<{ success: boolean; items: TrashItemRecord[]; total: number; error?: string }> {
  try {
    const params = new URLSearchParams();
    if (options.module && options.module !== "All") {
      params.set("module", options.module);
    }
    if (options.page !== undefined) {
      params.set("page", String(options.page));
    }
    if (options.limit !== undefined) {
      params.set("limit", String(options.limit));
    }
    const qs = params.toString();

    const res = await backendFetch<{
      success: boolean;
      items?: TrashItemRecord[];
      total?: number;
    }>(`/api/trash${qs ? `?${qs}` : ""}`);

    return {
      success: true,
      items: res.items || [],
      total: res.total || 0,
    };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("getTrashItems error:", error);
    return { success: false, items: [], total: 0, error: err.message };
  }
}

/**
 * Restore an item from Trash before 7-day expiration.
 */
export async function restoreFromTrash(
  trashItemId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await backendFetch(`/api/trash/${encodeURIComponent(trashItemId)}/restore`, {
      method: "POST",
    });

    revalidatePath("/dashboard/trash");
    revalidatePath("/dashboard");

    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("restoreFromTrash error:", error);
    return { success: false, error: err.message || "Failed to restore item" };
  }
}

/**
 * Permanently delete a single item from Trash immediately.
 */
export async function permanentlyDeleteTrashItem(
  trashItemId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await backendFetch(`/api/trash/${encodeURIComponent(trashItemId)}`, {
      method: "DELETE",
    });

    revalidatePath("/dashboard/trash");
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("permanentlyDeleteTrashItem error:", error);
    return { success: false, error: err.message || "Failed to permanently delete item" };
  }
}

/**
 * Background purge process: permanently purges all records whose 7-day retention period has expired.
 */
export async function purgeExpiredTrash(
  _batchSize: number = 100,
  systemAuthToken?: string
): Promise<{
  success: boolean;
  purgedCount: number;
  errors: string[];
}> {
  try {
    const secret = systemAuthToken || process.env.CRON_SECRET || "";
    const res = await backendFetchUnauthed<{
      success: boolean;
      purgedCount?: number;
      errors?: string[];
    }>("/api/cron/trash-purge", {
      method: "POST",
      headers: secret ? { Authorization: `Bearer ${secret}` } : undefined,
    });

    return {
      success: Boolean(res.success),
      purgedCount: res.purgedCount || 0,
      errors: res.errors || [],
    };
  } catch (err: unknown) {
    const error = err as Error;
    console.error("purgeExpiredTrash top-level error:", err);
    return { success: false, purgedCount: 0, errors: [error.message] };
  }
}
