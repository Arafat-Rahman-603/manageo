"use client";

import { useState, useTransition, useMemo, useRef, useId } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  ArrowDownRight,
  Receipt,
  PlusCircle,
  Building2,
  TrendingUp,
  TrendingDown,
  Wallet,
  Trash2,
  Image as ImageIcon,
  CalendarClock,
  Briefcase,
  ArrowLeftRight,
  Plus,
  RefreshCw,
  Check,
  X,
  CreditCard,
  Smartphone,
  PiggyBank,
  Landmark,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { deleteAccount } from "@/actions/account.actions";
import { deleteTransaction } from "@/actions/transaction.actions";
import {
  createInvestment,
  updateInvestmentPrice,
  recordInvestmentActivity,
  deleteInvestment,
} from "@/actions/investment.actions";
import { FilterSystem, FilterDefinition } from "@/components/ui/FilterSystem";
import { FilePreviewModal, type PreviewableFile } from "@/components/ui/FilePreviewModal";
import { buildAssetProxyUrl, normalizeAssetResourceType } from "@/lib/media-utils";
import {
  classifyInvestmentTxKind,
  computeMoneyOverviewMetrics,
  formatMoney,
  getCurrencySymbol,
  toSafeNumber,
  type AccountBarPoint,
  type AnalyticsAccount,
  type AnalyticsInvestment,
  type AnalyticsInvestmentTx,
  type AnalyticsTransaction,
  type MonthlyCashflowPoint,
} from "@/lib/money-analytics";
import {
  AccountsOverviewChart,
  CashflowTrendChart,
  InvestmentAllocationChart,
} from "@/components/money/MoneyCharts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MoneyAny = any;

type MoneyTab = "overview" | "accounts" | "investments" | "transactions";
type TxScopeFilter = "all" | "cashflow" | "investments" | "transfers";

const ACCOUNT_ICONS: Record<string, LucideIcon> = {
  cash: Wallet,
  checking: Landmark,
  savings: PiggyBank,
  mobile: Smartphone,
  credit: CreditCard,
  investment: Briefcase,
};

const ACCOUNT_TYPE_LABEL: Record<string, string> = {
  cash: "Cash",
  checking: "Checking",
  savings: "Savings",
  mobile: "Mobile Banking",
  credit: "Credit Card",
  investment: "Investment",
};

function getTxPresentation(t: MoneyAny, accounts: AnalyticsAccount[]) {
  const accountType =
    t.accountId?.type ||
    accounts.find((a) => a._id === (t.accountId?._id || t.accountId))?.type ||
    "cash";

  if (t.type === "transfer") {
    const isIncoming = (t.description || "").startsWith("Transfer from:");
    return {
      badge: isIncoming ? "Transfer In" : "Transfer Out",
      sign: isIncoming ? "+" : "−",
      amountClass: "text-on-surface",
      tone: "bg-surface-container-high text-on-surface-variant",
      Icon: ArrowLeftRight,
    };
  }

  if (accountType === "investment") {
    const kind = classifyInvestmentTxKind(t as AnalyticsTransaction);
    if (kind === "return")
      return { badge: "Return", sign: "+", amountClass: "text-emerald-500", tone: "bg-emerald-500/15 text-emerald-500", Icon: TrendingUp };
    if (kind === "deposit")
      return { badge: "Invested", sign: "+", amountClass: "text-indigo-400", tone: "bg-indigo-500/15 text-indigo-400", Icon: Briefcase };
    if (kind === "loss")
      return { badge: "Fee / Loss", sign: "−", amountClass: "text-rose-500", tone: "bg-rose-500/15 text-rose-500", Icon: TrendingDown };
    return { badge: "Withdrawal", sign: "−", amountClass: "text-amber-500", tone: "bg-amber-500/15 text-amber-500", Icon: ArrowDownRight };
  }

  if (t.type === "income")
    return { badge: "Income", sign: "+", amountClass: "text-emerald-500", tone: "bg-emerald-500/15 text-emerald-500", Icon: ArrowUpRight };

  return { badge: "Expense", sign: "−", amountClass: "text-rose-500", tone: "bg-rose-500/15 text-rose-500", Icon: ArrowDownRight };
}

function dayLabel(dateStr: string): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return "Unknown date";
  const today = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: d.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

/** Tiny decorative sparkline of monthly net cashflow (data also shown in charts/tables). */
function NetSparkline({ series }: { series: MonthlyCashflowPoint[] }) {
  const gradId = useId();
  if (series.length < 2) return null;
  const values = series.map((s) => s.net);
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 0);
  const range = Math.max(1, max - min);
  const w = 160;
  const h = 48;
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * w;
    const y = h - 4 - ((v - min) / range) * (h - 8);
    return [x, y] as const;
  });
  const line = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const area = `${line} L${w} ${h} L0 ${h} Z`;
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-12" aria-hidden="true" preserveAspectRatio="none">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--stitch-primary)" stopOpacity="0.35" />
          <stop offset="100%" stopColor="var(--stitch-primary)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradId})`} />
      <path
        d={line}
        pathLength={1}
        fill="none"
        stroke="var(--stitch-primary)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        className="money-line-draw"
      />
      <circle cx={last[0]} cy={last[1]} r="3" fill="var(--stitch-primary)" />
    </svg>
  );
}

