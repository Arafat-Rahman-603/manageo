"use server";

import { revalidatePath } from "next/cache";
import { backendFetch } from "@/lib/backend-client";

export async function getTaskComments(taskId: string) {
  try {
    const res = await backendFetch<{ success: boolean; comments?: unknown[]; error?: string }>(
      `/api/tasks/${encodeURIComponent(taskId)}/comments`
    );

    return { success: true, comments: res.comments || [] };
  } catch (err: unknown) {
    const error = err as Error;
    return {
      success: false,
      error: error.message || "Failed to load comments",
      comments: [],
    };
  }
}

export async function addTaskComment(data: {
  taskId: string;
  content: string;
  attachments?: {
    url: string;
    publicId: string;
    resourceType?: string;
    originalFilename?: string;
  }[];
}) {
  try {
    if (!data.content || !data.content.trim()) {
      return { success: false, error: "Comment content cannot be empty" };
    }

    const res = await backendFetch<{ success: boolean; comment?: unknown; error?: string }>(
      `/api/tasks/${encodeURIComponent(data.taskId)}/comments`,
      {
        method: "POST",
        body: {
          content: data.content.trim(),
          attachments: data.attachments || [],
        },
      }
    );

    revalidatePath("/dashboard/tasks", "layout");
    return { success: true, comment: res.comment };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message || "Failed to add comment" };
  }
}

async function resolveTaskIdForComment(commentId: string): Promise<string | null> {
  const tasksRes = await backendFetch<{
    success: boolean;
    tasks?: Array<{ _id?: string }>;
  }>("/api/tasks?limit=100");
  const tasks = tasksRes.tasks || [];

  const batchSize = 10;
  for (let i = 0; i < tasks.length; i += batchSize) {
    const batch = tasks.slice(i, i + batchSize);
    const results = await Promise.all(
      batch.map(async (t) => {
        if (!t._id) return null;
        try {
          const cRes = await backendFetch<{
            success: boolean;
            comments?: Array<{ _id?: string }>;
          }>(`/api/tasks/${encodeURIComponent(t._id)}/comments`);
          if (cRes.comments?.some((c) => c._id === commentId)) {
            return t._id;
          }
        } catch {
          // Ignore tasks that cannot be read
        }
        return null;
      })
    );
    const match = results.find((id): id is string => Boolean(id));
    if (match) return match;
  }

  return null;
}

export async function deleteTaskComment(commentId: string, taskId?: string) {
  try {
    const resolvedTaskId = taskId || (await resolveTaskIdForComment(commentId));
    if (!resolvedTaskId) {
      return { success: false, error: "Comment not found" };
    }

    await backendFetch(
      `/api/tasks/${encodeURIComponent(resolvedTaskId)}/comments/${encodeURIComponent(commentId)}`,
      {
        method: "DELETE",
      }
    );

    revalidatePath("/dashboard/tasks", "layout");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message || "Failed to delete comment" };
  }
}
