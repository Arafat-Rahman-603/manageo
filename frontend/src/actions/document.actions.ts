"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { PLAN_LIMITS, PlanType } from "@/config/plans";
import { formatBytes } from "@/lib/formatBytes";
import { BackendHttpError, backendFetch } from "@/lib/backend-client";

const createDocumentSchema = z.object({
  title: z.string().min(1, "Document title is required").max(300),
  category: z
    .enum(["General", "Finance", "Legal", "Work", "Personal", "Medical", "Other"])
    .default("General"),
  fileUrl: z.string().min(1, "File URL is required"),
  publicId: z.string().optional(),
  resourceType: z.string().optional(),
  originalFilename: z.string().optional(),
  mimeType: z.string().optional(),
  sizeBytes: z.number().nonnegative().default(0),
  expiryDate: z.string().optional().nullable(),
  notes: z.string().max(3000).optional(),
  tags: z.array(z.string()).default([]),
});

export interface StorageUsageResult {
  success: boolean;
  usedBytes: number;
  maxBytes: number;
  usedFormatted: string;
  maxFormatted: string;
  percentUsed: number;
  planName: string;
  planType: PlanType;
  totalDocuments: number;
  error?: string;
}

/**
 * Returns storage usage and limits based on user's active subscription tier (Free: 100MB, Pro: 5GB, Enterprise: 50GB)
 */
export async function getStorageUsage(): Promise<StorageUsageResult> {
  try {
    const res = await backendFetch<{
      success: boolean;
      storageUsage?: StorageUsageResult;
    }>("/api/documents");

    if (res.storageUsage) {
      return {
        ...res.storageUsage,
        success: true,
      };
    }

    return {
      success: true,
      usedBytes: 0,
      maxBytes: PLAN_LIMITS.free.maxStorageBytes,
      usedFormatted: "0 B",
      maxFormatted: formatBytes(PLAN_LIMITS.free.maxStorageBytes),
      percentUsed: 0,
      planName: "Starter",
      planType: "free",
      totalDocuments: 0,
    };
  } catch (error: unknown) {
    const err = error as Error;
    if (!(error instanceof BackendHttpError && error.status === 401)) {
      console.error("Error calculating storage usage:", error);
    }
    return {
      success: false,
      usedBytes: 0,
      maxBytes: PLAN_LIMITS.free.maxStorageBytes,
      usedFormatted: "0 B",
      maxFormatted: formatBytes(PLAN_LIMITS.free.maxStorageBytes),
      percentUsed: 0,
      planName: "Starter",
      planType: "free",
      totalDocuments: 0,
      error: err.message || "Failed to calculate storage",
    };
  }
}

/**
 * Fetch documents for the authenticated user with optional category & search filter
 */
export async function getDocuments(filter?: { category?: string; search?: string }) {
  try {
    const params = new URLSearchParams();
    if (filter?.category && filter.category !== "All") {
      params.set("category", filter.category);
    }
    if (filter?.search && filter.search.trim()) {
      params.set("search", filter.search.trim());
    }
    const qs = params.toString();

    const res = await backendFetch<{
      success: boolean;
      documents?: any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    }>(`/api/documents${qs ? `?${qs}` : ""}`);

    return { success: true, documents: res.documents || [] };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Error fetching documents:", error);
    return {
      success: false,
      error: err.message || "Failed to fetch documents",
      documents: [],
    };
  }
}

/**
 * Create a new Document record with storage quota check
 */
export async function createDocument(data: z.infer<typeof createDocumentSchema>) {
  try {
    const validated = createDocumentSchema.parse(data);

    const res = await backendFetch<{ success: boolean; document?: any }>("/api/documents", { // eslint-disable-line @typescript-eslint/no-explicit-any
      method: "POST",
      body: validated,
    });

    revalidatePath("/dashboard/documents");
    revalidatePath("/dashboard");

    return {
      success: true,
      document: res.document,
    };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Error creating document:", error);
    const isLimit =
      error instanceof BackendHttpError &&
      error.status === 403 &&
      err.message.toLowerCase().includes("storage limit");
    return {
      success: false,
      error: err.message || "Failed to create document",
      ...(isLimit ? { limitExceeded: true } : {}),
    };
  }
}

/**
 * Delete a document and move to Trash
 */
export async function deleteDocument(id: string) {
  try {
    await backendFetch(`/api/documents/${encodeURIComponent(id)}?soft=true`, {
      method: "DELETE",
    });

    revalidatePath("/dashboard/documents");
    revalidatePath("/dashboard");

    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Error deleting document:", error);
    return { success: false, error: err.message || "Failed to delete document" };
  }
}

/**
 * Update document details (title, category, expiryDate, notes, tags)
 */
export async function updateDocument(
  id: string,
  updates: {
    title?: string;
    category?: "General" | "Finance" | "Legal" | "Work" | "Personal" | "Medical" | "Other";
    expiryDate?: string | null;
    notes?: string;
    tags?: string[];
  }
) {
  try {
    const res = await backendFetch<{ success: boolean; document?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/documents/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: updates,
      }
    );

    revalidatePath("/dashboard/documents");

    return {
      success: true,
      document: res.document,
    };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Error updating document:", error);
    return { success: false, error: err.message || "Failed to update document" };
  }
}