function AccountCard({
  acc,
  index,
  onDelete,
}: {
  acc: AccountBarPoint;
  index: number;
  onDelete: (id: string, e: React.MouseEvent) => void;
}) {
  const Icon = ACCOUNT_ICONS[acc.type] || Wallet;
  const isInv = acc.bucket === "investment";
  const isCredit = acc.bucket === "credit";
  const accent = isInv ? "bg-indigo-500" : isCredit ? "bg-amber-500" : "bg-emerald-500";
  const tone = isInv
    ? "bg-indigo-500/15 text-indigo-400"
    : isCredit
    ? "bg-amber-500/15 text-amber-500"
    : "bg-emerald-500/15 text-emerald-500";

  return (
    <article
      style={{ "--i": index } as React.CSSProperties}
      className="money-rise money-lift group relative @container overflow-hidden rounded-2xl border border-surface-container-high bg-surface-container/70 p-4 hover:border-stitch-primary/40 has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-stitch-primary has-[a:focus-visible]:outline-offset-2"
    >
      <span className={`absolute inset-x-0 top-0 h-0.5 ${accent} opacity-70`} aria-hidden="true" />
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className={`grid place-items-center w-10 h-10 rounded-xl shrink-0 ${tone}`}>
            <Icon className="w-5 h-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-on-surface truncate">
              <Link
                href={`/dashboard/money/accounts/${acc.id}`}
                className="outline-none after:absolute after:inset-0 after:content-['']"
              >
                {acc.name}
              </Link>
            </h3>
            <p className="text-[11px] text-on-surface-variant">
              {ACCOUNT_TYPE_LABEL[acc.type] || acc.type} · {acc.currency}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={(e) => onDelete(acc.id, e)}
          aria-label={`Delete ${acc.name}`}
          className="relative z-10 grid place-items-center w-8 h-8 rounded-lg text-on-surface-variant hover:text-error hover:bg-error/10 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      <div className="mt-4 flex flex-col @[15rem]:flex-row @[15rem]:items-end @[15rem]:justify-between gap-2">
        <div>
          {isCredit && (
            <p className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">Outstanding due</p>
          )}
          <p
            className={`text-xl font-extrabold tracking-tight tabular-nums ${
              isCredit
                ? acc.balance < 0
                  ? "text-amber-500"
                  : "text-on-surface"
                : acc.balance < 0
                ? "text-rose-500"
                : "text-on-surface"
            }`}
          >
            {formatMoney(isCredit ? Math.max(0, -acc.balance) : acc.balance, acc.currency)}
          </p>
        </div>
        <span className="text-[11px] font-medium text-stitch-primary inline-flex items-center gap-1">
          {isInv ? "Performance" : "Graph & ledger"}
          <ArrowRight className="w-3 h-3" aria-hidden="true" />
        </span>
      </div>

      <div className="mt-3 space-y-1">
        <div className="h-1.5 w-full rounded-full bg-surface-container-high overflow-hidden">
          <div
            className={`money-bar-grow h-full rounded-full ${accent}`}
            style={{ width: `${Math.min(100, Math.max(3, acc.sharePercent))}%`, "--i": index } as React.CSSProperties}
          />
        </div>
        <p className="text-[10px] text-on-surface-variant">{acc.sharePercent}% of total wealth</p>
      </div>
    </article>
  );
}

