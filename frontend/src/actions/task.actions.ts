"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { backendFetch } from "@/lib/backend-client";

const createTaskSchema = z.object({
  title: z.string().min(1, "Title is required").max(500),
  description: z.string().max(5000).optional(),
  notes: z.string().max(10000).optional(),
  status: z
    .enum([
      "Inbox",
      "Planned",
      "In Progress",
      "Completed",
      "Cancelled",
      "Backlog",
      "To Do",
      "In Review",
      "Done",
      "Blocked",
      "Problem/Error",
    ])
    .optional(),
  priority: z.enum(["Low", "Medium", "High", "Urgent"]).optional(),
  dueDate: z.string().optional(),
  dueTime: z.string().optional(),
  startDate: z.string().optional(),
  startTime: z.string().optional(),
  recurringSchedule: z.string().optional(),
  tags: z.array(z.string()).optional(),
  reminderTime: z.string().optional(),
  assigneeId: z.string().optional(),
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

export async function createTask(data: z.infer<typeof createTaskSchema>) {
  try {
    const validated = createTaskSchema.parse(data);
    const res = await backendFetch<{ success: boolean; task?: any }>("/api/tasks", { // eslint-disable-line @typescript-eslint/no-explicit-any
      method: "POST",
      body: validated,
    });

    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard/today");
    revalidatePath("/dashboard");
    return { success: true, task: res.task };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to create task" };
  }
}

export async function getTasks(filters?: Record<string, unknown>) {
  try {
    const params = new URLSearchParams();
    if (filters) {
      for (const key of [
        "status",
        "priority",
        "timeframe",
        "date_start",
        "dateStart",
        "date_end",
        "dateEnd",
        "projectId",
        "assigneeId",
        "search",
        "limit",
        "skip",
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
    const res = await backendFetch<{ success: boolean; tasks?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/tasks${qs ? `?${qs}` : ""}`
    );

    return { tasks: res.tasks || [] };
  } catch {
    return { tasks: [] };
  }
}

export async function updateTaskStatus(taskId: string, status: string) {
  try {
    await backendFetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      body: { status },
    });

    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard/today");
    revalidatePath("/dashboard");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function getTaskBySlug(slug: string) {
  try {
    const res = await backendFetch<{ success: boolean; task?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/tasks/${encodeURIComponent(slug)}`
    );
    return res.task || null;
  } catch {
    return null;
  }
}

export async function updateTask(
  taskId: string,
  data: Partial<z.infer<typeof createTaskSchema>> & { status?: string }
) {
  try {
    const res = await backendFetch<{ success: boolean; task?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/tasks/${encodeURIComponent(taskId)}`,
      {
        method: "PATCH",
        body: data,
      }
    );

    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard/today");
    revalidatePath("/dashboard");
    return { success: true, task: res.task };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function deleteTask(taskId: string) {
  try {
    await backendFetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: "DELETE",
    });

    revalidatePath("/dashboard/tasks");
    revalidatePath("/dashboard/today");
    revalidatePath("/dashboard");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function getTaskHistory(taskId: string) {
  try {
    const res = await backendFetch<{ success: boolean; history?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/tasks/${encodeURIComponent(taskId)}/history`
    );
    return { history: res.history || [] };
  } catch {
    return { history: [] };
  }
}
