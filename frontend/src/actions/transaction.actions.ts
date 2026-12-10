"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { backendFetch } from "@/lib/backend-client";

const createTransactionSchema = z.object({
  amount: z.number().positive("Amount must be positive"),
  currency: z.string().optional(),
  date: z.string().min(1, "Date is required"),
  accountId: z.string().min(1, "Account is required"),
  categoryId: z.string().optional(),
  description: z.string().min(1, "Description is required"),
  type: z.enum(["income", "expense", "transfer"]),
  investmentAction: z.enum(["deposit", "return", "withdraw", "loss"]).optional(),
  toAccountId: z.string().optional(),
  tags: z.array(z.string()).optional(),
  receiptUrl: z.string().optional(),
  receiptPublicId: z.string().optional(),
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

const revalueInvestmentSchema = z.object({
  accountId: z.string().min(1, "Account is required"),
  newValue: z.number().min(0, "Current value cannot be negative"),
  date: z.string().min(1, "Date is required"),
  note: z.string().max(300).optional(),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const serializeDoc = (doc: any) => {
  const obj = JSON.parse(JSON.stringify(doc));
  if (obj?.amount && obj.amount.$numberDecimal) {
    obj.amount = obj.amount.$numberDecimal;
  }
  return obj;
};

export async function createTransaction(data: {
  amount: number;
  currency?: string;
  date: string;
  accountId: string;
  categoryId?: string;
  description: string;
  type: "income" | "expense" | "transfer";
  investmentAction?: "deposit" | "return" | "withdraw" | "loss";
  toAccountId?: string;
  tags?: string[];
  receiptUrl?: string;
  receiptPublicId?: string;
  attachments?: {
    url: string;
    publicId: string;
    resourceType?: string;
    originalFilename?: string;
  }[];
}) {
  try {
    const validated = createTransactionSchema.parse(data);
    const res = await backendFetch<{ success: boolean; transaction: unknown }>(
      "/api/finance/transactions",
      {
        method: "POST",
        body: validated,
      }
    );

    revalidatePath("/dashboard/money");
    revalidatePath(`/dashboard/money/accounts/${validated.accountId}`);
    if (validated.type === "transfer" && validated.toAccountId) {
      revalidatePath(`/dashboard/money/accounts/${validated.toAccountId}`);
    }
    revalidatePath("/dashboard");

    return { success: true, transaction: serializeDoc(res.transaction) };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message || "Failed to create transaction" };
  }
}

/**
 * Mark an investment account to its current market value.
 * The difference vs. the stored balance is recorded as a Profit (return)
 * or Loss entry so the account history and ROI stay accurate.
 */
export async function revalueInvestmentAccount(data: {
  accountId: string;
  newValue: number;
  date: string;
  note?: string;
}) {
  try {
    const validated = revalueInvestmentSchema.parse(data);
    const res = await backendFetch<{
      success: boolean;
      unchanged?: boolean;
      difference?: number;
      transaction?: unknown;
    }>("/api/finance/transactions", {
      method: "POST",
      body: {
        type: "revalue",
        accountId: validated.accountId,
        newValue: validated.newValue,
        date: validated.date,
        description: validated.note?.trim() || undefined,
      },
    });

    if (res.unchanged) {
      return { success: true, unchanged: true, difference: 0 };
    }

    revalidatePath("/dashboard/money");
    revalidatePath(`/dashboard/money/accounts/${validated.accountId}`);
    revalidatePath("/dashboard");

    return {
      success: true,
      unchanged: false,
      difference: res.difference ?? 0,
      transaction: res.transaction ? serializeDoc(res.transaction) : undefined,
    };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message || "Failed to update market value" };
  }
}

export async function getRecentTransactions(limit = 10) {
  try {
    const safeLimit = limit && limit > 0 && limit <= 200 ? limit : 50;
    const res = await backendFetch<{ success?: boolean; transactions?: unknown[] }>(
      `/api/finance/transactions?limit=${safeLimit}`
    );
    return { transactions: (res.transactions || []).map(serializeDoc) };
  } catch {
    return { transactions: [] };
  }
}

export async function getTransactionsByAccount(accountId: string) {
  try {
    const res = await backendFetch<{ success?: boolean; transactions?: unknown[] }>(
      `/api/finance/transactions?accountId=${encodeURIComponent(accountId)}&limit=500`
    );
    return { transactions: (res.transactions || []).map(serializeDoc) };
  } catch {
    return { transactions: [] };
  }
}

export async function deleteTransaction(transactionId: string) {
  try {
    await backendFetch<{ success: boolean }>(
      `/api/finance/transactions/${encodeURIComponent(transactionId)}`,
      { method: "DELETE" }
    );

    revalidatePath("/dashboard/money");
    revalidatePath("/dashboard");
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message || "Failed to delete transaction" };
  }
}

export async function updateTransactionAttachments(
  transactionId: string,
  attachments: {
    url: string;
    publicId: string;
    resourceType?: string;
    originalFilename?: string;
  }[]
) {
  try {
    const res = await backendFetch<{ success: boolean; transaction: unknown }>(
      `/api/finance/transactions/${encodeURIComponent(transactionId)}`,
      {
        method: "PATCH",
        body: { attachments },
      }
    );

    revalidatePath("/dashboard/money");
    return { success: true, transaction: serializeDoc(res.transaction) };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message || "Failed to update attachments" };
  }
}
