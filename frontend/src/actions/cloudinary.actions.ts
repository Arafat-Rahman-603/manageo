"use server";

import { backendFetch } from "@/lib/backend-client";

export async function uploadVaultImage(
  base64Image: string
): Promise<{ success: boolean; url?: string; publicId?: string; error?: string }> {
  try {
    const res = await backendFetch<{
      success: boolean;
      url?: string;
      publicId?: string;
    }>("/api/cloudinary/upload", {
      method: "POST",
      body: {
        base64Image,
        folder: "manageo/vault",
        resourceType: "image",
      },
    });

    return { success: true, url: res.url, publicId: res.publicId };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Cloudinary upload error:", error);
    return { success: false, error: err.message || "Failed to upload image" };
  }
}

export async function deleteVaultImage(
  publicId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await backendFetch<{ success: boolean }>("/api/cloudinary/delete", {
      method: "POST",
      body: { publicId },
    });
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Cloudinary delete error:", error);
    return { success: false, error: err.message || "Failed to delete image" };
  }
}

export async function uploadImage(
  base64Image: string,
  folder: string = "manageo/general"
): Promise<{ success: boolean; url?: string; publicId?: string; error?: string }> {
  try {
    const res = await backendFetch<{
      success: boolean;
      url?: string;
      publicId?: string;
    }>("/api/cloudinary/upload", {
      method: "POST",
      body: {
        base64Image,
        folder,
        resourceType: "image",
      },
    });

    return { success: true, url: res.url, publicId: res.publicId };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Cloudinary upload error:", error);
    return { success: false, error: err.message || "Failed to upload image" };
  }
}

export async function deleteImage(
  publicId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await backendFetch<{ success: boolean }>("/api/cloudinary/delete", {
      method: "POST",
      body: { publicId },
    });
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Cloudinary delete error:", error);
    return { success: false, error: err.message || "Failed to delete image" };
  }
}

export async function deleteAttachments(
  attachments: { publicId: string; resourceType?: string }[] | undefined
): Promise<void> {
  if (!attachments || !attachments.length) return;

  try {
    await backendFetch<{ success: boolean }>("/api/cloudinary/delete", {
      method: "POST",
      body: { attachments },
    });
  } catch (error) {
    console.error("Error during deleteAttachments:", error);
    throw error;
  }
}

export async function uploadFile(
  formData: FormData,
  folder: string = "manageo/general"
): Promise<{
  success: boolean;
  url?: string;
  publicId?: string;
  resourceType?: string;
  originalFilename?: string;
  error?: string;
}> {
  try {
    const file = formData.get("file") as File | null;
    if (!file) {
      return { success: false, error: "No file provided" };
    }

    const forwardForm = new FormData();
    forwardForm.append("file", file);
    const existingFolder = formData.get("folder");
    forwardForm.append(
      "folder",
      typeof existingFolder === "string" && existingFolder.trim()
        ? existingFolder.trim()
        : folder
    );
    const resourceType = formData.get("resourceType");
    if (typeof resourceType === "string" && resourceType.trim()) {
      forwardForm.append("resourceType", resourceType.trim());
    }

    const res = await backendFetch<{
      success: boolean;
      url?: string;
      publicId?: string;
      resourceType?: string;
      originalFilename?: string;
    }>("/api/cloudinary/upload", {
      method: "POST",
      body: forwardForm,
    });

    return {
      success: true,
      url: res.url,
      publicId: res.publicId,
      resourceType: res.resourceType,
      originalFilename: res.originalFilename || file.name,
    };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Cloudinary upload error:", error);
    return { success: false, error: err.message || "Failed to upload file" };
  }
}

export async function getSignedUrl(
  publicId: string,
  resourceType: string = "image"
): Promise<{ success: boolean; url?: string; error?: string }> {
  try {
    const res = await backendFetch<{ success: boolean; url?: string }>(
      "/api/cloudinary/signed-url",
      {
        method: "POST",
        body: {
          publicId,
          resourceType,
          deliveryType: "authenticated",
        },
      }
    );

    return { success: true, url: res.url };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("Error generating signed URL:", error);
    return {
      success: false,
      error: err.message || "Failed to generate signed URL",
    };
  }
}
