/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createTransaction, revalueInvestmentAccount } from "@/actions/transaction.actions";
import {
  ArrowDownRight,
  ArrowUpRight,
  ArrowLeftRight,
  Briefcase,
  Check,
  Loader2,
  Paperclip,
  TrendingUp,
  TrendingDown,
  RefreshCw,
  Wallet,
  Landmark,
  PiggyBank,
  Smartphone,
  CreditCard,
  type LucideIcon,
} from "lucide-react";
import { AttachmentUpload } from "@/components/ui/AttachmentUpload";
import { formatMoney, getCurrencySymbol, toSafeNumber } from "@/lib/money-analytics";
import { getAccountTypeMeta, type EntryModeMeta } from "@/lib/account-types";
import { toCents, toDecimal } from "@/lib/finance";

const TYPE_ICONS: Record<string, LucideIcon> = {
  cash: Wallet,
  checking: Landmark,
  savings: PiggyBank,
  mobile: Smartphone,
  credit: CreditCard,
  investment: Briefcase,
};

const MODE_ICONS: Record<string, LucideIcon> = {
  expense: ArrowDownRight,
  income: ArrowUpRight,
  interest: TrendingUp,
  transfer: ArrowLeftRight,
  deposit: Briefcase,
  return: TrendingUp,
  loss: TrendingDown,
  withdraw: ArrowDownRight,
  revalue: RefreshCw,
};

const TONE_CLASSES: Record<EntryModeMeta["tone"], string> = {
  positive: "has-[:checked]:border-emerald-500 has-[:checked]:bg-emerald-500/10 has-[:checked]:text-emerald-500",
  negative: "has-[:checked]:border-rose-500 has-[:checked]:bg-rose-500/10 has-[:checked]:text-rose-500",
  invest: "has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-500/10 has-[:checked]:text-indigo-400",
  warning: "has-[:checked]:border-amber-500 has-[:checked]:bg-amber-500/10 has-[:checked]:text-amber-500",
  neutral: "has-[:checked]:border-stitch-primary has-[:checked]:bg-stitch-primary/10 has-[:checked]:text-stitch-primary",
};

function resolveInitialMode(modes: EntryModeMeta[], initialMode?: string) {
  if (initialMode && modes.some((m) => m.id === initialMode)) return initialMode;
  return modes[0]?.id || "expense";
}

