"use server";

import { revalidatePath } from "next/cache";
import { backendFetch } from "@/lib/backend-client";

export interface SerializedFinancialReminder {
  _id: string;
  userId: string;
  title: string;
  category: string;
  subCategory?: string;
  amount: string;
  isEstimatedAmount?: boolean;
  currency?: string;
  dueDate: string | Date;
  nextDueDate: string | Date;
  dueTime?: string;
  recurrence: string;
  recurrenceInterval?: number;
  advanceDays?: number[];
  notificationChannels?: string[];
  notes?: string;
  status: string;
  occurrenceCount?: number;
  history: Array<{
    occurrenceDate: string | Date;
    completedAt: string | Date;
    status: string;
    transactionId?: string;
    amountPaid?: string;
    notes?: string;
  }>;
  [key: string]: unknown;
}

export interface FinancialReminderActionResult {
  success: boolean;
  reminder: SerializedFinancialReminder;
  error?: string;
}

function serializeDoc(doc: unknown): SerializedFinancialReminder | null {
  if (!doc) return null;
  const obj = JSON.parse(JSON.stringify(doc)) as SerializedFinancialReminder;
  if (
    obj.amount &&
    typeof obj.amount === "object" &&
    (obj.amount as { $numberDecimal?: string }).$numberDecimal
  ) {
    obj.amount = (obj.amount as { $numberDecimal: string }).$numberDecimal;
  }
  if (obj.history && Array.isArray(obj.history)) {
    obj.history = obj.history.map((h) => {
      if (
        h.amountPaid &&
        typeof h.amountPaid === "object" &&
        (h.amountPaid as { $numberDecimal?: string }).$numberDecimal
      ) {
        h.amountPaid = (h.amountPaid as { $numberDecimal: string }).$numberDecimal;
      }
      return h;
    });
  } else {
    obj.history = [];
  }
  return obj;
}

// 1. CREATE FINANCIAL REMINDER
export async function createFinancialReminder(
  rawInput: Record<string, unknown>
): Promise<FinancialReminderActionResult> {
  try {
    const res = await backendFetch<{ success: boolean; reminder: unknown }>(
      "/api/finance/reminders",
      {
        method: "POST",
        body: rawInput,
      }
    );

    revalidatePath("/dashboard/money");
    revalidatePath("/dashboard/money/reminders");

    return {
      success: true,
      reminder: serializeDoc(res.reminder) as SerializedFinancialReminder,
    };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("[FinancialReminder] Create error:", error);
    return {
      success: false,
      error: err.message || "Failed to create reminder",
      reminder: null as unknown as SerializedFinancialReminder,
    };
  }
}

// 2. GET FINANCIAL REMINDERS
export interface GetFinancialRemindersFilters {
  category?: string;
  status?: string;
  dateRange?: "all" | "today" | "upcoming_7" | "upcoming_30" | "overdue" | "completed";
}

export async function getFinancialReminders(
  filters: GetFinancialRemindersFilters = {}
): Promise<{
  success: boolean;
  error?: string;
  reminders: SerializedFinancialReminder[];
}> {
  try {
    const params = new URLSearchParams();
    if (filters.category && filters.category !== "all") {
      params.set("category", filters.category);
    }
    if (filters.status && filters.status !== "all") {
      params.set("status", filters.status);
    }
    if (filters.dateRange && filters.dateRange !== "all") {
      params.set("dateRange", filters.dateRange);
    }

    const qs = params.toString();
    const res = await backendFetch<{ success?: boolean; reminders?: unknown[] }>(
      `/api/finance/reminders${qs ? `?${qs}` : ""}`
    );

    return {
      success: true,
      reminders: (res.reminders || [])
        .map(serializeDoc)
        .filter((r): r is SerializedFinancialReminder => r !== null),
    };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("[FinancialReminder] Get error:", error);
    return {
      success: false,
      error: err.message || "Failed to fetch reminders",
      reminders: [],
    };
  }
}

// 3. COMPLETE OR MARK PAID
export interface CompleteReminderOptions {
  amountPaid?: number;
  actualAmount?: number;
  transactionAccountId?: string;
  accountId?: string;
  createTransactionRecord?: boolean;
  recordTransaction?: boolean;
  paidDate?: string;
  notes?: string;
}

