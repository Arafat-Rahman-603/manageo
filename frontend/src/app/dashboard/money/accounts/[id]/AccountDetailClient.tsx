"use client";

import { useState, useTransition, useMemo } from "react";
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpRight,
  ArrowDownRight,
  Trash2,
  TrendingUp,
  TrendingDown,
  Receipt,
  Briefcase,
  RefreshCw,
  Wallet,
  Landmark,
  PiggyBank,
  Smartphone,
  CreditCard,
  type LucideIcon,
} from "lucide-react";
import { formatDate } from "@/lib/utils";
import Link from "next/link";
import { deleteTransaction } from "@/actions/transaction.actions";
import { useRouter } from "next/navigation";
import {
  classifyInvestmentTxKind,
  computeAccountAnalytics,
  formatMoney,
  toSafeNumber,
  type AnalyticsAccount,
  type AnalyticsTransaction,
} from "@/lib/money-analytics";
import { AccountPerformanceChart } from "@/components/money/MoneyCharts";
import { getAccountTypeMeta, type EntryModeMeta } from "@/lib/account-types";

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

const MODE_TONE: Record<EntryModeMeta["tone"], string> = {
  positive: "bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/25",
  negative: "bg-rose-500/15 text-rose-500 hover:bg-rose-500/25",
  invest: "bg-indigo-500/15 text-indigo-400 hover:bg-indigo-500/25",
  warning: "bg-amber-500/15 text-amber-500 hover:bg-amber-500/25",
  neutral: "bg-surface-container-high text-on-surface hover:bg-surface-container-highest",
};