export default function NewTransactionForm({
  accounts,
  initialAccountId,
  initialMode,
}: {
  accounts: any[];
  initialAccountId?: string;
  initialMode?: string;
}) {
  const router = useRouter();
  const uid = useId();
  const defaultAccountId =
    initialAccountId && accounts.some((a) => a._id === initialAccountId)
      ? initialAccountId
      : accounts[0]?._id || "";

  const [selectedAccountId, setSelectedAccountId] = useState(defaultAccountId);
  const selectedAccount = accounts.find((a) => a._id === selectedAccountId);
  const meta = getAccountTypeMeta(selectedAccount?.type);
  const modes = meta.modes.filter((m) => m.kind !== "transfer" || accounts.length > 1);

  const [modeId, setModeId] = useState(() => resolveInitialMode(modes, initialMode));
  const [toAccountId, setToAccountId] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [attachments, setAttachments] = useState<any[]>([]);

  // If the account type changes, fall back to that type's first mode (derived, no effect needed)
  const mode = modes.find((m) => m.id === modeId) || modes[0];
  const currencySymbol = getCurrencySymbol(selectedAccount?.currency);
  const currentBalance = toSafeNumber(selectedAccount?.balance?.$numberDecimal ?? selectedAccount?.balance);
  const isRevalue = mode?.kind === "revalue";
  const isTransfer = mode?.kind === "transfer";

  const revalueDiff = (() => {
    const v = parseFloat(amountInput);
    if (!isRevalue || !Number.isFinite(v)) return null;
    return toDecimal(toCents(v) - toCents(currentBalance));
  })();

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");

    const formData = new FormData(e.currentTarget);
    const amount = parseFloat(amountInput);
    const date = formData.get("date") as string;
    const description = ((formData.get("description") as string) || "").trim();

    if (!selectedAccountId || !mode) {
      setError("Please select an account");
      return;
    }

    setLoading(true);

    if (isRevalue) {
      if (!Number.isFinite(amount) || amount < 0) {
        setError("Enter the current total value (0 or more)");
        setLoading(false);
        return;
      }
      const res = await revalueInvestmentAccount({
        accountId: selectedAccountId,
        newValue: amount,
        date,
        note: description || undefined,
      });
      if (!res.success) {
        setError(res.error || "Failed to update value");
        setLoading(false);
        return;
      }
    } else {
      if (!Number.isFinite(amount) || amount <= 0) {
        setError("Please enter an amount greater than 0");
        setLoading(false);
        return;
      }
      if (!description) {
        setError("Please add a short description");
        setLoading(false);
        return;
      }
      if (isTransfer && (!toAccountId || toAccountId === selectedAccountId)) {
        setError("Choose a different destination account");
        setLoading(false);
        return;
      }

      const res = await createTransaction({
        amount,
        currency: selectedAccount?.currency || "BDT",
        date,
        accountId: selectedAccountId,
        toAccountId: isTransfer ? toAccountId : undefined,
        description,
        type: mode.kind as "income" | "expense" | "transfer",
        ...(mode.investmentAction ? { investmentAction: mode.investmentAction } : {}),
        ...(mode.id === "interest" ? { tags: ["interest"] } : {}),
        attachments: attachments.length > 0 ? attachments : undefined,
      });
      if (!res.success) {
        setError(res.error || "Failed to record entry");
        setLoading(false);
        return;
      }
    }

    setLoading(false);
    router.refresh();
    router.push(
      initialAccountId ? `/dashboard/money/accounts/${initialAccountId}` : "/dashboard/money"
    );
  };

  const today = new Date().toISOString().split("T")[0];
  const inputCls =
    "w-full h-12 px-3.5 rounded-xl bg-surface-container-high/60 text-on-surface placeholder:text-on-surface-variant/50 text-sm border border-transparent focus:border-stitch-primary focus:bg-surface-container-high focus:outline-none transition-colors";

  if (accounts.length === 0) {
    return (
      <div className="py-8 text-center space-y-2">
        <p className="text-sm text-on-surface">You need an account before recording entries.</p>
        <Link href="/dashboard/money/accounts/new" className="text-sm font-semibold text-stitch-primary underline">
          Add your first account
        </Link>
      </div>
    );
  }

  const AccIcon = TYPE_ICONS[selectedAccount?.type] || Wallet;

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5" noValidate>
      {error && (
        <div role="alert" className="p-3 text-sm font-medium text-rose-500 bg-rose-500/10 border border-rose-500/20 rounded-xl text-center">
          {error}
        </div>
      )}

      {/* 1. Account */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${uid}-account`} className="text-xs font-semibold text-on-surface-variant">
          {isTransfer ? "From account" : "Account"}
        </label>
        <select
          id={`${uid}-account`}
          name="accountId"
          required
          value={selectedAccountId}
          onChange={(e) => setSelectedAccountId(e.target.value)}
          className={inputCls}
        >
          {accounts.map((acc: any) => (
            <option key={acc._id} value={acc._id}>
              {acc.name} — {getAccountTypeMeta(acc.type).label}
            </option>
          ))}
        </select>

        {selectedAccount && (
          <div className="mt-1 flex items-center gap-3 rounded-xl border border-surface-container-high bg-surface-container-low/70 px-3 py-2.5">
            <span className="grid place-items-center w-9 h-9 rounded-lg bg-stitch-primary/10 text-stitch-primary shrink-0">
              <AccIcon className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] text-on-surface-variant">{meta.balanceLabel}</p>
              <p className="text-sm font-bold tabular-nums text-on-surface">
                {meta.openingIsLiability
                  ? formatMoney(Math.max(0, -currentBalance), selectedAccount.currency)
                  : formatMoney(currentBalance, selectedAccount.currency)}
              </p>
            </div>
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-surface-container-high text-on-surface-variant">
              {meta.label}
            </span>
          </div>
        )}
      </div>

      {/* 2. Entry type — adapts per account type */}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-xs font-semibold text-on-surface-variant">
          What happened?
          {meta.bucket === "investment" && (
            <span className="ml-2 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-400">
              Tracked as investment — not household income/expense
            </span>
          )}
        </legend>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {modes.map((m) => {
            const Icon = MODE_ICONS[m.id] || MODE_ICONS[m.kind] || ArrowUpRight;
            return (
              <label
                key={m.id}
                className={`relative cursor-pointer rounded-xl border-2 border-surface-container-high bg-surface-container/60 p-3 text-on-surface-variant transition-colors hover:text-on-surface has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-stitch-primary has-[:focus-visible]:outline-offset-2 ${TONE_CLASSES[m.tone]}`}
              >
                <input
                  type="radio"
                  name="entry-mode"
                  value={m.id}
                  checked={mode?.id === m.id}
                  onChange={() => setModeId(m.id)}
                  className="sr-only"
                />
                <span className="flex items-center gap-1.5 text-sm font-semibold">
                  <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                  {m.label}
                  {mode?.id === m.id && <Check className="w-3.5 h-3.5 ml-auto" aria-hidden="true" />}
                </span>
                <span className="mt-1 block text-[10px] leading-snug text-on-surface-variant">{m.hint}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {/* 3. Destination for transfers */}
      {isTransfer && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${uid}-to`} className="text-xs font-semibold text-on-surface-variant">
            To account
          </label>
          <select
            id={`${uid}-to`}
            value={toAccountId}
            onChange={(e) => setToAccountId(e.target.value)}
            required
            className={inputCls}
          >
            <option value="">Select destination…</option>
            {accounts
              .filter((acc) => acc._id !== selectedAccountId)
              .map((acc: any) => (
                <option key={acc._id} value={acc._id}>
                  {acc.name} — {getAccountTypeMeta(acc.type).label}
                </option>
              ))}
          </select>
        </div>
      )}

      {/* 4. Amount (or new total value) */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${uid}-amount`} className="text-xs font-semibold text-on-surface-variant">
          {isRevalue ? `Today's total value (${selectedAccount?.currency || "BDT"})` : `Amount (${selectedAccount?.currency || "BDT"})`}
        </label>
        <div className="relative">
          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-on-surface-variant font-semibold text-base" aria-hidden="true">
            {currencySymbol}
          </span>
          <input
            id={`${uid}-amount`}
            name="amount"
            type="number"
            step="0.01"
            min={isRevalue ? "0" : "0.01"}
            inputMode="decimal"
            required
            value={amountInput}
            onChange={(e) => setAmountInput(e.target.value)}
            placeholder="0.00"
            aria-describedby={isRevalue ? `${uid}-revalue-hint` : undefined}
            className={`${inputCls} h-14 pl-10 text-lg font-bold tabular-nums`}
          />
        </div>
        {isRevalue && (
          <div id={`${uid}-revalue-hint`} aria-live="polite" className="text-xs">
            {revalueDiff === null ? (
              <span className="text-on-surface-variant">
                Last recorded value: {formatMoney(currentBalance, selectedAccount?.currency)}
              </span>
            ) : revalueDiff === 0 ? (
              <span className="text-on-surface-variant">No change from the last recorded value.</span>
            ) : revalueDiff > 0 ? (
              <span className="font-semibold text-emerald-500">
                Profit of {formatMoney(revalueDiff, selectedAccount?.currency)} will be recorded
              </span>
            ) : (
              <span className="font-semibold text-rose-500">
                Loss of {formatMoney(Math.abs(revalueDiff), selectedAccount?.currency)} will be recorded
              </span>
            )}
          </div>
        )}
      </div>

      {/* 5. Description */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${uid}-desc`} className="text-xs font-semibold text-on-surface-variant">
          {isRevalue ? "Note (optional)" : "Description"}
        </label>
        <input
          id={`${uid}-desc`}
          name="description"
          type="text"
          required={!isRevalue}
          placeholder={mode?.placeholder}
          className={inputCls}
        />
      </div>

      {/* 6. Date */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${uid}-date`} className="text-xs font-semibold text-on-surface-variant">
          Date
        </label>
        <input id={`${uid}-date`} name="date" type="date" required defaultValue={today} className={inputCls} />
      </div>

      {/* 7. Attachments */}
      {!isTransfer && !isRevalue && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold text-on-surface-variant flex items-center gap-1.5">
            <Paperclip className="w-3.5 h-3.5" aria-hidden="true" /> Attachments (receipts, statements)
          </span>
          <AttachmentUpload
            multiple
            folder="manageo/receipts"
            attachments={attachments}
            onChange={setAttachments}
            label="Upload receipt or document"
          />
        </div>
      )}

      <button
        type="submit"
        disabled={loading}
        className="w-full h-12 rounded-xl bg-stitch-primary text-on-primary font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-stitch-primary/20 hover:brightness-110 disabled:opacity-60 transition"
      >
        {loading ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Saving…
          </>
        ) : (
          mode?.submitLabel || "Save"
        )}
      </button>
    </form>
  );
}
