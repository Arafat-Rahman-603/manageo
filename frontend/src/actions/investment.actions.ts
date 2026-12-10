"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { backendFetch } from "@/lib/backend-client";

const ASSET_TYPES = ["Stock", "Bond", "Crypto", "Mutual Fund", "ETF", "Other"] as const;

const CreateInvestmentSchema = z.object({
  assetName: z.string().trim().min(1, "Asset name is required").max(120),
  assetType: z.enum(ASSET_TYPES).default("Stock"),
  quantity: z.number().positive("Quantity must be positive"),
  averageCost: z.number().nonnegative("Unit cost cannot be negative"),
  currentPrice: z.number().nonnegative("Current price cannot be negative").optional(),
  currency: z.string().trim().min(1).max(10).default("BDT"),
  sourceAccountId: z.string().optional(),
  notes: z.string().max(400).optional(),
});

const UpdateInvestmentPriceSchema = z.object({
  investmentId: z.string().min(1),
  currentPrice: z.number().nonnegative("Price cannot be negative"),
});

const RecordInvestmentActivitySchema = z.object({
  investmentId: z.string().min(1),
  type: z.enum(["BUY", "SELL", "DIVIDEND", "FEE"]),
  quantity: z.number().nonnegative().default(1),
  price: z.number().nonnegative(),
  fee: z.number().nonnegative().default(0),
  date: z.string().optional(),
  notes: z.string().max(400).optional(),
  cashAccountId: z.string().optional(),
});

function parseDecimal(val: unknown): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (typeof val === "string") {
    const parsed = parseFloat(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (val && typeof val === "object") {
    if ("$numberDecimal" in val) {
      return parseDecimal((val as { $numberDecimal: unknown }).$numberDecimal);
    }
    if ("toString" in val && typeof val.toString === "function") {
      return parseDecimal(val.toString());
    }
  }
  return 0;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serializeInvestment(doc: any) {
  const plain = JSON.parse(JSON.stringify(doc));
  return {
    ...plain,
    quantity: parseDecimal(plain.quantity),
    averageCost: parseDecimal(plain.averageCost),
    currentPrice: parseDecimal(plain.currentPrice),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serializeInvestmentTx(doc: any) {
  const plain = JSON.parse(JSON.stringify(doc));
  return {
    ...plain,
    quantity: parseDecimal(plain.quantity),
    unitPrice: parseDecimal(plain.unitPrice),
    fees: parseDecimal(plain.fees),
    amount: parseDecimal(plain.amount),
  };
}

export async function getInvestments() {
  try {
    const res = await backendFetch<{
      success?: boolean;
      investments?: unknown[];
      investmentTransactions?: unknown[];
    }>("/api/finance/investments");

    return {
      investments: (res.investments || []).map(serializeInvestment),
      investmentTransactions: (res.investmentTransactions || []).map(serializeInvestmentTx),
    };
  } catch {
    return { investments: [], investmentTransactions: [] };
  }
}

export async function createInvestment(input: z.infer<typeof CreateInvestmentSchema>) {
  try {
    const parsed = CreateInvestmentSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message || "Invalid investment input",
      };
    }

    const res = await backendFetch<{ success: boolean; investment: unknown }>(
      "/api/finance/investments",
      {
        method: "POST",
        body: parsed.data,
      }
    );

    revalidatePath("/dashboard/money");
    revalidatePath("/dashboard");
    return { success: true, investment: serializeInvestment(res.investment) };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to add holding",
    };
  }
}

export async function updateInvestmentPrice(
  input: z.infer<typeof UpdateInvestmentPriceSchema>
) {
  try {
    const parsed = UpdateInvestmentPriceSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: "Invalid price update input" };
    }

    const res = await backendFetch<{ success: boolean; investment: unknown }>(
      `/api/finance/investments/${encodeURIComponent(parsed.data.investmentId)}`,
      {
        method: "PATCH",
        body: { currentPrice: parsed.data.currentPrice },
      }
    );

    revalidatePath("/dashboard/money");
    revalidatePath("/dashboard");
    return { success: true, investment: serializeInvestment(res.investment) };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to update price",
    };
  }
}

export async function recordInvestmentActivity(
  input: z.infer<typeof RecordInvestmentActivitySchema>
) {
  try {
    const parsed = RecordInvestmentActivitySchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error?.issues?.[0]?.message || "Invalid investment activity payload",
      };
    }

    const { investmentId, ...body } = parsed.data;
    const res = await backendFetch<{
      success: boolean;
      investment: unknown;
      transaction: unknown;
    }>(`/api/finance/investments/${encodeURIComponent(investmentId)}/transactions`, {
      method: "POST",
      body,
    });

    revalidatePath("/dashboard/money");
    revalidatePath("/dashboard");
    return {
      success: true,
      investment: serializeInvestment(res.investment),
      transaction: serializeInvestmentTx(res.transaction),
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to record investment activity",
    };
  }
}

export async function deleteInvestment(investmentId: string) {
  try {
    if (!investmentId?.trim()) {
      return { success: false, error: "Invalid holding ID" };
    }

    await backendFetch<{ success: boolean }>(
      `/api/finance/investments/${encodeURIComponent(investmentId)}`,
      { method: "DELETE" }
    );

    revalidatePath("/dashboard/money");
    revalidatePath("/dashboard");
    return { success: true };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to delete holding",
    };
  }
}