export default function AccountDetailClient({
  account,
  transactions: initialTransactions,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  account: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transactions: any[];
}) {
  const router = useRouter();
  const [transactions, setTransactions] = useState(initialTransactions);
  const [pending, startTransition] = useTransition();

  const analytics = useMemo(
    () =>
      computeAccountAnalytics({
        account: {
          _id: account._id,
          name: account.name,
          type: account.type,
          currency: account.currency || "BDT",
          balance: toSafeNumber(account.balance?.$numberDecimal || account.balance),
        } as AnalyticsAccount,
        transactions: transactions as AnalyticsTransaction[],
      }),
    [account, transactions]
  );

  const typeMeta = getAccountTypeMeta(account.type);
  const isInvestment = analytics.mode === "investment";
  const isCredit = typeMeta.bucket === "credit";
  const balance = analytics.currentBalance;
  const displayBalance = isCredit ? Math.max(0, -balance) : balance;
  const incomeLabel = typeMeta.modes.find((m) => m.kind === "income")?.label || "Income";
  const expenseLabel = typeMeta.modes.find((m) => m.kind === "expense")?.label || "Expense";
  const TypeIcon = TYPE_ICONS[account.type] || Wallet;
  const cur = analytics.currency;

  const handleDeleteTransaction = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm("Delete this transaction?")) return;
    setTransactions((prev) => prev.filter((t) => t._id !== id));
    startTransition(async () => {
      const res = await deleteTransaction(id);
      if (!res.success) {
        alert(res.error);
        setTransactions(initialTransactions);
      } else router.refresh();
    });
  };

  const metricsGrid = isInvestment
    ? [
        { label: "Capital invested", val: formatMoney(analytics.capitalInvested, cur), cls: "text-indigo-400" },
        { label: "Profit earned", val: `+${formatMoney(analytics.returnsEarned, cur)}`, cls: "text-emerald-500" },
        { label: "Loss & fees", val: `−${formatMoney(analytics.lossesAndFees, cur)}`, cls: "text-rose-500" },
        { label: "Withdrawn", val: formatMoney(analytics.withdrawals, cur), cls: "text-amber-500" },
      ]
    : isCredit
    ? [
        { label: "Charges", val: formatMoney(analytics.totalExpense, cur), cls: "text-rose-500" },
        { label: "Payments & refunds", val: formatMoney(analytics.totalIncome, cur), cls: "text-emerald-500" },
        {
          label: "Transfers",
          val: `${analytics.transferInCount} in · ${analytics.transferOutCount} out`,
          cls: "text-on-surface",
        },
      ]
    : [
        { label: typeMeta.inLabel, val: `+${formatMoney(analytics.totalIncome, cur)}`, cls: "text-emerald-500" },
        { label: typeMeta.outLabel, val: `−${formatMoney(analytics.totalExpense, cur)}`, cls: "text-rose-500" },
        {
          label: "Transfers",
          val: `${analytics.transferInCount} in · ${analytics.transferOutCount} out`,
          cls: "text-on-surface",
        },
      ];

  const headlineBadge = isInvestment
    ? {
        text: `${analytics.netReturn >= 0 ? "+" : ""}${formatMoney(analytics.netReturn, cur)} net P&L · ${
          analytics.roiPercent >= 0 ? "+" : ""
        }${analytics.roiPercent}% ROI`,
        positive: analytics.netReturn >= 0,
      }
    : isCredit
    ? { text: displayBalance > 0 ? "Payment due" : "Fully paid", positive: displayBalance === 0 }
    : {
        text: `Net flow ${analytics.netFlow >= 0 ? "+" : ""}${formatMoney(analytics.netFlow, cur)}`,
        positive: analytics.netFlow >= 0,
      };

  return (
    <div className={`flex flex-col w-full gap-6 pb-10 text-on-surface ${pending ? "opacity-80" : ""}`}>
      {/* Header */}
      <header className="flex items-center gap-3 pt-1 min-w-0">
        <Link
          href="/dashboard/money"
          aria-label="Back to Money & Investments"
          className="w-10 h-10 rounded-full grid place-items-center bg-surface-container-high hover:bg-surface-variant transition-colors shrink-0"
        >
          <ArrowLeft className="w-[18px] h-[18px] text-on-surface-variant" />
        </Link>
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-stitch-primary">{typeMeta.label} account</p>
          <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-on-surface truncate">{account.name}</h1>
        </div>
      </header>

      {/* Hero */}
      <section className="money-rise money-mesh relative overflow-hidden rounded-3xl p-5 sm:p-7 shadow-xl border border-surface-container-high space-y-5">
        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <span
              className={`grid place-items-center w-12 h-12 rounded-2xl shrink-0 ${
                isInvestment
                  ? "bg-indigo-500/15 text-indigo-400"
                  : isCredit
                  ? "bg-amber-500/15 text-amber-500"
                  : "bg-emerald-500/15 text-emerald-500"
              }`}
            >
              <TypeIcon className="w-6 h-6" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="text-xs font-medium uppercase tracking-wider text-on-surface-variant">{typeMeta.balanceLabel}</h2>
              <p
                className={`font-extrabold tracking-tight tabular-nums text-[clamp(1.9rem,6vw,2.9rem)] leading-tight ${
                  isCredit
                    ? displayBalance > 0
                      ? "text-amber-500"
                      : "text-on-surface"
                    : balance < 0
                    ? "text-rose-500"
                    : "text-on-surface"
                }`}
              >
                {formatMoney(displayBalance, cur)}
              </p>
            </div>
          </div>
          <span
            className={`self-start sm:self-center text-xs font-bold px-3 py-1.5 rounded-full tabular-nums ${
              headlineBadge.positive ? "bg-emerald-500/15 text-emerald-500" : "bg-rose-500/15 text-rose-500"
            }`}
          >
            {headlineBadge.text}
          </span>
        </div>

        <div className={`relative grid gap-3 ${metricsGrid.length === 4 ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-1 sm:grid-cols-3"}`}>
          {metricsGrid.map((m, i) => (
            <div
              key={m.label}
              style={{ "--i": i } as React.CSSProperties}
              className="money-rise p-3.5 rounded-2xl bg-surface-container/75 backdrop-blur border border-surface-container-high"
            >
              <p className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">{m.label}</p>
              <p className={`text-base font-bold tabular-nums mt-0.5 truncate ${m.cls}`}>{m.val}</p>
            </div>
          ))}
        </div>

        {/* Type-specific quick actions */}
        <nav aria-label={`Record ${typeMeta.label} activity`} className="relative">
          <p className="mb-2 text-[11px] font-semibold text-on-surface-variant">Record activity</p>
          <ul className="flex flex-wrap gap-2">
            {typeMeta.modes.map((m) => {
              const Icon = MODE_ICONS[m.id] || MODE_ICONS[m.kind] || ArrowUpRight;
              return (
                <li key={m.id}>
                  <Link
                    href={`/dashboard/money/transactions/new?accountId=${account._id}&mode=${m.id}`}
                    title={m.hint}
                    className={`inline-flex items-center gap-1.5 min-h-10 px-3.5 rounded-xl text-xs font-semibold transition-colors ${MODE_TONE[m.tone]}`}
                  >
                    <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                    {m.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </section>

      {/* Graphs */}
      <AccountPerformanceChart accountName={account.name} analytics={analytics} />

      {/* Ledger */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-sm font-bold text-on-surface">{isInvestment ? "Investment ledger" : "Transaction history"}</h2>
          <span className="text-xs font-medium text-on-surface-variant">{transactions.length} entries</span>
        </div>

        {transactions.length === 0 ? (
          <div className="py-12 text-center rounded-2xl bg-surface-container/40 border border-dashed border-surface-container-high">
            <span className="mx-auto mb-3 grid place-items-center w-12 h-12 rounded-2xl bg-stitch-primary/10 text-stitch-primary">
              <Receipt className="w-6 h-6" aria-hidden="true" />
            </span>
            <p className="text-sm font-medium text-on-surface">No entries in this account yet</p>
            <p className="text-xs text-on-surface-variant mt-1">Use the actions above to record your first activity.</p>
          </div>
        ) : (
          <ul className="rounded-2xl border border-surface-container-high bg-surface-container/60 divide-y divide-surface-container-high overflow-hidden">
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            {transactions.map((t: any) => {
              const amount = toSafeNumber(
                typeof t.amount === "object" && t.amount?.$numberDecimal ? t.amount.$numberDecimal : t.amount
              );
              const tags: string[] = Array.isArray(t.tags) ? t.tags : [];

              let sign = "−";
              let badge = expenseLabel;
              let colorClass = "text-rose-500";
              let tone = "bg-rose-500/15 text-rose-500";
              let Icon: LucideIcon = ArrowDownRight;

              if (t.type === "transfer") {
                const isIncoming = (t.description || "").startsWith("Transfer from:");
                sign = isIncoming ? "+" : "−";
                badge = isIncoming ? "Transfer in" : "Transfer out";
                colorClass = "text-on-surface";
                tone = "bg-surface-container-high text-on-surface-variant";
                Icon = ArrowLeftRight;
              } else if (isInvestment) {
                const kind = classifyInvestmentTxKind(t as AnalyticsTransaction);
                if (kind === "return") {
                  sign = "+";
                  badge = tags.includes("revaluation") ? "Value gain" : "Profit";
                  colorClass = "text-emerald-500";
                  tone = "bg-emerald-500/15 text-emerald-500";
                  Icon = TrendingUp;
                } else if (kind === "deposit") {
                  sign = "+";
                  badge = "Invested";
                  colorClass = "text-indigo-400";
                  tone = "bg-indigo-500/15 text-indigo-400";
                  Icon = Briefcase;
                } else if (kind === "loss") {
                  badge = tags.includes("revaluation") ? "Value loss" : "Loss / Fee";
                  Icon = TrendingDown;
                } else {
                  badge = "Withdrawal";
                  colorClass = "text-amber-500";
                  tone = "bg-amber-500/15 text-amber-500";
                }
              } else if (t.type === "income") {
                sign = "+";
                badge = tags.includes("interest") ? "Interest" : incomeLabel;
                colorClass = "text-emerald-500";
                tone = "bg-emerald-500/15 text-emerald-500";
                Icon = ArrowUpRight;
              }

              return (
                <li
                  key={t._id}
                  className="group flex items-center justify-between gap-3 px-3.5 py-3 sm:px-4 hover:bg-surface-container-high/50 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className={`grid place-items-center w-10 h-10 rounded-xl shrink-0 ${tone}`}>
                      <Icon className="w-[18px] h-[18px]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-on-surface truncate">{t.description}</p>
                      <p className="text-[11px] text-on-surface-variant flex items-center gap-1.5">
                        <span className={`px-1.5 py-px rounded font-medium ${tone}`}>{badge}</span>
                        <span>{formatDate(new Date(t.date))}</span>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className={`text-sm font-bold tabular-nums ${colorClass}`}>
                      {sign}
                      {formatMoney(amount, t.currency || account.currency)}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteTransaction(t._id, e)}
                      aria-label={`Delete ${t.description}`}
                      className="grid place-items-center w-8 h-8 rounded-lg text-on-surface-variant hover:text-error hover:bg-error/10 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
