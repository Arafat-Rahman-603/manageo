"use server";

import { revalidatePath } from "next/cache";
import { backendFetch } from "@/lib/backend-client";

export async function getRoutines() {
  try {
    const res = await backendFetch<{ success: boolean; routines?: any[] }>("/api/routines"); // eslint-disable-line @typescript-eslint/no-explicit-any
    return { routines: res.routines || [] };
  } catch {
    return { routines: [] };
  }
}

export interface RoutineStepItem {
  title: string;
  durationMinutes?: number;
  startTime?: string;
  endTime?: string;
  isCompleted?: boolean;
  remindAtStart?: boolean;
  remindAtEnd?: boolean;
}

export interface RoutineInput {
  name: string;
  description?: string;
  startDate?: string | Date;
  startTime?: string;
  endTime?: string;
  reminderTime?: string | Date | null;
  recurrence?: string;
  schedule?: string[];
  items?: RoutineStepItem[];
  [key: string]: unknown;
}

function serializeRoutineDates(data: Partial<RoutineInput>) {
  const payload: Record<string, unknown> = { ...data };
  if (data.startDate instanceof Date) {
    payload.startDate = data.startDate.toISOString();
  }
  if (data.reminderTime instanceof Date) {
    payload.reminderTime = data.reminderTime.toISOString();
  }
  return payload;
}

export async function createRoutine(data: RoutineInput) {
  try {
    const res = await backendFetch<{ success: boolean; routine?: any }>("/api/routines", { // eslint-disable-line @typescript-eslint/no-explicit-any
      method: "POST",
      body: serializeRoutineDates(data),
    });

    revalidatePath("/dashboard/routines");
    revalidatePath("/dashboard/today");
    return { success: true, routine: res.routine };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function updateRoutine(id: string, data: Partial<RoutineInput>) {
  try {
    const res = await backendFetch<{ success: boolean; routine?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/routines/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: serializeRoutineDates(data),
      }
    );

    revalidatePath("/dashboard/routines");
    revalidatePath("/dashboard/today");
    return { success: true, routine: res.routine };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function toggleRoutineItem(
  routineId: string,
  itemIndex: number,
  isCompleted: boolean
) {
  try {
    const res = await backendFetch<{ success: boolean; routine?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/routines/${encodeURIComponent(routineId)}`,
      {
        method: "PATCH",
        body: { itemIndex, isCompleted },
      }
    );

    revalidatePath("/dashboard/routines");
    revalidatePath("/dashboard/today");
    return { success: true, routine: res.routine };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function deleteRoutine(id: string) {
  try {
    await backendFetch(`/api/routines/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });

    revalidatePath("/dashboard/routines");
    revalidatePath("/dashboard/today");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function getRoutineHistory(routineId: string) {
  try {
    const res = await backendFetch<{ success: boolean; history?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/routines/${encodeURIComponent(routineId)}/history`
    );
    return { history: res.history || [] };
  } catch {
    return { history: [] };
  }
}

export async function getRoutineById(id: string) {
  try {
    const res = await backendFetch<{ success: boolean; routine?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/routines/${encodeURIComponent(id)}`
    );
    return res.routine || null;
  } catch {
    return null;
  }
}

export async function getRoutineStats(routineId: string) {
  try {
    const res = await backendFetch<{ success: boolean; stats?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/routines/${encodeURIComponent(routineId)}/history`
    );
    return res.stats || null;
  } catch {
    return null;
  }
}
