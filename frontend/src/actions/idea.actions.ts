"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { backendFetch } from "@/lib/backend-client";

const createIdeaSchema = z.object({
  title: z.string().min(1, "Title is required").max(500),
  description: z.string().max(5000).optional(),
  status: z.enum(["Inbox", "Exploring", "Planned", "In Progress", "Archived"]).optional(),
  priority: z.enum(["Low", "Medium", "High"]).optional(),
  visibility: z.enum(["workspace", "private", "restricted"]).optional(),
  visibleToMembers: z.array(z.string()).optional(),
  editableBy: z.enum(["workspace", "creator_only", "restricted"]).optional(),
  editableByMembers: z.array(z.string()).optional(),
  attachments: z
    .array(
      z.object({
        url: z.string(),
        publicId: z.string(),
        resourceType: z.string().optional(),
        originalFilename: z.string().optional(),
      })
    )
    .optional(),
});

export async function createIdea(data: {
  title: string;
  description?: string;
  content?: string;
  priority?: "Low" | "Medium" | "High";
  status?: string;
  visibility?: "workspace" | "private" | "restricted";
  visibleToMembers?: string[];
  editableBy?: "workspace" | "creator_only" | "restricted";
  editableByMembers?: string[];
  attachments?: {
    url: string;
    publicId: string;
    resourceType?: string;
    originalFilename?: string;
  }[];
}) {
  try {
    const validated = createIdeaSchema.parse(data);

    const res = await backendFetch<{ success: boolean; idea?: any }>("/api/ideas", { // eslint-disable-line @typescript-eslint/no-explicit-any
      method: "POST",
      body: validated,
    });

    revalidatePath("/dashboard/ideas");
    revalidatePath("/dashboard");
    return { success: true, idea: res.idea };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to create idea" };
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getIdeas(filters?: any) {
  try {
    const params = new URLSearchParams();
    if (filters && typeof filters === "object") {
      for (const key of [
        "status",
        "priority",
        "timeframe",
        "date_start",
        "dateStart",
        "date_end",
        "dateEnd",
        "search",
      ]) {
        const val = filters[key];
        if (val !== undefined && val !== null && String(val).trim() !== "") {
          const paramKey =
            key === "dateStart" ? "date_start" : key === "dateEnd" ? "date_end" : key;
          const strVal = val instanceof Date ? val.toISOString() : String(val);
          params.set(paramKey, strVal);
        }
      }
    }

    const qs = params.toString();
    const res = await backendFetch<{ success: boolean; ideas?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/ideas${qs ? `?${qs}` : ""}`
    );

    return { ideas: res.ideas || [] };
  } catch {
    return { ideas: [] };
  }
}

export async function getIdeaBySlug(slug: string) {
  try {
    const res = await backendFetch<{ success: boolean; idea?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/ideas/${encodeURIComponent(slug)}`
    );
    return res.idea || null;
  } catch {
    return null;
  }
}

export async function updateIdeaStatus(ideaId: string, status: string) {
  try {
    await backendFetch(`/api/ideas/${encodeURIComponent(ideaId)}`, {
      method: "PATCH",
      body: { status },
    });

    revalidatePath("/dashboard/ideas");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function updateIdea(
  ideaId: string,
  data: {
    title?: string;
    description?: string;
    status?: string;
    priority?: "Low" | "Medium" | "High";
    visibility?: "workspace" | "private" | "restricted";
    visibleToMembers?: string[];
    editableBy?: "workspace" | "creator_only" | "restricted";
    editableByMembers?: string[];
    attachments?: {
      url: string;
      publicId: string;
      resourceType?: string;
      originalFilename?: string;
    }[];
  }
) {
  try {
    const res = await backendFetch<{ success: boolean; idea?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/ideas/${encodeURIComponent(ideaId)}`,
      {
        method: "PATCH",
        body: data,
      }
    );

    revalidatePath("/dashboard/ideas");
    return { success: true, idea: res.idea };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function deleteIdea(ideaId: string) {
  try {
    await backendFetch(`/api/ideas/${encodeURIComponent(ideaId)}`, {
      method: "DELETE",
    });

    revalidatePath("/dashboard/ideas");
    revalidatePath("/dashboard");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}
