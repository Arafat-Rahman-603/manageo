"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { backendFetch } from "@/lib/backend-client";

const createAccountSchema = z.object({
  name: z.string().trim().min(1, "Account name is required").max(120),
  type: z.enum(["cash", "checking", "savings", "mobile", "credit", "investment"]),
  currency: z.string().trim().min(1).max(10).optional(),
  balance: z.number().finite(),
});

interface AccountDoc {
  balance?: string | number | { $numberDecimal?: string } | { toString(): string };
  [key: string]: unknown;
}

const serializeDoc = (doc: unknown) => {
  const obj = JSON.parse(JSON.stringify(doc)) as AccountDoc;
  if (obj.balance && typeof obj.balance === "object" && "$numberDecimal" in obj.balance) {
    obj.balance = (obj.balance as { $numberDecimal: string }).$numberDecimal;
  }
  return obj;
};

export async function createAccount(data: {
  name: string;
  type: string;
  currency?: string;
  balance: number;
}) {
  try {
    const validated = createAccountSchema.parse(data);
    const res = await backendFetch<{ success: boolean; account: unknown }>(
      "/api/finance/accounts",
      {
        method: "POST",
        body: {
          name: validated.name,
          type: validated.type,
          currency: validated.currency || "BDT",
          balance: validated.balance,
        },
      }
    );

    revalidatePath("/dashboard/money");
    return { success: true, account: serializeDoc(res.account) };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message || "Failed to create account" };
  }
}

export async function getAccounts() {
  try {
    const res = await backendFetch<{ success?: boolean; accounts?: unknown[] }>(
      "/api/finance/accounts"
    );
    return { accounts: (res.accounts || []).map(serializeDoc) };
  } catch {
    return { accounts: [] };
  }
}

export async function getAccountById(id: string) {
  try {
    const res = await backendFetch<{ success?: boolean; account?: unknown }>(
      `/api/finance/accounts/${encodeURIComponent(id)}`
    );
    if (!res.account) return { account: null };
    return { account: serializeDoc(res.account) };
  } catch {
    return { account: null };
  }
}

export async function deleteAccount(accountId: string) {
  try {
    await backendFetch<{ success: boolean }>(
      `/api/finance/accounts/${encodeURIComponent(accountId)}`,
      { method: "DELETE" }
    );

    revalidatePath("/dashboard/money");
    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message || "Failed to delete account" };
  }
}
