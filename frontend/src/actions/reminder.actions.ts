"use server";

import { revalidatePath } from "next/cache";
import { backendFetch } from "@/lib/backend-client";

export async function createReminder(data: {
  entityType:
    | "Task"
    | "Event"
    | "Habit"
    | "Goal"
    | "Subscription"
    | "Document"
    | "CustomRecord"
    | "Routine"
    | "Idea";
  entityId: string;
  remindAt: string;
  notificationType?: "email" | "push" | "in-app";
  metadata?: Record<string, unknown>;
}) {
  try {
    const res = await backendFetch<{ success: boolean; reminder?: unknown }>("/api/reminders", {
      method: "POST",
      body: {
        entityType: data.entityType,
        entityId: data.entityId,
        remindAt: data.remindAt,
        notificationType: data.notificationType || "in-app",
        metadata: data.metadata,
      },
    });

    revalidatePath("/dashboard");
    return { success: true, reminder: res.reminder };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}

export async function getPendingReminders() {
  try {
    const res = await backendFetch<{ success: boolean; reminders?: unknown[] }>(
      "/api/reminders?status=pending&upcomingHours=24"
    );

    return { reminders: res.reminders || [] };
  } catch {
    return { reminders: [] };
  }
}

export async function dismissReminder(reminderId: string) {
  try {
    await backendFetch(`/api/reminders/${encodeURIComponent(reminderId)}`, {
      method: "PATCH",
      body: { status: "dismissed" },
    });

    revalidatePath("/dashboard");
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}

export async function deleteRemindersByEntity(entityType: string, entityId: string) {
  try {
    const res = await backendFetch<{
      success: boolean;
      reminders?: Array<{ _id?: string }>;
    }>(
      `/api/reminders?entityType=${encodeURIComponent(entityType)}&entityId=${encodeURIComponent(entityId)}`
    );

    const reminders = res.reminders || [];
    await Promise.all(
      reminders
        .filter((r) => Boolean(r._id))
        .map((r) =>
          backendFetch(`/api/reminders/${encodeURIComponent(r._id!)}`, {
            method: "DELETE",
          })
        )
    );

    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}

export async function updateReminderTime(entityType: string, entityId: string, remindAt: string) {
  try {
    const res = await backendFetch<{
      success: boolean;
      reminders?: Array<{ _id?: string }>;
    }>(
      `/api/reminders?entityType=${encodeURIComponent(entityType)}&entityId=${encodeURIComponent(entityId)}&status=pending`
    );

    const existing = res.reminders?.[0];
    if (existing?._id) {
      await backendFetch(`/api/reminders/${encodeURIComponent(existing._id)}`, {
        method: "PATCH",
        body: { remindAt },
      });
    } else {
      await backendFetch("/api/reminders", {
        method: "POST",
        body: {
          entityType,
          entityId,
          remindAt,
          notificationType: "in-app",
        },
      });
    }

    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}
