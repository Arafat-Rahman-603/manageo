"use server";

import { backendFetch } from "@/lib/backend-client";

export async function createInvoice(data: {
  transactionId?: string;
  clientName: string;
  clientEmail?: string;
  clientAddress?: string;
  items: { description: string; quantity: number; unitPrice: number }[];
  taxRate?: number;
  discountAmount?: number;
  currency?: string;
  notes?: string;
}) {
  const res = await backendFetch<{ success: boolean; invoice: unknown }>(
    "/api/invoices",
    {
      method: "POST",
      body: data,
    }
  );
  return { success: true, invoice: res.invoice };
}

export async function getInvoices() {
  const res = await backendFetch<{ success?: boolean; invoices?: unknown[] }>(
    "/api/invoices"
  );
  return res.invoices || [];
}

export async function getInvoiceByNumber(invoiceNumber: string) {
  const res = await backendFetch<{ success?: boolean; invoice?: unknown }>(
    `/api/invoices/${encodeURIComponent(invoiceNumber)}`
  );
  if (!res.invoice) {
    throw new Error("Invoice not found");
  }
  return res.invoice;
}

export async function issueInvoice(id: string) {
  await backendFetch<{ success: boolean; invoice?: unknown }>(
    `/api/invoices/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: { action: "issue" },
    }
  );
  return { success: true };
}

export async function voidInvoice(id: string) {
  await backendFetch<{ success: boolean; invoice?: unknown }>(
    `/api/invoices/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: { action: "void" },
    }
  );
  return { success: true };
}