export async function completeFinancialReminderOccurrence(
  reminderId: string,
  options: CompleteReminderOptions = {}
) {
  try {
    const res = await backendFetch<{
      success: boolean;
      reminder: unknown;
      transactionId?: string | null;
    }>(`/api/finance/reminders/${encodeURIComponent(reminderId)}/pay`, {
      method: "POST",
      body: options,
    });

    revalidatePath("/dashboard/money");
    revalidatePath("/dashboard/money/reminders");

    return {
      success: true,
      reminder: serializeDoc(res.reminder) as SerializedFinancialReminder,
      transactionId: res.transactionId || undefined,
    };
  } catch (error: unknown) {
    const err = error as Error;
    console.error("[FinancialReminder] Complete error:", error);
    return {
      success: false,
      error: err.message || "Failed to complete reminder",
      reminder: null as unknown as SerializedFinancialReminder,
    };
  }
}

// 4. SNOOZE REMINDER
export async function snoozeFinancialReminder(
  reminderId: string,
  daysToSnooze?: number,
  untilDate?: string
): Promise<FinancialReminderActionResult> {
  try {
    const res = await backendFetch<{ success: boolean; reminder: unknown }>(
      `/api/finance/reminders/${encodeURIComponent(reminderId)}`,
      {
        method: "PATCH",
        body: {
          action: "snooze",
          daysToSnooze,
          untilDate,
        },
      }
    );

    revalidatePath("/dashboard/money/reminders");
    return {
      success: true,
      reminder: serializeDoc(res.reminder) as SerializedFinancialReminder,
    };
  } catch (error: unknown) {
    const err = error as Error;
    return {
      success: false,
      error: err.message,
      reminder: null as unknown as SerializedFinancialReminder,
    };
  }
}

// 5. SKIP CURRENT OCCURRENCE
export async function skipFinancialReminderOccurrence(
  reminderId: string
): Promise<FinancialReminderActionResult> {
  try {
    const res = await backendFetch<{ success: boolean; reminder: unknown }>(
      `/api/finance/reminders/${encodeURIComponent(reminderId)}`,
      {
        method: "PATCH",
        body: { action: "skip" },
      }
    );

    revalidatePath("/dashboard/money/reminders");
    return {
      success: true,
      reminder: serializeDoc(res.reminder) as SerializedFinancialReminder,
    };
  } catch (error: unknown) {
    const err = error as Error;
    return {
      success: false,
      error: err.message,
      reminder: null as unknown as SerializedFinancialReminder,
    };
  }
}

// 6. PAUSE / RESUME REMINDER
export async function togglePauseFinancialReminder(reminderId: string) {
  try {
    const res = await backendFetch<{ success: boolean; reminder: unknown }>(
      `/api/finance/reminders/${encodeURIComponent(reminderId)}`,
      {
        method: "PATCH",
        body: { action: "toggle_pause" },
      }
    );

    revalidatePath("/dashboard/money/reminders");
    return {
      success: true,
      reminder: serializeDoc(res.reminder) as SerializedFinancialReminder,
    };
  } catch (error: unknown) {
    const err = error as Error;
    return {
      success: false,
      error: err.message,
      reminder: null as unknown as SerializedFinancialReminder,
    };
  }
}

// 7. UPDATE FINANCIAL REMINDER
export async function updateFinancialReminder(
  reminderId: string,
  rawInput: Record<string, unknown>
): Promise<FinancialReminderActionResult> {
  try {
    const res = await backendFetch<{ success: boolean; reminder: unknown }>(
      `/api/finance/reminders/${encodeURIComponent(reminderId)}`,
      {
        method: "PATCH",
        body: rawInput,
      }
    );

    revalidatePath("/dashboard/money/reminders");
    return {
      success: true,
      reminder: serializeDoc(res.reminder) as SerializedFinancialReminder,
    };
  } catch (error: unknown) {
    const err = error as Error;
    return {
      success: false,
      error: err.message,
      reminder: null as unknown as SerializedFinancialReminder,
    };
  }
}

// 8. DELETE FINANCIAL REMINDER
export async function deleteFinancialReminder(reminderId: string) {
  try {
    await backendFetch<{ success: boolean }>(
      `/api/finance/reminders/${encodeURIComponent(reminderId)}`,
      { method: "DELETE" }
    );

    revalidatePath("/dashboard/money/reminders");
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return {
      success: false,
      error: err.message,
      reminder: null as unknown as SerializedFinancialReminder,
    };
  }
}

// 9. EVENT-BASED BUDGET & BALANCE THRESHOLD CHECKS (handled natively by Rust finance routes)
export async function checkAccountLowBalance(
  _userId: string,
  _accountId: string,
  _currentBalance: number
) {
  return;
}
