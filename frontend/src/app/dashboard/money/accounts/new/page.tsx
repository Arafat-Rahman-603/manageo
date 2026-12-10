"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { createAccount } from "@/actions/account.actions";
import Link from "next/link";
import {
  ArrowLeft,
  Loader2,
  Check,
  Wallet,
  Landmark,
  PiggyBank,
  Smartphone,
  CreditCard,
  Briefcase,
  type LucideIcon,
} from "lucide-react";
import { getCurrencySymbol } from "@/lib/money-analytics";
import { ACCOUNT_TYPES, ACCOUNT_TYPE_ORDER, type AccountTypeId } from "@/lib/account-types";

const TYPE_ICONS: Record<AccountTypeId, LucideIcon> = {
  cash: Wallet,
  checking: Landmark,
  savings: PiggyBank,
  mobile: Smartphone,
  credit: CreditCard,
  investment: Briefcase,
};

const NAME_PLACEHOLDERS: Record<AccountTypeId, string> = {
  cash: "e.g. Wallet cash",
  checking: "e.g. City Bank Salary",
  savings: "e.g. DBBL Savings",
  mobile: "e.g. bKash Personal",
  credit: "e.g. EBL Visa Card",
  investment: "e.g. DSE Brokerage, FDR",
};

export default function NewAccountPage() {
  const router = useRouter();
  const uid = useId();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [type, setType] = useState<AccountTypeId>("cash");
  const [currency, setCurrency] = useState("BDT");

  const meta = ACCOUNT_TYPES[type];

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError("");

    const formData = new FormData(e.currentTarget);
    const opening = Math.abs(parseFloat(formData.get("balance") as string) || 0);
    const res = await createAccount({
      name: (formData.get("name") as string) || "",
      type,
      currency,
      // Credit cards store what you owe as a negative balance (a liability)
      balance: meta.openingIsLiability ? -opening : opening,
    });

    if (res.success) {
      router.refresh();
      router.push("/dashboard/money");
    } else {
      setError(res.error || "Failed to create account");
      setLoading(false);
    }
  };

  const inputCls =
    "w-full h-12 px-3.5 rounded-xl bg-surface-container-high/60 text-on-surface placeholder:text-on-surface-variant/50 text-sm border border-transparent focus:border-stitch-primary focus:bg-surface-container-high focus:outline-none transition-colors";

  return (
    <div className="w-full max-w-2xl mx-auto space-y-5 pb-8">
      <div className="flex items-center gap-3">
        <Link
          href="/dashboard/money"
          aria-label="Back to Money & Investments"
          className="w-10 h-10 grid place-items-center rounded-full text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high/60 transition-colors"
        >
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div>
          <p className="text-xs font-semibold tracking-[0.18em] uppercase text-stitch-primary">Money</p>
          <h1 className="text-2xl font-extrabold tracking-tight text-on-surface">Add new account</h1>
        </div>
      </div>

      <form
        onSubmit={handleSubmit}
        className="rounded-3xl bg-surface-container/70 border border-surface-container-high p-5 sm:p-6 shadow-lg flex flex-col gap-6"
      >
        {error && (
          <div role="alert" className="p-3 text-sm font-medium text-rose-500 bg-rose-500/10 border border-rose-500/20 rounded-xl text-center">
            {error}
          </div>
        )}

        {/* Account type cards */}
        <fieldset>
          <legend className="mb-3 text-xs font-semibold text-on-surface-variant">Account type</legend>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {ACCOUNT_TYPE_ORDER.map((id) => {
              const t = ACCOUNT_TYPES[id];
              const Icon = TYPE_ICONS[id];
              const tone =
                t.bucket === "investment"
                  ? "has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-500/10"
                  : t.bucket === "credit"
                  ? "has-[:checked]:border-amber-500 has-[:checked]:bg-amber-500/10"
                  : "has-[:checked]:border-emerald-500 has-[:checked]:bg-emerald-500/10";
              return (
                <label
                  key={id}
                  className={`relative cursor-pointer rounded-2xl border-2 border-surface-container-high bg-surface-container-low/60 p-3 transition-colors hover:border-on-surface-variant/40 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-stitch-primary has-[:focus-visible]:outline-offset-2 ${tone}`}
                >
                  <input
                    type="radio"
                    name="type"
                    value={id}
                    checked={type === id}
                    onChange={() => setType(id)}
                    className="sr-only"
                  />
                  <span className="flex items-center justify-between">
                    <Icon className="w-5 h-5 text-on-surface" aria-hidden="true" />
                    {type === id && <Check className="w-4 h-4 text-on-surface" aria-hidden="true" />}
                  </span>
                  <span className="mt-2 block text-sm font-bold text-on-surface">{t.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-on-surface-variant">{t.description}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* What this type tracks */}
        <div className="rounded-2xl border border-surface-container-high bg-surface-container-low/60 p-3.5 text-xs text-on-surface-variant">
          <p className="font-semibold text-on-surface mb-1.5">You&apos;ll record in this account:</p>
          <ul className="flex flex-wrap gap-1.5">
            {meta.modes.map((m) => (
              <li key={m.id} className="px-2 py-1 rounded-lg bg-surface-container text-on-surface">
                {m.label}
              </li>
            ))}
          </ul>
          {meta.bucket === "investment" && (
            <p className="mt-2">
              Investment profit and loss stay inside this account and won&apos;t be counted as household income or expense.
            </p>
          )}
          {meta.bucket === "credit" && (
            <p className="mt-2">Card charges increase what you owe; payments reduce it. The due is subtracted from your net worth.</p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-[1fr_10rem] gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${uid}-name`} className="text-xs font-semibold text-on-surface-variant">
              Account name
            </label>
            <input
              id={`${uid}-name`}
              name="name"
              type="text"
              required
              maxLength={120}
              placeholder={NAME_PLACEHOLDERS[type]}
              className={inputCls}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${uid}-currency`} className="text-xs font-semibold text-on-surface-variant">
              Currency
            </label>
            <select
              id={`${uid}-currency`}
              name="currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className={inputCls}
            >
              <option value="BDT">BDT (৳)</option>
              <option value="USD">USD ($)</option>
              <option value="EUR">EUR (€)</option>
              <option value="GBP">GBP (£)</option>
              <option value="INR">INR (₹)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${uid}-balance`} className="text-xs font-semibold text-on-surface-variant">
            {meta.openingLabel}
          </label>
          <span id={`${uid}-balance-hint`} className="text-[11px] text-on-surface-variant">
            {meta.openingHint}
          </span>
          <div className="relative">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-on-surface-variant font-semibold" aria-hidden="true">
              {getCurrencySymbol(currency)}
            </span>
            <input
              id={`${uid}-balance`}
              name="balance"
              type="number"
              step="0.01"
              min="0"
              inputMode="decimal"
              defaultValue="0"
              aria-describedby={`${uid}-balance-hint`}
              className={`${inputCls} pl-10 font-bold tabular-nums`}
            />
          </div>
        </div>

        <div className="flex gap-3">
          <Link
            href="/dashboard/money"
            className="flex-1 h-12 rounded-xl bg-surface-container-high text-on-surface-variant font-medium text-sm grid place-items-center hover:text-on-surface transition-colors"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={loading}
            className="flex-1 h-12 rounded-xl bg-stitch-primary text-on-primary font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-stitch-primary/20 hover:brightness-110 disabled:opacity-60 transition"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Saving…
              </>
            ) : (
              `Create ${meta.label} account`
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
