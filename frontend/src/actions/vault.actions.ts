"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { backendFetch } from "@/lib/backend-client";

const attachmentSchema = z.object({
  url: z.string(),
  publicId: z.string(),
  resourceType: z.string().optional(),
  originalFilename: z.string().optional(),
});

const createVaultItemSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title is required")
    .max(200, "Title cannot exceed 200 characters"),
  category: z
    .string()
    .trim()
    .min(1, "Category is required")
    .max(60, "Category cannot exceed 60 characters"),
  encryptedData: z.string(),
  iv: z.string(),
  salt: z.string(),
  isCustomPassword: z.boolean().optional(),
  imageUrl: z.string().optional(),
  imageId: z.string().optional(),
  attachments: z.array(attachmentSchema).optional(),
  customPasswordPlaintext: z.string().optional(),
  notes: z.string().max(500, "Hint / note cannot exceed 500 characters").optional(),
  website: z.string().max(500, "Website URL cannot exceed 500 characters").optional(),
  iconEmoji: z.string().max(16, "Icon badge cannot exceed 16 characters").optional(),
  plaintextData: z.string().optional(),
});

const updateVaultItemSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title cannot be empty")
    .max(200, "Title cannot exceed 200 characters")
    .optional(),
  category: z
    .string()
    .trim()
    .min(1, "Category cannot be empty")
    .max(60, "Category cannot exceed 60 characters")
    .optional(),
  encryptedData: z.string().optional(),
  iv: z.string().optional(),
  salt: z.string().optional(),
  isCustomPassword: z.boolean().optional(),
  customPasswordPlaintext: z.string().optional(),
  plaintextData: z.string().optional(),
  verificationPassword: z.string().optional(),
  imageUrl: z.string().optional(),
  imageId: z.string().optional(),
  attachments: z.array(attachmentSchema).optional(),
  notes: z.string().max(500, "Hint / note cannot exceed 500 characters").optional(),
  website: z.string().max(500, "Website URL cannot exceed 500 characters").optional(),
  iconEmoji: z.string().max(16, "Icon badge cannot exceed 16 characters").optional(),
});

export async function getVaultItems(): Promise<{
  success: boolean;
  items?: unknown[];
  vaultSettings?: Record<string, unknown>;
  error?: string;
}> {
  try {
    const res = await backendFetch<{
      success: boolean;
      items?: unknown[];
      vaultSettings?: Record<string, unknown>;
    }>("/api/vault/items");

    return {
      success: true,
      items: res.items || [],
      vaultSettings: res.vaultSettings || {
        maxFailedAttempts: 3,
        lockoutDurationSeconds: 30,
      },
    };
  } catch (error) {
    console.error("Failed to fetch vault items:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to fetch vault items",
    };
  }
}

export async function createVaultItem(data: {
  title: string;
  category: string;
  encryptedData: string;
  iv: string;
  salt: string;
  isCustomPassword?: boolean;
  imageUrl?: string;
  imageId?: string;
  attachments?: {
    url: string;
    publicId: string;
    resourceType?: string;
    originalFilename?: string;
  }[];
  customPasswordPlaintext?: string;
  notes?: string;
  website?: string;
  iconEmoji?: string;
  plaintextData?: string;
}) {
  try {
    const parsed = createVaultItemSchema.safeParse(data);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message || "Invalid vault item input",
      };
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await backendFetch<{ success: boolean; item: any }>(
      "/api/vault/items",
      {
        method: "POST",
        body: parsed.data,
      }
    );

    return { success: true, item: res.item };
  } catch (error) {
    console.error("Failed to create vault item:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to create vault item",
    };
  }
}

export async function updateVaultItem(
  id: string,
  data: {
    title?: string;
    category?: string;
    encryptedData?: string;
    iv?: string;
    salt?: string;
    isCustomPassword?: boolean;
    customPasswordPlaintext?: string;
    plaintextData?: string;
    verificationPassword?: string;
    imageUrl?: string;
    imageId?: string;
    attachments?: {
      url: string;
      publicId: string;
      resourceType?: string;
      originalFilename?: string;
    }[];
    notes?: string;
    website?: string;
    iconEmoji?: string;
  }
) {
  try {
    const parsed = updateVaultItemSchema.safeParse(data);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message || "Invalid vault item update input",
      };
    }

    if (!parsed.data.verificationPassword) {
      return {
        success: false,
        error: "Password verification is required to save changes",
      };
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await backendFetch<{ success: boolean; item: any }>(
      `/api/vault/items/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: parsed.data,
      }
    );

    revalidatePath("/dashboard/vault");
    return { success: true, item: res.item };
  } catch (error) {
    console.error("Failed to update vault item:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to update vault item",
    };
  }
}

export async function deleteVaultItem(id: string) {
  try {
    await backendFetch<{ success: boolean }>(
      `/api/vault/items/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
      }
    );

    revalidatePath("/dashboard/vault");
    return { success: true };
  } catch (error) {
    console.error("Failed to delete vault item:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to delete vault item",
    };
  }
}
