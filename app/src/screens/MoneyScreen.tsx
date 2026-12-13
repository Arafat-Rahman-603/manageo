import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import {
  createFinanceAccount,
  createFinanceTransaction,
  getFinanceOverview,
  payFinancialReminder,
} from "../services/api";
import { useStitchTheme } from "../theme/stitch";
import type {
  FinanceAccountDTO,
  FinanceTransactionDTO,
  FinancialReminderDTO,
  InvestmentDTO,
  InvoiceDTO,
} from "../types/manageo";
import {
  calculateNetWorth,
  calculateNewBalance,
  calculateTransfer,
  toCents,
  toDecimal,
} from "../utils/finance";

export type MoneySubTab = "overview" | "accounts" | "investments" | "bills";
type EntryType = "income" | "expense" | "transfer" | "revalue";

export interface MoneyScreenProps {
  onBack?: () => void;
}

type InvestmentCompat = InvestmentDTO & {
  assetName?: string;
  averageCost?: number;
  ticker?: string;
};

const ACCOUNT_TYPE_OPTIONS: Array<{
  value: string;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
}> = [
  { value: "cash", label: "Cash", icon: "cash-outline" },
  { value: "checking", label: "Bank / Checking", icon: "business-outline" },
  { value: "savings", label: "Savings", icon: "wallet-outline" },
  { value: "mobile", label: "Mobile Wallet", icon: "phone-portrait-outline" },
  { value: "credit", label: "Credit Card", icon: "card-outline" },
  { value: "investment", label: "Investment", icon: "trending-up-outline" },
];

const CURRENCY_PRESETS = ["BDT", "USD", "EUR", "GBP"];

const SUB_TABS: Array<{ key: MoneySubTab; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "accounts", label: "Accounts" },
  { key: "investments", label: "Investments" },
  { key: "bills", label: "Bills & Invoices" },
];

function formatMoney(amount: number, currency = "USD"): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const absFormatted = Math.abs(safe).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const sign = safe < 0 ? "-" : "";
  return `${sign}${currency} ${absFormatted}`;
}

function formatShortDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function getAccountTypeMeta(type?: string): {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  group: string;
} {
  const normalized = (type || "cash").toLowerCase();
  switch (normalized) {
    case "cash":
      return { label: "Cash", icon: "cash-outline", group: "Cash & Liquid" };
    case "checking":
    case "bank":
      return { label: "Bank", icon: "business-outline", group: "Bank Accounts" };
    case "savings":
      return { label: "Savings", icon: "wallet-outline", group: "Bank Accounts" };
    case "mobile":
    case "mobile_wallet":
      return { label: "Mobile Wallet", icon: "phone-portrait-outline", group: "Mobile Wallets" };
    case "credit":
    case "credit_card":
      return { label: "Credit Card", icon: "card-outline", group: "Credit & Liabilities" };
    case "investment":
      return { label: "Investment", icon: "trending-up-outline", group: "Investment Accounts" };
    default:
      return {
        label: type ? type.charAt(0).toUpperCase() + type.slice(1) : "Account",
        icon: "wallet-outline",
        group: "Other Accounts",
      };
  }
}

function resolveTxAccountName(
  ref: FinanceTransactionDTO["accountId"],
  accountsMap: Map<string, FinanceAccountDTO>
): string {
  if (!ref) return "Account";
  if (typeof ref === "object" && ref.name) return ref.name;
  const id = typeof ref === "string" ? ref : ref._id;
  return accountsMap.get(id)?.name || "Account";
}