export default function MoneyClient({
  totalBalance: _totalBalance,
  transactions: initialTransactions,
  accounts: initialAccounts,
  investments: initialInvestments = [],
  investmentTransactions: initialInvestmentTxs = [],
}: {
  totalBalance: number;
  transactions: MoneyAny[];
  accounts: MoneyAny[];
  investments?: MoneyAny[];
  investmentTransactions?: MoneyAny[];
}) {
  const router = useRouter();
  const tabsId = useId();
  const [activeTab, setActiveTab] = useState<MoneyTab>("overview");
  const [txScopeFilter, setTxScopeFilter] = useState<TxScopeFilter>("all");
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [transactions, setTransactions] = useState(initialTransactions);
  const [accounts, setAccounts] = useState(initialAccounts);
  const [investments, setInvestments] = useState<AnalyticsInvestment[]>(initialInvestments);
  const [investmentTxs, setInvestmentTxs] = useState<AnalyticsInvestmentTx[]>(initialInvestmentTxs);
  const [prevSyncedProps, setPrevSyncedProps] = useState({
    initialTransactions,
    initialAccounts,
    initialInvestments,
    initialInvestmentTxs,
  });
  if (
    initialTransactions !== prevSyncedProps.initialTransactions ||
    initialAccounts !== prevSyncedProps.initialAccounts ||
    initialInvestments !== prevSyncedProps.initialInvestments ||
    initialInvestmentTxs !== prevSyncedProps.initialInvestmentTxs
  ) {
    setPrevSyncedProps({
      initialTransactions,
      initialAccounts,
      initialInvestments,
      initialInvestmentTxs,
    });
    setTransactions(initialTransactions);
    setAccounts(initialAccounts);
    setInvestments(initialInvestments);
    setInvestmentTxs(initialInvestmentTxs);
  }
  const [previewFile, setPreviewFile] = useState<PreviewableFile | null>(null);
  const [pending, startTransition] = useTransition();

  // Add Holding form state
  const [showAddHolding, setShowAddHolding] = useState(false);
  const [holdingName, setHoldingName] = useState("");
  const [holdingType, setHoldingType] = useState<"Stock" | "Bond" | "Crypto" | "Mutual Fund" | "ETF" | "Other">("Stock");
  const [holdingQty, setHoldingQty] = useState("1");
  const [holdingAvgCost, setHoldingAvgCost] = useState("");
  const [holdingCurPrice, setHoldingCurPrice] = useState("");
  const [holdingCurrency, setHoldingCurrency] = useState("BDT");
  const [holdingSourceAcc, setHoldingSourceAcc] = useState("");
  const [holdingError, setHoldingError] = useState("");

  // Inline price / activity editors
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
  const [editingPriceValue, setEditingPriceValue] = useState("");
  const [activityHoldingId, setActivityHoldingId] = useState<string | null>(null);
  const [activityType, setActivityType] = useState<"BUY" | "SELL" | "DIVIDEND" | "FEE">("BUY");
  const [activityQty, setActivityQty] = useState("1");
  const [activityPrice, setActivityPrice] = useState("");
  const [activityNotes, setActivityNotes] = useState("");

  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const metrics = useMemo(
    () =>
      computeMoneyOverviewMetrics({
        accounts: accounts as AnalyticsAccount[],
        transactions: transactions as AnalyticsTransaction[],
        investments,
        investmentTransactions: investmentTxs,
      }),
    [accounts, transactions, investments, investmentTxs]
  );

  const cur = metrics.primaryCurrency;
  const thisMonth = metrics.monthlyCashflow[metrics.monthlyCashflow.length - 1];

  const openReceiptPreview = (t: MoneyAny, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const firstAtt = t.attachments && t.attachments.length > 0 ? t.attachments[0] : null;
    const publicId = t.receiptPublicId || firstAtt?.publicId;
    const fallbackUrl = t.receiptUrl || firstAtt?.url || "";
    const resType = normalizeAssetResourceType(firstAtt?.resourceType, firstAtt?.originalFilename || fallbackUrl);
    const url = buildAssetProxyUrl(publicId, fallbackUrl, {
      resourceType: resType,
      filename: firstAtt?.originalFilename || fallbackUrl,
    });
    if (!url) return;
    setPreviewFile({
      title: firstAtt?.originalFilename || `${t.description || "Transaction"} Receipt`,
      url,
      fallbackUrl,
      originalFilename: firstAtt?.originalFilename,
      resourceType: resType,
    });
  };

  const MONEY_FILTERS: FilterDefinition[] = [
    {
      id: "type",
      label: "Transaction Type",
      type: "select",
      options: [
        { value: "income", label: "Income / Inflow" },
        { value: "expense", label: "Expense / Outflow" },
        { value: "transfer", label: "Transfer" },
      ],
    },
    {
      id: "accountId",
      label: "Account",
      type: "select",
      options: accounts.map((acc: MoneyAny) => ({ value: acc._id, label: acc.name })),
    },
    { id: "date", label: "Custom Date Range", type: "date-range" },
  ];

  const handleDeleteAccount = (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm("Delete this account?")) return;
    setAccounts((prev) => prev.filter((a) => a._id !== id));
    startTransition(async () => {
      const res = await deleteAccount(id);
      if (!res.success) {
        alert(res.error);
        setAccounts(initialAccounts);
      } else router.refresh();
    });
  };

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

  const handleCreateHolding = (e: React.FormEvent) => {
    e.preventDefault();
    setHoldingError("");
    const qty = parseFloat(holdingQty);
    const avgCost = parseFloat(holdingAvgCost);
    const curPrice = holdingCurPrice.trim() ? parseFloat(holdingCurPrice) : avgCost;
    if (!holdingName.trim() || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(avgCost) || avgCost < 0) {
      setHoldingError("Enter a valid asset name, quantity, and buy price.");
      return;
    }
    startTransition(async () => {
      const res = await createInvestment({
        assetName: holdingName.trim(),
        assetType: holdingType,
        quantity: qty,
        averageCost: avgCost,
        currentPrice: Number.isFinite(curPrice) ? curPrice : avgCost,
        currency: holdingCurrency,
        sourceAccountId: holdingSourceAcc || undefined,
      });
      if (!res.success) {
        setHoldingError(res.error || "Failed to add holding");
        return;
      }
      if (res.investment) setInvestments((prev) => [res.investment as AnalyticsInvestment, ...prev]);
      setHoldingName("");
      setHoldingQty("1");
      setHoldingAvgCost("");
      setHoldingCurPrice("");
      setHoldingSourceAcc("");
      setShowAddHolding(false);
      router.refresh();
    });
  };

  const handleSavePrice = (investmentId: string) => {
    const val = parseFloat(editingPriceValue);
    if (!Number.isFinite(val) || val < 0) return;
    startTransition(async () => {
      const res = await updateInvestmentPrice({ investmentId, currentPrice: val });
      if (res.success && res.investment) {
        setInvestments((prev) => prev.map((inv) => (inv._id === investmentId ? (res.investment as AnalyticsInvestment) : inv)));
        setEditingPriceId(null);
        router.refresh();
      } else if (res.error) alert(res.error);
    });
  };

  const handleRecordHoldingActivity = (e: React.FormEvent, investmentId: string) => {
    e.preventDefault();
    const qty = parseFloat(activityQty) || 1;
    const price = parseFloat(activityPrice) || 0;
    startTransition(async () => {
      const res = await recordInvestmentActivity({
        investmentId,
        type: activityType,
        quantity: qty,
        price,
        fee: 0,
        notes: activityNotes.trim() || undefined,
      });
      if (res.success && res.investment) {
        setInvestments((prev) => prev.map((inv) => (inv._id === investmentId ? (res.investment as AnalyticsInvestment) : inv)));
        setActivityHoldingId(null);
        setActivityPrice("");
        setActivityNotes("");
        router.refresh();
      } else if (res.error) alert(res.error);
    });
  };

  const handleDeleteHolding = (investmentId: string) => {
    if (!confirm("Delete this investment holding?")) return;
    setInvestments((prev) => prev.filter((i) => i._id !== investmentId));
    startTransition(async () => {
      const res = await deleteInvestment(investmentId);
      if (!res.success) {
        alert(res.error || "Failed to delete holding");
        setInvestments(initialInvestments);
      } else router.refresh();
    });
  };

  const filteredTransactions = useMemo(() => {
    const accountTypeMap = new Map<string, string>(accounts.map((a: AnalyticsAccount) => [a._id, a.type]));
    return transactions.filter((t: MoneyAny) => {
      const accId = typeof t.accountId === "string" ? t.accountId : t.accountId?._id;
      const accType = t.accountId?.type || accountTypeMap.get(accId) || "cash";
      if (txScopeFilter === "cashflow" && (accType === "investment" || t.type === "transfer")) return false;
      if (txScopeFilter === "investments" && accType !== "investment") return false;
      if (txScopeFilter === "transfers" && t.type !== "transfer") return false;
      if (filters.type && t.type !== filters.type) return false;
      if (filters.accountId && accId !== filters.accountId) return false;
      if (t.date && (filters.date_start || filters.date_end)) {
        const date = new Date(t.date);
        if (filters.date_start) {
          const start = new Date(filters.date_start);
          start.setHours(0, 0, 0, 0);
          if (date < start) return false;
        }
        if (filters.date_end) {
          const end = new Date(filters.date_end);
          end.setHours(23, 59, 59, 999);
          if (date > end) return false;
        }
      }
      return true;
    });
  }, [transactions, accounts, txScopeFilter, filters]);

  const groupedTransactions = useMemo(() => {
    const groups: Array<{ label: string; items: MoneyAny[] }> = [];
    for (const t of filteredTransactions) {
      const label = dayLabel(t.date);
      const last = groups[groups.length - 1];
      if (last && last.label === label) last.items.push(t);
      else groups.push({ label, items: [t] });
    }
    return groups;
  }, [filteredTransactions]);

  const tabItems: Array<{ key: MoneyTab; label: string; count?: number }> = [
    { key: "overview", label: "Overview" },
    { key: "accounts", label: "Accounts", count: accounts.length },
    { key: "investments", label: "Investments", count: metrics.investmentAccounts.length + investments.length },
    { key: "transactions", label: "Activity", count: transactions.length },
  ];

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabItems.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabItems.length) % tabItems.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabItems.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setActiveTab(tabItems[nextIdx].key);
      const btn = tabButtonRefs.current[nextIdx];
      btn?.focus();
      btn?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };

  const renderTxRow = (t: MoneyAny) => {
    const pres = getTxPresentation(t, accounts as AnalyticsAccount[]);
    const amount = toSafeNumber(typeof t.amount === "object" && t.amount?.$numberDecimal ? t.amount.$numberDecimal : t.amount);
    const currency = t.currency || t.accountId?.currency || cur;
    const hasReceipt = t.receiptUrl || (t.attachments && t.attachments.length > 0);
    const Icon = pres.Icon;

    return (
      <li
        key={t._id}
        className="group flex items-center justify-between gap-3 px-3 py-3 sm:px-4 hover:bg-surface-container-high/50 transition-colors"
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className={`grid place-items-center w-10 h-10 rounded-xl shrink-0 ${pres.tone}`}>
            <Icon className="w-[18px] h-[18px]" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-on-surface truncate">{t.description}</p>
            <p className="text-[11px] text-on-surface-variant truncate flex items-center gap-1.5">
              <span className={`px-1.5 py-px rounded font-medium ${pres.tone}`}>{pres.badge}</span>
              <span className="truncate">{t.accountId?.name || "Account"}</span>
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <span className={`text-sm font-bold tabular-nums ${pres.amountClass}`}>
            {pres.sign}
            {formatMoney(amount, currency)}
          </span>
          {hasReceipt && (
            <button
              type="button"
              onClick={(e) => openReceiptPreview(t, e)}
              aria-label={`View attachment for ${t.description}`}
              className="grid place-items-center w-8 h-8 rounded-lg text-stitch-primary hover:bg-primary/10"
            >
              <ImageIcon className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => handleDeleteTransaction(t._id, e)}
            aria-label={`Delete ${t.description}`}
            className="grid place-items-center w-8 h-8 rounded-lg text-on-surface-variant hover:text-error hover:bg-error/10 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </li>
    );
  };

  const renderGroupedList = (groups: Array<{ label: string; items: MoneyAny[] }>) => (
    <div className="space-y-4">
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label} className="space-y-1.5">
          <h3 className="px-1 text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            {g.label}
          </h3>
          <ul className="rounded-2xl border border-surface-container-high bg-surface-container/60 divide-y divide-surface-container-high overflow-hidden">
            {g.items.map(renderTxRow)}
          </ul>
        </section>
      ))}
    </div>
  );

  const emptyState = (title: string, cta: string, href: string) => (
    <div className="py-12 text-center rounded-2xl border border-dashed border-surface-container-high bg-surface-container/40">
      <span className="mx-auto mb-3 grid place-items-center w-12 h-12 rounded-2xl bg-stitch-primary/10 text-stitch-primary">
        <Receipt className="w-6 h-6" aria-hidden="true" />
      </span>
      <p className="text-sm font-medium text-on-surface">{title}</p>
      <Link href={href} className="mt-1 inline-block text-xs font-semibold text-stitch-primary hover:underline">
        {cta}
      </Link>
    </div>
  );

  const hasCashflow = metrics.monthlyCashflow.some((m) => m.income !== 0 || m.expense !== 0);
  const allocLiquid = Math.max(0, metrics.wealthSplit.liquidPercent);
  const allocInv = Math.max(0, metrics.wealthSplit.investmentPercent);

  const quickActions: Array<{ label: string; icon: LucideIcon; href?: string; onClick?: () => void; primary?: boolean }> = [
    { label: "New entry", icon: PlusCircle, href: "/dashboard/money/transactions/new", primary: true },
    { label: "Add account", icon: Building2, href: "/dashboard/money/accounts/new" },
    { label: "Reminders", icon: CalendarClock, href: "/dashboard/money/reminders" },
  ];

  const inputCls =
    "h-11 w-full px-3 rounded-xl bg-surface-container-high text-on-surface text-sm border border-transparent focus:border-stitch-primary focus:outline-none";

  return (
    <div className={`flex flex-col w-full gap-5 sm:gap-6 pb-10 text-on-surface ${pending ? "opacity-80" : ""}`}>
      {/* ───────── Header ───────── */}
      <header className="flex flex-wrap items-end justify-between gap-3 pt-1">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-stitch-primary">Finance &amp; Wealth</p>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-on-surface">Money &amp; Investments</h1>
        </div>
        {activeTab === "transactions" && (
          <FilterSystem filters={MONEY_FILTERS} appliedState={filters} onApply={(f) => setFilters(f)} />
        )}
      </header>

      {/* ───────── Hero: Wealth command center ───────── */}
      <section
        aria-labelledby={`${tabsId}-networth`}
        className="money-rise money-mesh relative overflow-hidden rounded-3xl border border-surface-container-high p-5 sm:p-7 shadow-xl"
      >
        <div className="relative grid gap-6 lg:grid-cols-[1.4fr_1fr] lg:items-end">
          <div className="space-y-4 min-w-0">
            <div className="flex flex-wrap items-center gap-2 empty:hidden">
              {thisMonth && thisMonth.net !== 0 && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                    thisMonth.net >= 0 ? "bg-emerald-500/15 text-emerald-500" : "bg-rose-500/15 text-rose-500"
                  }`}
                >
                  {thisMonth.net >= 0 ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
                  {thisMonth.net >= 0 ? "+" : ""}
                  {formatMoney(thisMonth.net, cur)} this month
                </span>
              )}
            </div>

            <div>
              <h2 id={`${tabsId}-networth`} className="text-xs font-medium uppercase tracking-wider text-on-surface-variant">
                Total net worth
              </h2>
              <p className="mt-1 font-extrabold tracking-tight tabular-nums text-on-surface text-[clamp(2.1rem,7vw,3.5rem)] leading-none break-all">
                {formatMoney(metrics.netWorth, cur)}
              </p>
            </div>

            {/* Allocation bar */}
            {allocLiquid + allocInv === 0 ? (
              <p className="max-w-xl text-xs text-on-surface-variant">
                Add a balance to an account to see how your wealth splits between cash and investments.
              </p>
            ) : (
            <div className="space-y-2 max-w-xl">
              <div
                className="flex h-3 w-full overflow-hidden rounded-full bg-surface-container-high"
                role="img"
                aria-label={`Wealth allocation: ${allocLiquid}% liquid cash, ${allocInv}% investments`}
              >
                <span className="money-bar-grow h-full bg-emerald-500" style={{ width: `${allocLiquid}%` }} />
                <span
                  className="money-bar-grow h-full bg-indigo-500"
                  style={{ width: `${allocInv}%`, "--i": 2 } as React.CSSProperties}
                />
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-on-surface-variant">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" aria-hidden="true" />
                  Liquid {allocLiquid}%
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-indigo-500" aria-hidden="true" />
                  Investments {allocInv}%
                </span>
              </div>
            </div>
            )}
          </div>

          {/* Right: trend + quick actions */}
          <div className="space-y-4">
            {hasCashflow && (
              <div className="rounded-2xl border border-surface-container-high bg-surface-container/70 backdrop-blur p-3.5">
                <div className="flex items-center justify-between text-[11px] text-on-surface-variant">
                  <span className="font-semibold">6-month net cashflow</span>
                  <span>Savings rate {metrics.savingsRatePercent}%</span>
                </div>
                <NetSparkline series={metrics.monthlyCashflow} />
              </div>
            )}
            <nav aria-label="Quick money actions" className="grid grid-cols-2 gap-2 [&>:first-child]:col-span-2">
              {quickActions.map((a) => {
                const Icon = a.icon;
                const cls = `inline-flex items-center justify-center gap-2 min-h-11 rounded-xl px-3 text-xs font-semibold transition-colors ${
                  a.primary
                    ? "bg-stitch-primary text-on-primary hover:brightness-110 shadow-lg shadow-stitch-primary/20"
                    : "bg-surface-container/80 border border-surface-container-high text-on-surface hover:bg-surface-container-high"
                }`;
                return a.href ? (
                  <Link key={a.label} href={a.href} className={cls}>
                    <Icon className="w-4 h-4" aria-hidden="true" />
                    {a.label}
                  </Link>
                ) : (
                  <button key={a.label} type="button" onClick={a.onClick} className={cls}>
                    <Icon className="w-4 h-4" aria-hidden="true" />
                    {a.label}
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      </section>

      {/* ───────── KPI bento ───────── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          {
            label: "Liquid cash",
            value: formatMoney(metrics.liquidCashTotal, cur),
            sub: "Cash, bank, mobile & cards",
            icon: Wallet,
            tone: "bg-emerald-500/15 text-emerald-500",
            valueCls: "text-on-surface",
          },
          {
            label: "Investments",
            value: formatMoney(metrics.totalPortfolioValue, cur),
            sub: `${metrics.investmentRoiPercent >= 0 ? "+" : ""}${metrics.investmentRoiPercent}% return`,
            icon: Briefcase,
            tone: "bg-indigo-500/15 text-indigo-400",
            valueCls: "text-on-surface",
          },
          {
            label: "Cashflow",
            value: `${metrics.netCashflow >= 0 ? "+" : ""}${formatMoney(metrics.netCashflow, cur)}`,
            sub: `In ${formatMoney(metrics.liquidIncome, cur)} · Out ${formatMoney(metrics.liquidExpense, cur)}`,
            icon: metrics.netCashflow >= 0 ? TrendingUp : TrendingDown,
            tone: metrics.netCashflow >= 0 ? "bg-emerald-500/15 text-emerald-500" : "bg-rose-500/15 text-rose-500",
            valueCls: metrics.netCashflow >= 0 ? "text-emerald-500" : "text-rose-500",
          },
        ].map((k, i) => {
          const Icon = k.icon;
          return (
            <article
              key={k.label}
              style={{ "--i": i + 1 } as React.CSSProperties}
              className="money-rise rounded-2xl border border-surface-container-high bg-surface-container/70 p-4 flex items-start gap-3"
            >
              <span className={`grid place-items-center w-10 h-10 rounded-xl shrink-0 ${k.tone}`}>
                <Icon className="w-5 h-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">{k.label}</h2>
                <p className={`text-xl font-extrabold tracking-tight tabular-nums truncate ${k.valueCls}`}>{k.value}</p>
                <p className="text-[11px] text-on-surface-variant leading-snug">{k.sub}</p>
              </div>
            </article>
          );
        })}
      </div>

      {/* ───────── Sticky tablist ───────── */}
      <div className="sticky top-[calc(3.5rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] md:top-0 z-20 -mx-1 px-1 py-1.5 bg-stitch-background/85 backdrop-blur-xl">
        <div
          role="tablist"
          aria-label="Money and Investments views"
          className="flex gap-1 overflow-x-auto no-scrollbar rounded-2xl border border-surface-container-high bg-surface-container/70 p-1 scroll-px-2"
        >
          {tabItems.map(({ key, label, count }, idx) => (
            <button
              key={key}
              id={`${tabsId}-tab-${key}`}
              ref={(el) => {
                tabButtonRefs.current[idx] = el;
              }}
              type="button"
              role="tab"
              aria-selected={activeTab === key}
              tabIndex={activeTab === key ? 0 : -1}
              onClick={() => setActiveTab(key)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className="relative flex-1 min-w-max inline-flex items-center justify-center gap-1.5 min-h-10 px-3.5 rounded-xl text-xs font-semibold text-on-surface-variant hover:text-on-surface transition-colors aria-selected:bg-surface-container-high aria-selected:text-on-surface aria-selected:after:absolute aria-selected:after:inset-x-4 aria-selected:after:bottom-1 aria-selected:after:border-b-2 aria-selected:after:border-stitch-primary aria-selected:after:content-[''] focus-visible:outline-2 focus-visible:outline-stitch-primary"
            >
              {label}
              {count !== undefined && (
                <span className="rounded-md bg-surface-container px-1.5 py-px text-[10px] tabular-nums">{count}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* ───────── TAB: Overview ───────── */}
      {activeTab === "overview" && (
        <div role="tabpanel" aria-labelledby={`${tabsId}-tab-overview`} tabIndex={0} className="space-y-5 focus:outline-none">
          {accounts.length > 1 && <AccountsOverviewChart metrics={metrics} showSplit={false} />}
          <div className={`grid gap-5 ${hasCashflow ? "xl:grid-cols-[1.5fr_1fr]" : ""}`}>
            {hasCashflow && <CashflowTrendChart metrics={metrics} />}
            <section aria-labelledby={`${tabsId}-recent`} className="space-y-2.5 min-w-0">
              <div className="flex items-center justify-between px-1">
                <h2 id={`${tabsId}-recent`} className="text-sm font-bold text-on-surface">Recent activity</h2>
                <button
                  type="button"
                  onClick={() => setActiveTab("transactions")}
                  className="text-xs font-semibold text-stitch-primary hover:underline inline-flex items-center gap-1"
                >
                  View all <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
              {filteredTransactions.length === 0 ? (
                emptyState("No entries recorded yet", "Record your first entry", "/dashboard/money/transactions/new")
              ) : (
                <ul className="rounded-2xl border border-surface-container-high bg-surface-container/60 divide-y divide-surface-container-high overflow-hidden">
                  {filteredTransactions.slice(0, 6).map(renderTxRow)}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}

      {/* ───────── TAB: Accounts ───────── */}
      {activeTab === "accounts" && (
        <div role="tabpanel" aria-labelledby={`${tabsId}-tab-accounts`} tabIndex={0} className="space-y-7 focus:outline-none">
          {accounts.length === 0 ? (
            emptyState("No accounts yet", "Add your first account", "/dashboard/money/accounts/new")
          ) : (
            <>
              <section className="space-y-3">
                <div className="flex items-baseline justify-between gap-2 px-1">
                  <h2 className="text-sm font-bold text-on-surface">Cash, banking &amp; credit</h2>
                  <span className="text-xs font-bold tabular-nums text-emerald-500">{formatMoney(metrics.liquidCashTotal, cur)}</span>
                </div>
                <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))]">
                  {[...metrics.liquidAccounts, ...metrics.creditAccounts].map((acc, i) => (
                    <AccountCard key={acc.id} acc={acc} index={i} onDelete={handleDeleteAccount} />
                  ))}
                  <Link
                    href="/dashboard/money/accounts/new"
                    className="grid place-items-center min-h-36 rounded-2xl border-2 border-dashed border-surface-container-high text-on-surface-variant hover:text-stitch-primary hover:border-stitch-primary/50 transition-colors"
                  >
                    <span className="flex flex-col items-center gap-1.5 text-xs font-semibold">
                      <Plus className="w-5 h-5" aria-hidden="true" />
                      Add account
                    </span>
                  </Link>
                </div>
              </section>

              <section className="space-y-3">
                <div className="flex items-baseline justify-between gap-2 px-1">
                  <h2 className="text-sm font-bold text-on-surface">Investment accounts</h2>
                  <span className="text-xs font-bold tabular-nums text-indigo-400">
                    {formatMoney(metrics.investmentAccountsTotal, cur)}
                  </span>
                </div>
                {metrics.investmentAccounts.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-surface-container-high bg-surface-container/40 p-5 text-center text-xs text-on-surface-variant">
                    No investment accounts yet — create one for brokerage cash, FDR/DPS, or fund pools.{" "}
                    <Link href="/dashboard/money/accounts/new" className="font-semibold text-stitch-primary underline">
                      Create investment account
                    </Link>
                  </p>
                ) : (
                  <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))]">
                    {metrics.investmentAccounts.map((acc, i) => (
                      <AccountCard key={acc.id} acc={acc} index={i} onDelete={handleDeleteAccount} />
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {/* ───────── TAB: Investments ───────── */}
      {activeTab === "investments" && (
        <div role="tabpanel" aria-labelledby={`${tabsId}-tab-investments`} tabIndex={0} className="space-y-5 focus:outline-none">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: "Portfolio value", value: formatMoney(metrics.totalPortfolioValue, cur), cls: "text-indigo-400" },
              { label: "Capital invested", value: formatMoney(metrics.investmentCapitalDeposited, cur), cls: "text-on-surface" },
              {
                label: "Net P&L",
                value: `${metrics.totalInvestmentNetReturn >= 0 ? "+" : ""}${formatMoney(metrics.totalInvestmentNetReturn, cur)}`,
                cls: metrics.totalInvestmentNetReturn >= 0 ? "text-emerald-500" : "text-rose-500",
              },
              {
                label: "ROI",
                value: `${metrics.investmentRoiPercent >= 0 ? "+" : ""}${metrics.investmentRoiPercent}%`,
                cls: metrics.investmentRoiPercent >= 0 ? "text-emerald-500" : "text-rose-500",
              },
            ].map((k, i) => (
              <article
                key={k.label}
                style={{ "--i": i } as React.CSSProperties}
                className="money-rise rounded-2xl border border-surface-container-high bg-surface-container/70 p-3.5"
              >
                <h2 className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">{k.label}</h2>
                <p className={`mt-0.5 text-lg font-extrabold tabular-nums truncate ${k.cls}`}>{k.value}</p>
              </article>
            ))}
          </div>

          <InvestmentAllocationChart metrics={metrics} />

          {/* Holdings */}
          <section aria-labelledby={`${tabsId}-holdings`} className="rounded-3xl border border-surface-container-high bg-surface-container/60 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 id={`${tabsId}-holdings`} className="text-sm font-bold text-on-surface">
                  Asset holdings <span className="text-on-surface-variant font-medium">({investments.length})</span>
                </h2>
                <p className="text-[11px] text-on-surface-variant">Stocks, ETFs, funds, crypto &amp; bonds — buy, sell, dividends and price updates</p>
              </div>
              <button
                type="button"
                aria-expanded={showAddHolding}
                onClick={() => setShowAddHolding((v) => !v)}
                className="inline-flex items-center gap-1.5 min-h-10 px-3.5 rounded-xl bg-indigo-500 text-white text-xs font-semibold hover:bg-indigo-600 transition-colors"
              >
                {showAddHolding ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                {showAddHolding ? "Close" : "Add holding"}
              </button>
            </div>

            {showAddHolding && (
              <form
                onSubmit={handleCreateHolding}
                aria-label="Add investment holding"
                className="money-rise rounded-2xl border border-indigo-500/30 bg-indigo-500/5 p-4 space-y-3"
              >
                {holdingError && (
                  <p role="alert" className="text-xs font-medium text-rose-500">
                    {holdingError}
                  </p>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <div className="flex flex-col gap-1 lg:col-span-1">
                    <label htmlFor="inv-name" className="text-[11px] font-medium text-on-surface-variant">Asset / symbol</label>
                    <input id="inv-name" type="text" required value={holdingName} onChange={(e) => setHoldingName(e.target.value)} placeholder="e.g. GP, S&P 500 ETF, BTC" className={inputCls} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="inv-type" className="text-[11px] font-medium text-on-surface-variant">Asset class</label>
                    <select id="inv-type" value={holdingType} onChange={(e) => setHoldingType(e.target.value as typeof holdingType)} className={inputCls}>
                      <option value="Stock">Stock</option>
                      <option value="ETF">ETF</option>
                      <option value="Mutual Fund">Mutual Fund</option>
                      <option value="Bond">Bond</option>
                      <option value="Crypto">Crypto</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="inv-currency" className="text-[11px] font-medium text-on-surface-variant">Currency</label>
                    <select id="inv-currency" value={holdingCurrency} onChange={(e) => setHoldingCurrency(e.target.value)} className={inputCls}>
                      <option value="BDT">BDT (৳)</option>
                      <option value="USD">USD ($)</option>
                      <option value="EUR">EUR (€)</option>
                      <option value="GBP">GBP (£)</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="inv-qty" className="text-[11px] font-medium text-on-surface-variant">Quantity / units</label>
                    <input id="inv-qty" type="number" step="any" min="0.0001" required inputMode="decimal" value={holdingQty} onChange={(e) => setHoldingQty(e.target.value)} className={inputCls} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="inv-cost" className="text-[11px] font-medium text-on-surface-variant">
                      Avg buy price ({getCurrencySymbol(holdingCurrency)})
                    </label>
                    <input id="inv-cost" type="number" step="any" min="0" required inputMode="decimal" value={holdingAvgCost} onChange={(e) => setHoldingAvgCost(e.target.value)} className={inputCls} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="inv-cur" className="text-[11px] font-medium text-on-surface-variant">Current market price</label>
                    <input id="inv-cur" type="number" step="any" min="0" inputMode="decimal" aria-describedby="inv-cur-hint" value={holdingCurPrice} onChange={(e) => setHoldingCurPrice(e.target.value)} className={inputCls} />
                    <span id="inv-cur-hint" className="text-[10px] text-on-surface-variant">Leave empty to use buy price</span>
                  </div>
                  <div className="flex flex-col gap-1 sm:col-span-2 lg:col-span-3">
                    <label htmlFor="inv-src" className="text-[11px] font-medium text-on-surface-variant">Pay from account (optional)</label>
                    <select id="inv-src" value={holdingSourceAcc} onChange={(e) => setHoldingSourceAcc(e.target.value)} className={inputCls}>
                      <option value="">Track holding only — don&apos;t move money</option>
                      {accounts.map((a: AnalyticsAccount) => (
                        <option key={a._id} value={a._id}>
                          {a.name} ({formatMoney(toSafeNumber(a.balance), a.currency)})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowAddHolding(false)} className="min-h-10 px-3.5 rounded-xl text-xs font-medium text-on-surface-variant hover:text-on-surface">
                    Cancel
                  </button>
                  <button type="submit" disabled={pending} className="min-h-10 px-4 rounded-xl bg-indigo-500 text-white text-xs font-semibold hover:bg-indigo-600 disabled:opacity-50">
                    Save holding
                  </button>
                </div>
              </form>
            )}

            {investments.length === 0 ? (
              <p className="py-8 text-center rounded-2xl border border-dashed border-surface-container-high text-xs text-on-surface-variant">
                No asset holdings yet. Use &ldquo;Add holding&rdquo; to start tracking your portfolio.
              </p>
            ) : (
              <ul className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))]">
                {investments.map((inv, i) => {
                  const qty = toSafeNumber(inv.quantity);
                  const avg = toSafeNumber(inv.averageCost);
                  const curP = toSafeNumber(inv.currentPrice);
                  const costBasis = qty * avg;
                  const marketVal = qty * curP;
                  const gain = marketVal - costBasis;
                  const roi = costBasis > 0 ? Math.round((gain / costBasis) * 1000) / 10 : 0;
                  const up = gain >= 0;
                  return (
                    <li
                      key={inv._id}
                      style={{ "--i": i } as React.CSSProperties}
                      className="money-rise money-lift rounded-2xl border border-surface-container-high bg-surface-container-low/80 p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="grid place-items-center w-10 h-10 rounded-xl bg-indigo-500/15 text-indigo-400 text-xs font-extrabold shrink-0">
                            {inv.assetName.slice(0, 3).toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <h3 className="text-sm font-bold text-on-surface truncate">{inv.assetName}</h3>
                            <p className="text-[11px] text-on-surface-variant">
                              {inv.assetType} · {qty} units
                            </p>
                          </div>
                        </div>
                        <span className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-bold ${up ? "bg-emerald-500/15 text-emerald-500" : "bg-rose-500/15 text-rose-500"}`}>
                          {up ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
                          {up ? "+" : ""}
                          {roi}%
                        </span>
                      </div>

                      <dl className="grid grid-cols-3 gap-2 text-[11px]">
                        <div>
                          <dt className="text-on-surface-variant">Value</dt>
                          <dd className="font-bold text-on-surface tabular-nums truncate">{formatMoney(marketVal, inv.currency)}</dd>
                        </div>
                        <div>
                          <dt className="text-on-surface-variant">Avg / Now</dt>
                          <dd className="font-semibold text-on-surface tabular-nums truncate">
                            {formatMoney(avg, inv.currency)} / {formatMoney(curP, inv.currency)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-on-surface-variant">P&amp;L</dt>
                          <dd className={`font-bold tabular-nums truncate ${up ? "text-emerald-500" : "text-rose-500"}`}>
                            {up ? "+" : ""}
                            {formatMoney(gain, inv.currency)}
                          </dd>
                        </div>
                      </dl>

                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          aria-expanded={editingPriceId === inv._id}
                          onClick={() => {
                            setEditingPriceId((p) => (p === inv._id ? null : inv._id));
                            setEditingPriceValue(String(curP));
                          }}
                          className="inline-flex items-center gap-1 min-h-9 px-2.5 rounded-lg border border-surface-container-high bg-surface-container text-[11px] font-medium text-on-surface hover:bg-surface-container-high"
                        >
                          <RefreshCw className="w-3 h-3" /> Update price
                        </button>
                        <button
                          type="button"
                          aria-expanded={activityHoldingId === inv._id}
                          onClick={() => {
                            setActivityHoldingId((p) => (p === inv._id ? null : inv._id));
                            setActivityPrice(String(curP));
                          }}
                          className="inline-flex items-center gap-1 min-h-9 px-2.5 rounded-lg bg-indigo-500/15 text-[11px] font-semibold text-indigo-400 hover:bg-indigo-500/25"
                        >
                          Buy / Sell / Dividend
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteHolding(inv._id)}
                          aria-label={`Delete ${inv.assetName}`}
                          className="ml-auto grid place-items-center w-9 h-9 rounded-lg text-on-surface-variant hover:text-error hover:bg-error/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {editingPriceId === inv._id && (
                        <div className="flex flex-wrap items-end gap-2 pt-3 border-t border-surface-container-high">
                          <div className="flex flex-col gap-1 flex-1 min-w-32">
                            <label htmlFor={`price-${inv._id}`} className="text-[10px] text-on-surface-variant">
                              New market price ({inv.currency})
                            </label>
                            <input
                              id={`price-${inv._id}`}
                              type="number"
                              step="any"
                              min="0"
                              inputMode="decimal"
                              value={editingPriceValue}
                              onChange={(e) => setEditingPriceValue(e.target.value)}
                              className="h-10 px-2.5 rounded-lg bg-surface-container-high text-on-surface text-sm"
                            />
                          </div>
                          <button type="button" onClick={() => handleSavePrice(inv._id)} className="h-10 px-3 rounded-lg bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1">
                            <Check className="w-3.5 h-3.5" /> Save
                          </button>
                        </div>
                      )}

                      {activityHoldingId === inv._id && (
                        <form onSubmit={(e) => handleRecordHoldingActivity(e, inv._id)} className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-3 border-t border-surface-container-high">
                          <div className="flex flex-col gap-1 min-w-0">
                            <label htmlFor={`act-type-${inv._id}`} className="text-[10px] text-on-surface-variant">Action</label>
                            <select id={`act-type-${inv._id}`} value={activityType} onChange={(e) => setActivityType(e.target.value as typeof activityType)} className="h-10 w-full min-w-0 px-2 rounded-lg bg-surface-container-high text-on-surface text-xs">
                              <option value="BUY">Buy more</option>
                              <option value="SELL">Sell units</option>
                              <option value="DIVIDEND">Dividend / profit</option>
                              <option value="FEE">Fee</option>
                            </select>
                          </div>
                          <div className="flex flex-col gap-1 min-w-0">
                            <label htmlFor={`act-qty-${inv._id}`} className="text-[10px] text-on-surface-variant">
                              {activityType === "DIVIDEND" || activityType === "FEE" ? "Multiplier" : "Quantity"}
                            </label>
                            <input id={`act-qty-${inv._id}`} type="number" step="any" min="0.0001" inputMode="decimal" value={activityQty} onChange={(e) => setActivityQty(e.target.value)} className="h-10 w-full min-w-0 px-2 rounded-lg bg-surface-container-high text-on-surface text-xs" />
                          </div>
                          <div className="flex flex-col gap-1 min-w-0">
                            <label htmlFor={`act-price-${inv._id}`} className="text-[10px] text-on-surface-variant">
                              {activityType === "DIVIDEND" ? "Dividend amount" : activityType === "FEE" ? "Fee amount" : "Unit price"}
                            </label>
                            <input id={`act-price-${inv._id}`} type="number" step="any" min="0" required inputMode="decimal" value={activityPrice} onChange={(e) => setActivityPrice(e.target.value)} className="h-10 w-full min-w-0 px-2 rounded-lg bg-surface-container-high text-on-surface text-xs" />
                          </div>
                          <div className="flex flex-col gap-1 min-w-0">
                            <label htmlFor={`act-note-${inv._id}`} className="text-[10px] text-on-surface-variant">Note</label>
                            <input id={`act-note-${inv._id}`} type="text" value={activityNotes} onChange={(e) => setActivityNotes(e.target.value)} placeholder="Optional" className="h-10 w-full min-w-0 px-2 rounded-lg bg-surface-container-high text-on-surface text-xs" />
                          </div>
                          <div className="sm:col-span-2 flex justify-end gap-2">
                            <button type="button" onClick={() => setActivityHoldingId(null)} className="h-10 px-3 rounded-lg text-xs text-on-surface-variant">
                              Cancel
                            </button>
                            <button type="submit" className="h-10 px-4 rounded-lg bg-indigo-500 text-white text-xs font-semibold">
                              Record
                            </button>
                          </div>
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Investment accounts quick access */}
          <section className="space-y-3">
            <h2 className="px-1 text-sm font-bold text-on-surface">Investment accounts</h2>
            {metrics.investmentAccounts.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-surface-container-high bg-surface-container/40 p-4 text-center text-xs text-on-surface-variant">
                Track a brokerage cash pool, FDR/DPS or fund account.{" "}
                <Link href="/dashboard/money/accounts/new" className="font-semibold text-stitch-primary underline">
                  Create investment account
                </Link>
              </p>
            ) : (
              <ul className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))]">
                {metrics.investmentAccounts.map((acc) => (
                  <li key={acc.id} className="rounded-2xl border border-surface-container-high bg-surface-container/70 p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-on-surface truncate">{acc.name}</p>
                      <p className="text-lg font-extrabold tabular-nums text-indigo-400">{formatMoney(acc.balance, acc.currency)}</p>
                    </div>
                    <div className="flex gap-2">
                      <Link href={`/dashboard/money/transactions/new?accountId=${acc.id}`} className="inline-flex items-center min-h-10 px-3 rounded-xl bg-indigo-500/15 text-indigo-400 text-xs font-semibold hover:bg-indigo-500/25">
                        Invest / Return
                      </Link>
                      <Link href={`/dashboard/money/accounts/${acc.id}`} className="inline-flex items-center min-h-10 px-3 rounded-xl bg-surface-container-high text-on-surface text-xs font-medium">
                        Graph
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* ───────── TAB: Activity ───────── */}
      {activeTab === "transactions" && (
        <div role="tabpanel" aria-labelledby={`${tabsId}-tab-transactions`} tabIndex={0} className="space-y-4 focus:outline-none">
          <fieldset className="flex gap-1.5 overflow-x-auto no-scrollbar">
            <legend className="sr-only">Filter activity by type</legend>
            {(
              [
                { id: "all", label: "All" },
                { id: "cashflow", label: "Cashflow" },
                { id: "investments", label: "Investments" },
                { id: "transfers", label: "Transfers" },
              ] as const
            ).map((f) => (
              <label
                key={f.id}
                className="shrink-0 cursor-pointer rounded-full border border-surface-container-high bg-surface-container px-3.5 py-2 text-xs font-medium text-on-surface-variant hover:text-on-surface has-[:checked]:border-stitch-primary has-[:checked]:bg-stitch-primary/15 has-[:checked]:text-stitch-primary has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-stitch-primary"
              >
                <input
                  type="radio"
                  name="tx-scope"
                  value={f.id}
                  checked={txScopeFilter === f.id}
                  onChange={() => setTxScopeFilter(f.id)}
                  className="sr-only"
                />
                {txScopeFilter === f.id && <Check className="inline w-3 h-3 mr-1 -mt-0.5" aria-hidden="true" />}
                {f.label}
              </label>
            ))}
          </fieldset>

          {filteredTransactions.length === 0
            ? emptyState("No matching activity", "Record an entry", "/dashboard/money/transactions/new")
            : renderGroupedList(groupedTransactions)}
        </div>
      )}

      <FilePreviewModal isOpen={!!previewFile} onClose={() => setPreviewFile(null)} file={previewFile} />
    </div>
  );
}