export function MoneyScreen({ onBack }: MoneyScreenProps = {}) {
  const { palette } = useStitchTheme();

  const [activeTab, setActiveTab] = useState<MoneySubTab>("overview");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<FinanceAccountDTO[]>([]);
  const [transactions, setTransactions] = useState<FinanceTransactionDTO[]>([]);
  const [investments, setInvestments] = useState<InvestmentCompat[]>([]);
  const [reminders, setReminders] = useState<FinancialReminderDTO[]>([]);
  const [invoices, setInvoices] = useState<InvoiceDTO[]>([]);
  const [analytics, setAnalytics] = useState<Record<string, unknown>>({});

  // Quick + Entry modal state
  const [entryModalOpen, setEntryModalOpen] = useState(false);
  const [entryType, setEntryType] = useState<EntryType>("expense");
  const [entryAccountId, setEntryAccountId] = useState<string>("");
  const [entryToAccountId, setEntryToAccountId] = useState<string>("");
  const [entryAmount, setEntryAmount] = useState("");
  const [entryCategory, setEntryCategory] = useState("");
  const [entryDescription, setEntryDescription] = useState("");
  const [entrySubmitting, setEntrySubmitting] = useState(false);
  const [entryError, setEntryError] = useState<string | null>(null);

  // + Add Account modal state
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [accName, setAccName] = useState("");
  const [accType, setAccType] = useState("cash");
  const [accBalance, setAccBalance] = useState("0");
  const [accCurrency, setAccCurrency] = useState("BDT");
  const [accSubmitting, setAccSubmitting] = useState(false);
  const [accError, setAccError] = useState<string | null>(null);

  // Reminder payment loading state
  const [payingReminderId, setPayingReminderId] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const loadFinance = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const overview = await getFinanceOverview();
      setAccounts(overview.accounts || []);
      setTransactions(overview.transactions || []);
      setInvestments((overview.investments || []) as InvestmentCompat[]);
      setReminders(overview.reminders || []);
      setInvoices(overview.invoices || []);
      setAnalytics(overview.analytics || {});
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load finance data.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadFinance(false);
  }, [loadFinance]);

  const primaryCurrency = useMemo(() => {
    if (typeof analytics.primaryCurrency === "string" && analytics.primaryCurrency.trim()) {
      return analytics.primaryCurrency;
    }
    return accounts[0]?.currency || investments[0]?.currency || "BDT";
  }, [analytics, accounts, investments]);

  const accountsMap = useMemo(() => {
    const map = new Map<string, FinanceAccountDTO>();
    for (const acc of accounts) {
      map.set(acc._id, acc);
    }
    return map;
  }, [accounts]);

  // Wealth & Net Worth calculations strictly using finance.ts utilities
  const wealthMetrics = useMemo(() => {
    const assets: number[] = [];
    const liabilities: number[] = [];
    let liquidCents = 0;
    let investmentCents = 0;

    for (const acc of accounts) {
      const bal = Number.isFinite(acc.balance) ? acc.balance : 0;
      const type = (acc.type || "cash").toLowerCase();
      if (type === "investment") {
        investmentCents += toCents(bal);
        if (bal >= 0) assets.push(bal);
        else liabilities.push(Math.abs(bal));
      } else if (type === "credit") {
        liquidCents += toCents(bal);
        if (bal < 0) liabilities.push(Math.abs(bal));
        else assets.push(bal);
      } else {
        liquidCents += toCents(bal);
        if (bal >= 0) assets.push(bal);
        else liabilities.push(Math.abs(bal));
      }
    }

    let holdingsMarketCents = 0;
    let holdingsCostCents = 0;
    for (const inv of investments) {
      const qty = Number.isFinite(inv.quantity) ? inv.quantity : 0;
      const curPrice = Number.isFinite(inv.currentPrice) ? inv.currentPrice : 0;
      const avgBuy =
        typeof inv.averageBuyPrice === "number"
          ? inv.averageBuyPrice
          : typeof inv.averageCost === "number"
            ? inv.averageCost
            : 0;
      const marketVal = toDecimal(Math.round(qty * toCents(curPrice)));
      const costVal = toDecimal(Math.round(qty * toCents(avgBuy)));
      holdingsMarketCents += toCents(marketVal);
      holdingsCostCents += toCents(costVal);
      assets.push(marketVal);
    }

    investmentCents += holdingsMarketCents;
    const netWorth = calculateNetWorth(assets, liabilities);
    const liquidTotal = toDecimal(liquidCents);
    const investmentTotal = toDecimal(investmentCents);

    const posLiquidCents = Math.max(0, liquidCents);
    const posInvestCents = Math.max(0, investmentCents);
    const splitDenom = posLiquidCents + posInvestCents;
    const liquidPct = splitDenom > 0 ? Math.round((posLiquidCents / splitDenom) * 1000) / 10 : 50;
    const investmentPct = splitDenom > 0 ? Math.round((100 - liquidPct) * 10) / 10 : 50;

    let incomeCents = 0;
    let expenseCents = 0;
    for (const tx of transactions) {
      const amt = Number.isFinite(tx.amount) ? tx.amount : 0;
      if (tx.type === "income") incomeCents += toCents(amt);
      else if (tx.type === "expense") expenseCents += toCents(amt);
    }

    const computedSavingsRate =
      incomeCents > 0
        ? Math.max(-100, Math.min(100, Math.round(((incomeCents - expenseCents) / incomeCents) * 1000) / 10))
        : 0;

    const savingsRate =
      typeof analytics.savingsRatePercent === "number" && Number.isFinite(analytics.savingsRatePercent)
        ? analytics.savingsRatePercent
        : computedSavingsRate;

    const liquidIncome =
      typeof analytics.liquidIncome === "number" ? analytics.liquidIncome : toDecimal(incomeCents);
    const liquidExpense =
      typeof analytics.liquidExpense === "number" ? analytics.liquidExpense : toDecimal(expenseCents);

    const unrealizedPnl = toDecimal(holdingsMarketCents - holdingsCostCents);
    const unrealizedPct =
      holdingsCostCents > 0
        ? Math.round(((holdingsMarketCents - holdingsCostCents) / holdingsCostCents) * 1000) / 10
        : 0;

    return {
      netWorth,
      liquidTotal,
      investmentTotal,
      liquidPct,
      investmentPct,
      hasSplitData: splitDenom > 0,
      savingsRate,
      liquidIncome,
      liquidExpense,
      holdingsMarketValue: toDecimal(holdingsMarketCents),
      holdingsCostBasis: toDecimal(holdingsCostCents),
      unrealizedPnl,
      unrealizedPct,
    };
  }, [accounts, investments, transactions, analytics]);

  const accountGroups = useMemo(() => {
    const groups = new Map<
      string,
      { group: string; icon: keyof typeof Ionicons.glyphMap; count: number; totalCents: number }
    >();
    for (const acc of accounts) {
      const meta = getAccountTypeMeta(acc.type);
      const existing = groups.get(meta.group) || {
        group: meta.group,
        icon: meta.icon,
        count: 0,
        totalCents: 0,
      };
      existing.count += 1;
      existing.totalCents += toCents(Number.isFinite(acc.balance) ? acc.balance : 0);
      groups.set(meta.group, existing);
    }
    return Array.from(groups.values());
  }, [accounts]);

  const openEntryModal = (presetType: EntryType = "expense") => {
    setEntryType(presetType);
    const invAccount = accounts.find((a) => a.type.toLowerCase() === "investment");
    const firstAcc =
      presetType === "revalue" && invAccount ? invAccount._id : accounts[0]?._id || "";
    const secondAcc = accounts.find((a) => a._id !== firstAcc)?._id || "";
    setEntryAccountId(firstAcc);
    setEntryToAccountId(secondAcc);
    setEntryAmount("");
    setEntryCategory("");
    setEntryDescription("");
    setEntryError(null);
    setEntryModalOpen(true);
  };

  const openAccountModal = () => {
    setAccName("");
    setAccType("cash");
    setAccBalance("0");
    setAccCurrency(primaryCurrency);
    setAccError(null);
    setAccountModalOpen(true);
  };

  // Live preview of balance change inside + Entry modal using finance.ts utilities
  const entryPreview = useMemo(() => {
    const parsed = Number.parseFloat(entryAmount);
    const src = accountsMap.get(entryAccountId);
    if (!src || !Number.isFinite(parsed) || parsed < 0) return null;

    if (entryType === "income" || entryType === "expense") {
      if (parsed <= 0) return null;
      const next = calculateNewBalance(src.balance, parsed, entryType);
      return {
        label: `${src.name} new balance`,
        value: formatMoney(next, src.currency || primaryCurrency),
      };
    }

    if (entryType === "transfer") {
      const dst = accountsMap.get(entryToAccountId);
      if (!dst || parsed <= 0) return null;
      const { newSource, newTarget } = calculateTransfer(src.balance, dst.balance, parsed);
      return {
        label: `${src.name} → ${dst.name}`,
        value: `${formatMoney(newSource, src.currency || primaryCurrency)} / ${formatMoney(
          newTarget,
          dst.currency || primaryCurrency
        )}`,
      };
    }

    if (entryType === "revalue") {
      const diff = toDecimal(toCents(parsed) - toCents(src.balance));
      const sign = diff > 0 ? "+" : "";
      return {
        label: "Valuation adjustment",
        value: `${sign}${formatMoney(diff, src.currency || primaryCurrency)}`,
      };
    }

    return null;
  }, [entryAmount, entryAccountId, entryToAccountId, entryType, accountsMap, primaryCurrency]);

  const handleSubmitEntry = async () => {
    const parsed = Number.parseFloat(entryAmount);
    if (!entryAccountId) {
      setEntryError("Please create or select an account first.");
      return;
    }
    if (!Number.isFinite(parsed) || (entryType === "revalue" ? parsed < 0 : parsed <= 0)) {
      setEntryError(
        entryType === "revalue"
          ? "Please enter a valid non-negative market value."
          : "Please enter a valid positive amount."
      );
      return;
    }
    if (entryType === "transfer") {
      if (!entryToAccountId) {
        setEntryError("Select a destination account for this transfer.");
        return;
      }
      if (entryToAccountId === entryAccountId) {
        setEntryError("Source and destination accounts must be different.");
        return;
      }
    }
    const src = accountsMap.get(entryAccountId);
    if (entryType === "revalue" && src && src.type.toLowerCase() !== "investment") {
      setEntryError("Revaluation is only supported on Investment accounts.");
      return;
    }
    const desc =
      entryDescription.trim() ||
      (entryType === "revalue"
        ? "Market value revaluation"
        : entryCategory.trim() || `${entryType.charAt(0).toUpperCase() + entryType.slice(1)} entry`);

    setEntrySubmitting(true);
    setEntryError(null);
    try {
      const payload = {
        accountId: entryAccountId,
        ...(entryType === "transfer" ? { toAccountId: entryToAccountId } : {}),
        type: entryType,
        amount: parsed,
        ...(entryType === "revalue" ? { newValue: parsed } : {}),
        ...(entryCategory.trim() ? { category: entryCategory.trim() } : {}),
        description: desc,
        date: new Date().toISOString(),
      };
      await createFinanceTransaction(payload as Parameters<typeof createFinanceTransaction>[0]);
      setEntryModalOpen(false);
      setBannerMessage("Transaction recorded.");
      await loadFinance(true);
    } catch (err) {
      setEntryError(err instanceof Error ? err.message : "Could not record transaction.");
    } finally {
      setEntrySubmitting(false);
    }
  };

  const handleCreateAccount = async () => {
    const trimmedName = accName.trim();
    const parsedBalance = Number.parseFloat(accBalance || "0");
    if (!trimmedName) {
      setAccError("Account name is required.");
      return;
    }
    if (!Number.isFinite(parsedBalance)) {
      setAccError("Starting balance must be a valid number.");
      return;
    }

    setAccSubmitting(true);
    setAccError(null);
    try {
      await createFinanceAccount({
        name: trimmedName,
        type: accType,
        balance: parsedBalance,
        currency: accCurrency.trim().toUpperCase() || primaryCurrency,
      });
      setAccountModalOpen(false);
      setBannerMessage(`Account "${trimmedName}" added.`);
      await loadFinance(true);
    } catch (err) {
      setAccError(err instanceof Error ? err.message : "Could not create account.");
    } finally {
      setAccSubmitting(false);
    }
  };

  const handlePayReminder = async (reminder: FinancialReminderDTO) => {
    const defaultLiquid = accounts.find((a) => {
      const t = a.type.toLowerCase();
      return t !== "investment" && t !== "credit";
    });
    setPayingReminderId(reminder._id);
    setError(null);
    try {
      await payFinancialReminder(reminder._id, defaultLiquid?._id);
      setBannerMessage(`Marked "${reminder.title}" as paid.`);
      await loadFinance(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mark bill as paid.");
    } finally {
      setPayingReminderId(null);
    }
  };

  const renderHeroCard = () => {
    const positiveSavings = wealthMetrics.savingsRate >= 0;
    return (
      <View
        style={[
          styles.heroCard,
          {
            backgroundColor: palette.surfaceContainer,
            borderColor: palette.outlineVariant,
          },
        ]}
      >
        <View style={styles.heroTopRow}>
          <View style={styles.heroTitleBlock}>
            <Text style={[styles.heroEyebrow, { color: palette.onSurfaceVariant }]}>
              TOTAL NET WORTH
            </Text>
            <Text style={[styles.heroAmount, { color: palette.onSurface }]}>
              {formatMoney(wealthMetrics.netWorth, primaryCurrency)}
            </Text>
          </View>

          <View
            style={[
              styles.savingsBadge,
              {
                backgroundColor: positiveSavings
                  ? palette.primaryContainer
                  : palette.errorContainer,
              },
            ]}
          >
            <Ionicons
              name={positiveSavings ? "trending-up" : "trending-down"}
              size={14}
              color={positiveSavings ? palette.primary : palette.error}
            />
            <Text
              style={[
                styles.savingsBadgeText,
                {
                  color: positiveSavings
                    ? palette.onPrimaryContainer
                    : palette.onErrorContainer,
                },
              ]}
            >
              {wealthMetrics.savingsRate.toFixed(1)}% saved
            </Text>
          </View>
        </View>

        <View style={styles.splitHeader}>
          <Text style={[styles.splitLabel, { color: palette.onSurfaceVariant }]}>
            Liquid vs Investments
          </Text>
          <Text style={[styles.splitRatioText, { color: palette.onSurface }]}>
            {wealthMetrics.hasSplitData
              ? `${wealthMetrics.liquidPct.toFixed(0)}% / ${wealthMetrics.investmentPct.toFixed(0)}%`
              : "No balances yet"}
          </Text>
        </View>

        <View style={[styles.splitTrack, { backgroundColor: palette.surfaceContainerHighest }]}>
          <View
            style={[
              styles.splitSegment,
              {
                backgroundColor: palette.primary,
                width: `${wealthMetrics.hasSplitData ? Math.max(4, wealthMetrics.liquidPct) : 50}%`,
              },
            ]}
          />
          <View
            style={[
              styles.splitSegment,
              {
                backgroundColor: palette.tertiary,
                width: `${wealthMetrics.hasSplitData ? Math.max(4, wealthMetrics.investmentPct) : 50}%`,
              },
            ]}
          />
        </View>

        <View style={styles.heroStatsRow}>
          <View style={styles.heroStatItem}>
            <View style={styles.legendRow}>
              <View style={[styles.legendDot, { backgroundColor: palette.primary }]} />
              <Text style={[styles.heroStatLabel, { color: palette.onSurfaceVariant }]}>
                Liquid
              </Text>
            </View>
            <Text style={[styles.heroStatVal, { color: palette.onSurface }]}>
              {formatMoney(wealthMetrics.liquidTotal, primaryCurrency)}
            </Text>
          </View>

          <View style={styles.heroStatItem}>
            <View style={styles.legendRow}>
              <View style={[styles.legendDot, { backgroundColor: palette.tertiary }]} />
              <Text style={[styles.heroStatLabel, { color: palette.onSurfaceVariant }]}>
                Investments
              </Text>
            </View>
            <Text style={[styles.heroStatVal, { color: palette.onSurface }]}>
              {formatMoney(wealthMetrics.investmentTotal, primaryCurrency)}
            </Text>
          </View>
        </View>

        <View style={[styles.cashflowStrip, { borderTopColor: palette.outlineVariant }]}>
          <View style={styles.cashflowCol}>
            <Text style={[styles.cashflowLabel, { color: palette.onSurfaceVariant }]}>Inflow</Text>
            <Text style={[styles.cashflowVal, { color: palette.success }]}>
              +{formatMoney(wealthMetrics.liquidIncome, primaryCurrency)}
            </Text>
          </View>
          <View style={styles.cashflowCol}>
            <Text style={[styles.cashflowLabel, { color: palette.onSurfaceVariant }]}>Outflow</Text>
            <Text style={[styles.cashflowVal, { color: palette.error }]}>
              -{formatMoney(wealthMetrics.liquidExpense, primaryCurrency)}
            </Text>
          </View>
        </View>
      </View>
    );
  };

  const renderOverviewTab = () => (
    <View style={styles.sectionStack}>
      <View style={styles.sectionHeaderRow}>
        <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>Account Groups</Text>
        <Pressable
          onPress={() => openEntryModal("expense")}
          style={[styles.primaryPillBtn, { backgroundColor: palette.primary }]}
        >
          <Ionicons name="add" size={16} color={palette.onPrimary} />
          <Text style={[styles.primaryPillBtnText, { color: palette.onPrimary }]}>Entry</Text>
        </Pressable>
      </View>

      {accountGroups.length === 0 ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant },
          ]}
        >
          <Ionicons name="wallet-outline" size={24} color={palette.onSurfaceVariant} />
          <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>No accounts yet</Text>
          <Text style={[styles.emptySubtitle, { color: palette.onSurfaceVariant }]}>
            Add a cash, bank, mobile wallet, or investment account to track balances.
          </Text>
          <Pressable
            onPress={openAccountModal}
            style={[styles.secondaryPillBtn, { backgroundColor: palette.primaryContainer }]}
          >
            <Text style={[styles.secondaryPillText, { color: palette.onPrimaryContainer }]}>
              + Add Account
            </Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.groupGrid}>
          {accountGroups.map((grp) => (
            <Pressable
              key={grp.group}
              onPress={() => setActiveTab("accounts")}
              style={[
                styles.groupCard,
                {
                  backgroundColor: palette.surfaceContainerLow,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <View style={styles.groupCardTop}>
                <View style={[styles.iconBox, { backgroundColor: palette.primaryContainer }]}>
                  <Ionicons name={grp.icon} size={18} color={palette.primary} />
                </View>
                <Text style={[styles.groupCount, { color: palette.onSurfaceVariant }]}>
                  {grp.count} {grp.count === 1 ? "acct" : "accts"}
                </Text>
              </View>
              <Text style={[styles.groupName, { color: palette.onSurfaceVariant }]} numberOfLines={1}>
                {grp.group}
              </Text>
              <Text style={[styles.groupTotal, { color: palette.onSurface }]} numberOfLines={1}>
                {formatMoney(toDecimal(grp.totalCents), primaryCurrency)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      <View style={styles.sectionHeaderRow}>
        <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>Recent Transactions</Text>
        <Text style={[styles.sectionMeta, { color: palette.onSurfaceVariant }]}>
          {transactions.length} total
        </Text>
      </View>

      {transactions.length === 0 ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant },
          ]}
        >
          <Ionicons name="receipt-outline" size={24} color={palette.onSurfaceVariant} />
          <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>No transactions yet</Text>
          <Text style={[styles.emptySubtitle, { color: palette.onSurfaceVariant }]}>
            Tap + Entry above to log income, expenses, transfers, or revaluations.
          </Text>
        </View>
      ) : (
        <View style={styles.listStack}>
          {transactions.slice(0, 20).map((tx) => {
            const isIncome = tx.type === "income";
            const isExpense = tx.type === "expense";
            const isTransfer = tx.type === "transfer";
            const iconName: keyof typeof Ionicons.glyphMap = isIncome
              ? "arrow-down-circle-outline"
              : isExpense
                ? "arrow-up-circle-outline"
                : isTransfer
                  ? "swap-horizontal-outline"
                  : "analytics-outline";
            const accent = isIncome
              ? palette.success
              : isExpense
                ? palette.error
                : isTransfer
                  ? palette.primary
                  : palette.tertiary;
            const prefix = isIncome ? "+" : isExpense ? "-" : "";
            const accountLabel = resolveTxAccountName(tx.accountId, accountsMap);

            return (
              <View
                key={tx._id}
                style={[
                  styles.rowCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <View style={[styles.iconBox, { backgroundColor: palette.surfaceContainerHigh }]}>
                  <Ionicons name={iconName} size={20} color={accent} />
                </View>
                <View style={styles.rowCenter}>
                  <Text style={[styles.rowTitle, { color: palette.onSurface }]} numberOfLines={1}>
                    {tx.description || tx.category || tx.type}
                  </Text>
                  <Text
                    style={[styles.rowSubtitle, { color: palette.onSurfaceVariant }]}
                    numberOfLines={1}
                  >
                    {accountLabel}
                    {tx.category ? ` • ${tx.category}` : ""}
                    {` • ${formatShortDate(tx.date)}`}
                  </Text>
                </View>
                <Text style={[styles.rowAmount, { color: accent }]}>
                  {prefix}
                  {formatMoney(tx.amount, primaryCurrency)}
                </Text>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );

  const renderAccountsTab = () => (
    <View style={styles.sectionStack}>
      <View style={styles.sectionHeaderRow}>
        <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
          Your Accounts ({accounts.length})
        </Text>
        <Pressable
          onPress={openAccountModal}
          style={[styles.primaryPillBtn, { backgroundColor: palette.primary }]}
        >
          <Ionicons name="add" size={16} color={palette.onPrimary} />
          <Text style={[styles.primaryPillBtnText, { color: palette.onPrimary }]}>
            Add Account
          </Text>
        </Pressable>
      </View>

      {accounts.length === 0 ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant },
          ]}
        >
          <Ionicons name="card-outline" size={24} color={palette.onSurfaceVariant} />
          <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
            No accounts configured
          </Text>
          <Text style={[styles.emptySubtitle, { color: palette.onSurfaceVariant }]}>
            Create your first Cash, Bank, Mobile Wallet, Credit Card, or Investment account.
          </Text>
        </View>
      ) : (
        <View style={styles.listStack}>
          {accounts.map((acc) => {
            const meta = getAccountTypeMeta(acc.type);
            const cur = acc.currency || primaryCurrency;
            const isLow =
              typeof acc.lowBalanceThreshold === "number" &&
              acc.lowBalanceThreshold > 0 &&
              acc.balance <= acc.lowBalanceThreshold;
            return (
              <View
                key={acc._id}
                style={[
                  styles.accountCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: isLow ? palette.warning : palette.outlineVariant,
                  },
                ]}
              >
                <View style={[styles.iconBox, { backgroundColor: palette.primaryContainer }]}>
                  <Ionicons name={meta.icon} size={20} color={palette.primary} />
                </View>
                <View style={styles.rowCenter}>
                  <View style={styles.titlePillRow}>
                    <Text style={[styles.rowTitle, { color: palette.onSurface }]} numberOfLines={1}>
                      {acc.name}
                    </Text>
                    <View
                      style={[
                        styles.smallBadge,
                        { backgroundColor: palette.surfaceContainerHighest },
                      ]}
                    >
                      <Text style={[styles.smallBadgeText, { color: palette.onSurfaceVariant }]}>
                        {meta.label}
                      </Text>
                    </View>
                  </View>
                  <Text style={[styles.rowSubtitle, { color: palette.onSurfaceVariant }]}>
                    {acc.institution ? `${acc.institution} • ` : ""}
                    {cur}
                    {isLow ? " • Low balance" : ""}
                  </Text>
                </View>
                <Text
                  style={[
                    styles.accountBalance,
                    { color: acc.balance < 0 ? palette.error : palette.onSurface },
                  ]}
                >
                  {formatMoney(acc.balance, cur)}
                </Text>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );

  const renderInvestmentsTab = () => {
    const pnlPositive = wealthMetrics.unrealizedPnl >= 0;
    return (
      <View style={styles.sectionStack}>
        <View
          style={[
            styles.portfolioCard,
            {
              backgroundColor: palette.surfaceContainerLow,
              borderColor: palette.outlineVariant,
            },
          ]}
        >
          <View style={styles.portfolioRow}>
            <View>
              <Text style={[styles.heroEyebrow, { color: palette.onSurfaceVariant }]}>
                HOLDINGS VALUE
              </Text>
              <Text style={[styles.portfolioVal, { color: palette.onSurface }]}>
                {formatMoney(wealthMetrics.holdingsMarketValue, primaryCurrency)}
              </Text>
            </View>
            <View
              style={[
                styles.pnlBadge,
                {
                  backgroundColor: pnlPositive
                    ? palette.primaryContainer
                    : palette.errorContainer,
                },
              ]}
            >
              <Text
                style={[
                  styles.pnlBadgeText,
                  {
                    color: pnlPositive ? palette.onPrimaryContainer : palette.onErrorContainer,
                  },
                ]}
              >
                {pnlPositive ? "+" : ""}
                {formatMoney(wealthMetrics.unrealizedPnl, primaryCurrency)} (
                {pnlPositive ? "+" : ""}
                {wealthMetrics.unrealizedPct.toFixed(1)}%)
              </Text>
            </View>
          </View>
          <Text style={[styles.rowSubtitle, { color: palette.onSurfaceVariant }]}>
            Cost Basis: {formatMoney(wealthMetrics.holdingsCostBasis, primaryCurrency)}
          </Text>
        </View>

        <View style={styles.sectionHeaderRow}>
          <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
            Holdings ({investments.length})
          </Text>
        </View>

        {investments.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant },
            ]}
          >
            <Ionicons name="pie-chart-outline" size={24} color={palette.onSurfaceVariant} />
            <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>No holdings yet</Text>
            <Text style={[styles.emptySubtitle, { color: palette.onSurfaceVariant }]}>
              Your stocks, ETFs, crypto, and funds will appear here with live unrealized P&L.
            </Text>
          </View>
        ) : (
          <View style={styles.listStack}>
            {investments.map((inv) => {
              const displayName = inv.name || inv.assetName || inv.symbol || "Holding";
              const displaySymbol =
                inv.symbol || inv.ticker || (inv.assetType || "ASSET").slice(0, 5).toUpperCase();
              const qty = Number.isFinite(inv.quantity) ? inv.quantity : 0;
              const avgBuy =
                typeof inv.averageBuyPrice === "number"
                  ? inv.averageBuyPrice
                  : typeof inv.averageCost === "number"
                    ? inv.averageCost
                    : 0;
              const curPrice = Number.isFinite(inv.currentPrice) ? inv.currentPrice : 0;
              const cur = inv.currency || primaryCurrency;

              const marketCents = Math.round(qty * toCents(curPrice));
              const basisCents = Math.round(qty * toCents(avgBuy));
              const pnl = toDecimal(marketCents - basisCents);
              const marketVal = toDecimal(marketCents);
              const pnlPct =
                basisCents > 0 ? Math.round(((marketCents - basisCents) / basisCents) * 1000) / 10 : 0;
              const isGain = pnl >= 0;

              return (
                <View
                  key={inv._id}
                  style={[
                    styles.holdingCard,
                    {
                      backgroundColor: palette.surfaceContainerLow,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <View style={styles.holdingTop}>
                    <View style={styles.holdingIdentity}>
                      <View
                        style={[
                          styles.symbolBadge,
                          { backgroundColor: palette.tertiaryContainer },
                        ]}
                      >
                        <Text style={[styles.symbolText, { color: palette.tertiary }]}>
                          {displaySymbol}
                        </Text>
                      </View>
                      <View style={styles.rowCenter}>
                        <Text
                          style={[styles.rowTitle, { color: palette.onSurface }]}
                          numberOfLines={1}
                        >
                          {displayName}
                        </Text>
                        <Text style={[styles.rowSubtitle, { color: palette.onSurfaceVariant }]}>
                          {qty} units{inv.assetType ? ` • ${inv.assetType}` : ""}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.holdingRight}>
                      <Text style={[styles.rowTitle, { color: palette.onSurface }]}>
                        {formatMoney(marketVal, cur)}
                      </Text>
                      <View
                        style={[
                          styles.pnlPill,
                          {
                            backgroundColor: isGain
                              ? palette.primaryContainer
                              : palette.errorContainer,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.pnlPillText,
                            {
                              color: isGain ? palette.success : palette.error,
                            },
                          ]}
                        >
                          {isGain ? "+" : ""}
                          {formatMoney(pnl, cur)} ({isGain ? "+" : ""}
                          {pnlPct.toFixed(1)}%)
                        </Text>
                      </View>
                    </View>
                  </View>

                  <View style={[styles.holdingMetaRow, { borderTopColor: palette.outlineVariant }]}>
                    <Text style={[styles.holdingMetaText, { color: palette.onSurfaceVariant }]}>
                      Avg Buy: {formatMoney(avgBuy, cur)}
                    </Text>
                    <Text style={[styles.holdingMetaText, { color: palette.onSurfaceVariant }]}>
                      Current: {formatMoney(curPrice, cur)}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>
    );
  };

  const renderBillsTab = () => (
    <View style={styles.sectionStack}>
      <View style={styles.sectionHeaderRow}>
        <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
          Upcoming Bills & Reminders ({reminders.length})
        </Text>
      </View>

      {reminders.length === 0 ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant },
          ]}
        >
          <Ionicons name="calendar-outline" size={24} color={palette.onSurfaceVariant} />
          <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>No upcoming bills</Text>
          <Text style={[styles.emptySubtitle, { color: palette.onSurfaceVariant }]}>
            Financial reminders and scheduled bills appear here for one-tap payment.
          </Text>
        </View>
      ) : (
        <View style={styles.listStack}>
          {reminders.map((rem) => {
            const isPaid = (rem.status || "").toLowerCase() === "paid";
            const isOverdue = (rem.status || "").toLowerCase() === "overdue";
            const isPaying = payingReminderId === rem._id;
            return (
              <View
                key={rem._id}
                style={[
                  styles.billCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: isOverdue ? palette.error : palette.outlineVariant,
                  },
                ]}
              >
                <View style={styles.billTop}>
                  <View style={styles.rowCenter}>
                    <Text style={[styles.rowTitle, { color: palette.onSurface }]} numberOfLines={1}>
                      {rem.title}
                    </Text>
                    <Text style={[styles.rowSubtitle, { color: palette.onSurfaceVariant }]}>
                      Due {formatShortDate(rem.nextDueDate)}
                      {rem.frequency && rem.frequency !== "none" ? ` • ${rem.frequency}` : ""}
                      {rem.category ? ` • ${rem.category}` : ""}
                    </Text>
                  </View>
                  <Text style={[styles.rowTitle, { color: palette.onSurface }]}>
                    {formatMoney(rem.amount, primaryCurrency)}
                  </Text>
                </View>

                <View style={styles.billFooter}>
                  <View
                    style={[
                      styles.smallBadge,
                      {
                        backgroundColor: isPaid
                          ? palette.primaryContainer
                          : isOverdue
                            ? palette.errorContainer
                            : palette.surfaceContainerHighest,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.smallBadgeText,
                        {
                          color: isPaid
                            ? palette.success
                            : isOverdue
                              ? palette.error
                              : palette.onSurfaceVariant,
                        },
                      ]}
                    >
                      {(rem.status || "pending").toUpperCase()}
                    </Text>
                  </View>

                  {!isPaid && (
                    <Pressable
                      onPress={() => void handlePayReminder(rem)}
                      disabled={isPaying}
                      style={[
                        styles.markPaidBtn,
                        {
                          backgroundColor: palette.primary,
                          opacity: isPaying ? 0.65 : 1,
                        },
                      ]}
                    >
                      {isPaying ? (
                        <ActivityIndicator size="small" color={palette.onPrimary} />
                      ) : (
                        <>
                          <Ionicons name="checkmark-circle-outline" size={15} color={palette.onPrimary} />
                          <Text style={[styles.markPaidText, { color: palette.onPrimary }]}>
                            Mark Paid
                          </Text>
                        </>
                      )}
                    </Pressable>
                  )}
                </View>
              </View>
            );
          })}
        </View>
      )}

      <View style={styles.sectionHeaderRow}>
        <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
          Invoices ({invoices.length})
        </Text>
      </View>

      {invoices.length === 0 ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant },
          ]}
        >
          <Ionicons name="document-text-outline" size={24} color={palette.onSurfaceVariant} />
          <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>No invoices yet</Text>
          <Text style={[styles.emptySubtitle, { color: palette.onSurfaceVariant }]}>
            Issued and paid invoices with QR verification tokens will show here.
          </Text>
        </View>
      ) : (
        <View style={styles.listStack}>
          {invoices.map((inv) => {
            const st = (inv.status || "draft").toLowerCase();
            const badgeBg =
              st === "paid"
                ? palette.primaryContainer
                : st === "issued"
                  ? palette.secondaryContainer
                  : st === "voided"
                    ? palette.errorContainer
                    : palette.surfaceContainerHighest;
            const badgeFg =
              st === "paid"
                ? palette.success
                : st === "issued"
                  ? palette.onSecondaryContainer
                  : st === "voided"
                    ? palette.error
                    : palette.onSurfaceVariant;

            return (
              <View
                key={inv._id}
                style={[
                  styles.invoiceCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <View style={styles.billTop}>
                  <View style={styles.rowCenter}>
                    <View style={styles.titlePillRow}>
                      <Text style={[styles.rowTitle, { color: palette.onSurface }]}>
                        {inv.invoiceNumber}
                      </Text>
                      <View style={[styles.smallBadge, { backgroundColor: badgeBg }]}>
                        <Text style={[styles.smallBadgeText, { color: badgeFg }]}>
                          {st.toUpperCase()}
                        </Text>
                      </View>
                    </View>
                    <Text style={[styles.rowSubtitle, { color: palette.onSurfaceVariant }]}>
                      {inv.clientName} • Issued {formatShortDate(inv.issueDate)}
                      {inv.dueDate ? ` • Due ${formatShortDate(inv.dueDate)}` : ""}
                    </Text>
                  </View>
                  <Text style={[styles.rowTitle, { color: palette.onSurface }]}>
                    {formatMoney(inv.totalAmount, inv.currency || primaryCurrency)}
                  </Text>
                </View>

                {Boolean(inv.qrVerificationToken) && (
                  <View
                    style={[
                      styles.qrTokenBox,
                      {
                        backgroundColor: palette.surfaceContainer,
                        borderColor: palette.outlineVariant,
                      },
                    ]}
                  >
                    <Ionicons name="qr-code-outline" size={16} color={palette.primary} />
                    <Text
                      style={[styles.qrTokenText, { color: palette.onSurfaceVariant }]}
                      numberOfLines={1}
                      selectable
                    >
                      Verify Token: {inv.qrVerificationToken}
                    </Text>
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]} edges={onBack ? ["top", "bottom"] : []}>
      <View style={[styles.header, { borderBottomColor: palette.outlineVariant }]}>
        <View style={styles.headerLeft}>
          {onBack && (
            <Pressable
              onPress={onBack}
              style={[styles.iconBtn, { backgroundColor: palette.surfaceContainer }]}
            >
              <Ionicons name="arrow-back" size={20} color={palette.onSurface} />
            </Pressable>
          )}
          <View>
            <Text style={[styles.headerTitle, { color: palette.onSurface }]}>
              Money & Investments
            </Text>
            <Text style={[styles.headerSub, { color: palette.onSurfaceVariant }]}>
              Net worth, accounts, holdings & bills
            </Text>
          </View>
        </View>

        <View style={styles.headerActions}>
          <Pressable
            onPress={() => openEntryModal("expense")}
            style={[styles.headerCta, { backgroundColor: palette.primaryContainer }]}
          >
            <Ionicons name="add" size={18} color={palette.onPrimaryContainer} />
            <Text style={[styles.headerCtaText, { color: palette.onPrimaryContainer }]}>
              Entry
            </Text>
          </Pressable>
        </View>
      </View>

      {bannerMessage && (
        <Pressable
          onPress={() => setBannerMessage(null)}
          style={[
            styles.bannerBox,
            { backgroundColor: palette.primaryContainer, borderColor: palette.primary },
          ]}
        >
          <Ionicons name="checkmark-circle" size={16} color={palette.primary} />
          <Text style={[styles.bannerText, { color: palette.onPrimaryContainer }]}>
            {bannerMessage}
          </Text>
          <Ionicons name="close" size={16} color={palette.onPrimaryContainer} />
        </Pressable>
      )}

      {error && (
        <View
          style={[
            styles.bannerBox,
            { backgroundColor: palette.errorContainer, borderColor: palette.error },
          ]}
        >
          <Ionicons name="alert-circle" size={16} color={palette.error} />
          <Text style={[styles.bannerText, { color: palette.onErrorContainer }]}>{error}</Text>
          <Pressable onPress={() => void loadFinance(false)}>
            <Text style={[styles.retryLink, { color: palette.error }]}>Retry</Text>
          </Pressable>
        </View>
      )}

      {loading ? (
        <View style={styles.loaderWrap}>
          <ActivityIndicator size="large" color={palette.primary} />
          <Text style={[styles.loaderText, { color: palette.onSurfaceVariant }]}>
            Loading financial overview...
          </Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadFinance(true)}
              tintColor={palette.primary}
            />
          }
        >
          {renderHeroCard()}

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.subTabRow}
          >
            {SUB_TABS.map((tabItem) => {
              const selected = activeTab === tabItem.key;
              return (
                <Pressable
                  key={tabItem.key}
                  onPress={() => setActiveTab(tabItem.key)}
                  style={[
                    styles.subTabPill,
                    {
                      backgroundColor: selected
                        ? palette.primaryContainer
                        : palette.surfaceContainer,
                      borderColor: selected ? palette.primary : palette.outlineVariant,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.subTabText,
                      {
                        color: selected
                          ? palette.onPrimaryContainer
                          : palette.onSurfaceVariant,
                      },
                    ]}
                  >
                    {tabItem.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {activeTab === "overview" && renderOverviewTab()}
          {activeTab === "accounts" && renderAccountsTab()}
          {activeTab === "investments" && renderInvestmentsTab()}
          {activeTab === "bills" && renderBillsTab()}
        </ScrollView>
      )}

      {/* + Entry Modal */}
      <Modal
        visible={entryModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setEntryModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalSheet,
              { backgroundColor: palette.surface, borderColor: palette.outlineVariant },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
                New Finance Entry
              </Text>
              <Pressable onPress={() => setEntryModalOpen(false)}>
                <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
              {entryError && (
                <View
                  style={[
                    styles.bannerBox,
                    { backgroundColor: palette.errorContainer, borderColor: palette.error },
                  ]}
                >
                  <Ionicons name="warning" size={16} color={palette.error} />
                  <Text style={[styles.bannerText, { color: palette.onErrorContainer }]}>
                    {entryError}
                  </Text>
                </View>
              )}

              <Text style={[styles.inputLabel, { color: palette.onSurfaceVariant }]}>Type</Text>
              <View style={styles.chipRow}>
                {(["income", "expense", "transfer", "revalue"] as EntryType[]).map((t) => {
                  const selected = entryType === t;
                  return (
                    <Pressable
                      key={t}
                      onPress={() => setEntryType(t)}
                      style={[
                        styles.choiceChip,
                        {
                          backgroundColor: selected
                            ? palette.primaryContainer
                            : palette.surfaceContainer,
                          borderColor: selected ? palette.primary : palette.outlineVariant,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.choiceChipText,
                          {
                            color: selected
                              ? palette.onPrimaryContainer
                              : palette.onSurfaceVariant,
                          },
                        ]}
                      >
                        {t.charAt(0).toUpperCase() + t.slice(1)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[styles.inputLabel, { color: palette.onSurfaceVariant }]}>
                {entryType === "transfer" ? "From Account" : "Account"}
              </Text>
              {accounts.length === 0 ? (
                <Text style={[styles.helperText, { color: palette.error }]}>
                  Create an account first in the Accounts tab.
                </Text>
              ) : (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.chipRow}
                >
                  {accounts.map((acc) => {
                    const selected = entryAccountId === acc._id;
                    return (
                      <Pressable
                        key={acc._id}
                        onPress={() => setEntryAccountId(acc._id)}
                        style={[
                          styles.choiceChip,
                          {
                            backgroundColor: selected
                              ? palette.primaryContainer
                              : palette.surfaceContainer,
                            borderColor: selected ? palette.primary : palette.outlineVariant,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.choiceChipText,
                            {
                              color: selected
                                ? palette.onPrimaryContainer
                                : palette.onSurfaceVariant,
                            },
                          ]}
                        >
                          {acc.name} ({formatMoney(acc.balance, acc.currency || primaryCurrency)})
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )}

              {entryType === "transfer" && (
                <>
                  <Text style={[styles.inputLabel, { color: palette.onSurfaceVariant }]}>
                    To Account
                  </Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.chipRow}
                  >
                    {accounts
                      .filter((a) => a._id !== entryAccountId)
                      .map((acc) => {
                        const selected = entryToAccountId === acc._id;
                        return (
                          <Pressable
                            key={acc._id}
                            onPress={() => setEntryToAccountId(acc._id)}
                            style={[
                              styles.choiceChip,
                              {
                                backgroundColor: selected
                                  ? palette.primaryContainer
                                  : palette.surfaceContainer,
                                borderColor: selected ? palette.primary : palette.outlineVariant,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.choiceChipText,
                                {
                                  color: selected
                                    ? palette.onPrimaryContainer
                                    : palette.onSurfaceVariant,
                                },
                              ]}
                            >
                              {acc.name}
                            </Text>
                          </Pressable>
                        );
                      })}
                  </ScrollView>
                </>
              )}

              <Text style={[styles.inputLabel, { color: palette.onSurfaceVariant }]}>
                {entryType === "revalue" ? "New Market Value" : "Amount"}
              </Text>
              <TextInput
                value={entryAmount}
                onChangeText={setEntryAmount}
                placeholder="0.00"
                placeholderTextColor={palette.onSurfaceVariant}
                keyboardType="decimal-pad"
                style={[
                  styles.modalInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />

              {entryPreview && (
                <View
                  style={[
                    styles.previewBox,
                    {
                      backgroundColor: palette.surfaceContainerHigh,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Text style={[styles.previewLabel, { color: palette.onSurfaceVariant }]}>
                    {entryPreview.label}
                  </Text>
                  <Text style={[styles.previewVal, { color: palette.primary }]}>
                    {entryPreview.value}
                  </Text>
                </View>
              )}

              <Text style={[styles.inputLabel, { color: palette.onSurfaceVariant }]}>
                Category (optional)
              </Text>
              <TextInput
                value={entryCategory}
                onChangeText={setEntryCategory}
                placeholder="e.g. Salary, Groceries, Utilities"
                placeholderTextColor={palette.onSurfaceVariant}
                style={[
                  styles.modalInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />

              <Text style={[styles.inputLabel, { color: palette.onSurfaceVariant }]}>
                Description
              </Text>
              <TextInput
                value={entryDescription}
                onChangeText={setEntryDescription}
                placeholder="What is this transaction for?"
                placeholderTextColor={palette.onSurfaceVariant}
                style={[
                  styles.modalInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />

              <Pressable
                onPress={() => void handleSubmitEntry()}
                disabled={entrySubmitting}
                style={[
                  styles.submitBtn,
                  { backgroundColor: palette.primary, opacity: entrySubmitting ? 0.65 : 1 },
                ]}
              >
                {entrySubmitting ? (
                  <ActivityIndicator color={palette.onPrimary} />
                ) : (
                  <Text style={[styles.submitBtnText, { color: palette.onPrimary }]}>
                    Save Entry
                  </Text>
                )}
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* + Add Account Modal */}
      <Modal
        visible={accountModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setAccountModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalSheet,
              { backgroundColor: palette.surface, borderColor: palette.outlineVariant },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.onSurface }]}>Add Account</Text>
              <Pressable onPress={() => setAccountModalOpen(false)}>
                <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
              {accError && (
                <View
                  style={[
                    styles.bannerBox,
                    { backgroundColor: palette.errorContainer, borderColor: palette.error },
                  ]}
                >
                  <Ionicons name="warning" size={16} color={palette.error} />
                  <Text style={[styles.bannerText, { color: palette.onErrorContainer }]}>
                    {accError}
                  </Text>
                </View>
              )}

              <Text style={[styles.inputLabel, { color: palette.onSurfaceVariant }]}>
                Account Name
              </Text>
              <TextInput
                value={accName}
                onChangeText={setAccName}
                placeholder="e.g. Main Checking, Wallet"
                placeholderTextColor={palette.onSurfaceVariant}
                style={[
                  styles.modalInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />

              <Text style={[styles.inputLabel, { color: palette.onSurfaceVariant }]}>
                Account Type
              </Text>
              <View style={styles.chipRow}>
                {ACCOUNT_TYPE_OPTIONS.map((opt) => {
                  const selected = accType === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      onPress={() => setAccType(opt.value)}
                      style={[
                        styles.choiceChip,
                        {
                          backgroundColor: selected
                            ? palette.primaryContainer
                            : palette.surfaceContainer,
                          borderColor: selected ? palette.primary : palette.outlineVariant,
                        },
                      ]}
                    >
                      <Ionicons
                        name={opt.icon}
                        size={14}
                        color={selected ? palette.onPrimaryContainer : palette.onSurfaceVariant}
                      />
                      <Text
                        style={[
                          styles.choiceChipText,
                          {
                            color: selected
                              ? palette.onPrimaryContainer
                              : palette.onSurfaceVariant,
                          },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[styles.inputLabel, { color: palette.onSurfaceVariant }]}>
                Starting Balance
              </Text>
              <TextInput
                value={accBalance}
                onChangeText={setAccBalance}
                placeholder="0.00"
                placeholderTextColor={palette.onSurfaceVariant}
                keyboardType="decimal-pad"
                style={[
                  styles.modalInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />

              <Text style={[styles.inputLabel, { color: palette.onSurfaceVariant }]}>Currency</Text>
              <View style={styles.chipRow}>
                {CURRENCY_PRESETS.map((cur) => {
                  const selected = accCurrency.toUpperCase() === cur;
                  return (
                    <Pressable
                      key={cur}
                      onPress={() => setAccCurrency(cur)}
                      style={[
                        styles.choiceChip,
                        {
                          backgroundColor: selected
                            ? palette.primaryContainer
                            : palette.surfaceContainer,
                          borderColor: selected ? palette.primary : palette.outlineVariant,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.choiceChipText,
                          {
                            color: selected
                              ? palette.onPrimaryContainer
                              : palette.onSurfaceVariant,
                          },
                        ]}
                      >
                        {cur}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <TextInput
                value={accCurrency}
                onChangeText={setAccCurrency}
                placeholder="BDT"
                placeholderTextColor={palette.onSurfaceVariant}
                autoCapitalize="characters"
                maxLength={6}
                style={[
                  styles.modalInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />

              <Pressable
                onPress={() => void handleCreateAccount()}
                disabled={accSubmitting}
                style={[
                  styles.submitBtn,
                  { backgroundColor: palette.primary, opacity: accSubmitting ? 0.65 : 1 },
                ]}
              >
                {accSubmitting ? (
                  <ActivityIndicator color={palette.onPrimary} />
                ) : (
                  <Text style={[styles.submitBtnText, { color: palette.onPrimary }]}>
                    Create Account
                  </Text>
                )}
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: { fontSize: 17, fontWeight: "800" },
  headerSub: { fontSize: 11 },
  headerActions: { flexDirection: "row", gap: 8 },
  headerCta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 36,
  },
  headerCtaText: { fontSize: 13, fontWeight: "700" },
  bannerBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 14,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
  },
  bannerText: { flex: 1, fontSize: 12, fontWeight: "600" },
  retryLink: { fontSize: 12, fontWeight: "800" },
  loaderWrap: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10 },
  loaderText: { fontSize: 13 },
  scrollContent: { padding: 14, gap: 14, paddingBottom: 32 },
  heroCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
  heroTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 8,
  },
  heroTitleBlock: { flex: 1, gap: 4 },
  heroEyebrow: { fontSize: 11, fontWeight: "700", letterSpacing: 0.7 },
  heroAmount: { fontSize: 28, fontWeight: "800" },
  savingsBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  savingsBadgeText: { fontSize: 12, fontWeight: "700" },
  splitHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  splitLabel: { fontSize: 12, fontWeight: "600" },
  splitRatioText: { fontSize: 12, fontWeight: "700" },
  splitTrack: {
    height: 10,
    borderRadius: 6,
    overflow: "hidden",
    flexDirection: "row",
  },
  splitSegment: { height: "100%" },
  heroStatsRow: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  heroStatItem: { flex: 1, gap: 3 },
  legendRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  heroStatLabel: { fontSize: 11, fontWeight: "600" },
  heroStatVal: { fontSize: 15, fontWeight: "700" },
  cashflowStrip: {
    flexDirection: "row",
    borderTopWidth: 1,
    paddingTop: 10,
    gap: 12,
  },
  cashflowCol: { flex: 1, gap: 2 },
  cashflowLabel: { fontSize: 11, fontWeight: "600" },
  cashflowVal: { fontSize: 14, fontWeight: "700" },
  subTabRow: { gap: 8, paddingVertical: 2 },
  subTabPill: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  subTabText: { fontSize: 13, fontWeight: "700" },
  sectionStack: { gap: 12 },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  sectionTitle: { fontSize: 16, fontWeight: "800" },
  sectionMeta: { fontSize: 12, fontWeight: "600" },
  primaryPillBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  primaryPillBtnText: { fontSize: 12, fontWeight: "700" },
  secondaryPillBtn: {
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    marginTop: 4,
  },
  secondaryPillText: { fontSize: 12, fontWeight: "700" },
  groupGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  groupCard: {
    width: "48%",
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 6,
  },
  groupCardTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  groupCount: { fontSize: 11, fontWeight: "600" },
  groupName: { fontSize: 12, fontWeight: "600" },
  groupTotal: { fontSize: 15, fontWeight: "800" },
  listStack: { gap: 10 },
  rowCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
  },
  accountCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  rowCenter: { flex: 1, gap: 3 },
  titlePillRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowTitle: { fontSize: 14, fontWeight: "700", flexShrink: 1 },
  rowSubtitle: { fontSize: 12 },
  rowAmount: { fontSize: 14, fontWeight: "800" },
  accountBalance: { fontSize: 15, fontWeight: "800" },
  smallBadge: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  smallBadgeText: { fontSize: 10, fontWeight: "700" },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
    alignItems: "center",
    gap: 6,
  },
  emptyTitle: { fontSize: 14, fontWeight: "700" },
  emptySubtitle: { fontSize: 12, textAlign: "center", lineHeight: 17 },
  portfolioCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 6,
  },
  portfolioRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  portfolioVal: { fontSize: 22, fontWeight: "800", marginTop: 2 },
  pnlBadge: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5 },
  pnlBadgeText: { fontSize: 12, fontWeight: "700" },
  holdingCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    gap: 10,
  },
  holdingTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 10,
  },
  holdingIdentity: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  symbolBadge: {
    minWidth: 46,
    height: 38,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  symbolText: { fontSize: 12, fontWeight: "800" },
  holdingRight: { alignItems: "flex-end", gap: 4 },
  pnlPill: { borderRadius: 7, paddingHorizontal: 7, paddingVertical: 2 },
  pnlPillText: { fontSize: 11, fontWeight: "700" },
  holdingMetaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderTopWidth: 1,
    paddingTop: 8,
  },
  holdingMetaText: { fontSize: 11, fontWeight: "600" },
  billCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    gap: 10,
  },
  billTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 10,
  },
  billFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  markPaidBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  markPaidText: { fontSize: 12, fontWeight: "700" },
  invoiceCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    gap: 10,
  },
  qrTokenBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  qrTokenText: { flex: 1, fontSize: 11, fontWeight: "600" },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    maxHeight: "88%",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    paddingTop: 16,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  modalTitle: { fontSize: 18, fontWeight: "800" },
  modalBody: { paddingHorizontal: 18, paddingBottom: 28, gap: 10 },
  inputLabel: { fontSize: 12, fontWeight: "700", marginTop: 2 },
  helperText: { fontSize: 12 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choiceChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  choiceChipText: { fontSize: 12, fontWeight: "700" },
  modalInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  previewBox: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 2,
  },
  previewLabel: { fontSize: 11, fontWeight: "600" },
  previewVal: { fontSize: 14, fontWeight: "800" },
  submitBtn: {
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
  },
  submitBtnText: { fontSize: 14, fontWeight: "800" },
});

export default MoneyScreen;
