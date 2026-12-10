import { toCents, toDecimal } from "@/lib/finance";

export type AnalyticsAccountType =
  | "checking"
  | "savings"
  | "credit"
  | "investment"
  | "cash"
  | "mobile"
  | string;

export type InvestmentTxKind = "deposit" | "return" | "withdraw" | "loss" | "transfer";

export interface AnalyticsAccount {
  _id: string;
  name: string;
  type: AnalyticsAccountType;
  currency: string;
  balance: number | string;
}

export interface AnalyticsTransaction {
  _id: string;
  amount: number | string;
  currency?: string;
  date: string;
  description: string;
  type: "income" | "expense" | "transfer";
  investmentAction?: "deposit" | "return" | "withdraw" | "loss";
  accountId:
    | string
    | {
        _id: string;
        name: string;
        type?: AnalyticsAccountType;
        currency?: string;
      };
  toAccountId?:
    | string
    | {
        _id: string;
        name: string;
        type?: AnalyticsAccountType;
        currency?: string;
      };
}

export interface AnalyticsInvestment {
  _id: string;
  assetName: string;
  assetType: string;
  quantity: number | string;
  averageCost: number | string;
  currentPrice: number | string;
  currency: string;
}

export interface AnalyticsInvestmentTx {
  _id: string;
  investmentId:
    | string
    | {
        _id: string;
        assetName?: string;
        assetType?: string;
        currency?: string;
      };
  type: "BUY" | "SELL" | "DIVIDEND" | "FEE" | "SPLIT";
  quantity: number | string;
  unitPrice: number | string;
  fees: number | string;
  amount: number | string;
  currency: string;
  date: string;
  notes?: string;
}

export interface AccountBarPoint {
  id: string;
  name: string;
  type: AnalyticsAccountType;
  bucket: "liquid" | "investment" | "credit";
  currency: string;
  balance: number;
  sharePercent: number;
}

export interface MonthlyCashflowPoint {
  monthKey: string;
  label: string;
  income: number;
  expense: number;
  net: number;
}

export interface InvestmentAllocationPoint {
  id: string;
  name: string;
  kind: "account" | "holding";
  category: string;
  currency: string;
  currentValue: number;
  costBasis: number;
  gainLoss: number;
  roiPercent: number;
  sharePercent: number;
}

export interface MoneyOverviewMetrics {
  primaryCurrency: string;
  liquidCashTotal: number;
  creditBalanceTotal: number;
  investmentAccountsTotal: number;
  holdingsCurrentValue: number;
  holdingsCostBasis: number;
  totalPortfolioValue: number;
  netWorth: number;
  liquidIncome: number;
  liquidExpense: number;
  netCashflow: number;
  savingsRatePercent: number;
  investmentCapitalDeposited: number;
  investmentReturnsEarned: number;
  investmentWithdrawals: number;
  investmentLossesAndFees: number;
  holdingsUnrealizedGain: number;
  totalInvestmentNetReturn: number;
  investmentRoiPercent: number;
  liquidAccounts: AccountBarPoint[];
  investmentAccounts: AccountBarPoint[];
  creditAccounts: AccountBarPoint[];
  allAccountsSeries: AccountBarPoint[];
  wealthSplit: {
    liquidPercent: number;
    investmentPercent: number;
    liquidTotal: number;
    investmentTotal: number;
  };
  monthlyCashflow: MonthlyCashflowPoint[];
  investmentAllocation: InvestmentAllocationPoint[];
}

export interface AccountBalancePoint {
  id: string;
  date: string;
  shortDate: string;
  label: string;
  delta: number;
  balanceAfter: number;
  kind: string;
}

export interface AccountMonthlyActivityPoint {
  monthKey: string;
  label: string;
  primaryIn: number; // Income or Capital Invested
  secondaryIn: number; // 0 or Returns/Dividends
  out: number; // Expense or Withdrawals/Loss
}

export interface AccountAnalyticsResult {
  mode: "investment" | "cashflow";
  currency: string;
  currentBalance: number;
  // Cashflow mode metrics
  totalIncome: number;
  totalExpense: number;
  netFlow: number;
  // Investment mode metrics
  capitalInvested: number;
  returnsEarned: number;
  withdrawals: number;
  lossesAndFees: number;
  netReturn: number;
  roiPercent: number;
  // Shared chart data
  transferInCount: number;
  transferOutCount: number;
  balanceSeries: AccountBalancePoint[];
  monthlySeries: AccountMonthlyActivityPoint[];
}

export function getCurrencySymbol(currency?: string): string {
  switch ((currency || "BDT").toUpperCase()) {
    case "BDT":
      return "৳";
    case "USD":
      return "$";
    case "EUR":
      return "€";
    case "GBP":
      return "£";
    case "INR":
      return "₹";
    default:
      return `${(currency || "BDT").toUpperCase()} `;
  }
}

export function formatMoney(amount: number, currency = "BDT"): string {
  const symbol = getCurrencySymbol(currency);
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString(undefined, {
    minimumFractionDigits: abs % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return amount < 0 ? `-${symbol}${formatted}` : `${symbol}${formatted}`;
}

export function toSafeNumber(value: number | string | null | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function getTxAccountId(tx: AnalyticsTransaction): string {
  if (!tx.accountId) return "";
  return typeof tx.accountId === "string" ? tx.accountId : tx.accountId._id || "";
}

export function getTxAccountType(
  tx: AnalyticsTransaction,
  accountTypeMap: Map<string, AnalyticsAccountType>
): AnalyticsAccountType {
  if (tx.accountId && typeof tx.accountId === "object" && tx.accountId.type) {
    return tx.accountId.type;
  }
  return accountTypeMap.get(getTxAccountId(tx)) || "cash";
}

export function classifyInvestmentTxKind(tx: AnalyticsTransaction): InvestmentTxKind {
  if (tx.type === "transfer") return "transfer";
  if (tx.investmentAction) return tx.investmentAction;

  const desc = (tx.description || "").toLowerCase();
  if (tx.type === "income") {
    if (/(dividend|profit|return|yield|interest|gain|bonus|coupons?)/.test(desc)) {
      return "return";
    }
    return "deposit";
  }

  if (/(fee|loss|commission|tax|charge|drawdown)/.test(desc)) {
    return "loss";
  }
  return "withdraw";
}

function getMonthKeyAndLabel(dateInput: string | Date): { monthKey: string; label: string } {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) {
    return { monthKey: "unknown", label: "N/A" };
  }
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const monthKey = `${year}-${String(month + 1).padStart(2, "0")}`;
  const label = d.toLocaleDateString("en-US", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });
  return { monthKey, label };
}

function buildLastMonthsWindow(count = 6): Array<{ monthKey: string; label: string }> {
  const now = new Date();
  const res: Array<{ monthKey: string; label: string }> = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    res.push(getMonthKeyAndLabel(d));
  }
  return res;
}

export function computeMoneyOverviewMetrics(input: {
  accounts: AnalyticsAccount[];
  transactions: AnalyticsTransaction[];
  investments?: AnalyticsInvestment[];
  investmentTransactions?: AnalyticsInvestmentTx[];
}): MoneyOverviewMetrics {
  const accounts = input.accounts || [];
  const transactions = input.transactions || [];
  const investments = input.investments || [];
  const investmentTransactions = input.investmentTransactions || [];

  const primaryCurrency = accounts[0]?.currency || investments[0]?.currency || "BDT";
  const accountTypeMap = new Map<string, AnalyticsAccountType>();

  let liquidCents = 0;
  let creditCents = 0;
  let investmentAccountsCents = 0;

  for (const acc of accounts) {
    accountTypeMap.set(acc._id, acc.type);
    const balCents = toCents(toSafeNumber(acc.balance));
    if (acc.type === "investment") {
      investmentAccountsCents += balCents;
    } else if (acc.type === "credit") {
      creditCents += balCents;
    } else {
      liquidCents += balCents;
    }
  }

  let holdingsCurrentCents = 0;
  let holdingsCostBasisCents = 0;
  for (const inv of investments) {
    const qty = toSafeNumber(inv.quantity);
    const avgCost = toSafeNumber(inv.averageCost);
    const curPrice = toSafeNumber(inv.currentPrice);
    holdingsCurrentCents += Math.round(qty * curPrice * 100);
    holdingsCostBasisCents += Math.round(qty * avgCost * 100);
  }

  const totalInvestmentCents = investmentAccountsCents + holdingsCurrentCents;
  const totalGrossPositiveCents = Math.max(0, liquidCents + creditCents) + Math.max(0, totalInvestmentCents);

  const accountSeries: AccountBarPoint[] = accounts.map((acc) => {
    const balance = toSafeNumber(acc.balance);
    const bucket: "liquid" | "investment" | "credit" =
      acc.type === "investment" ? "investment" : acc.type === "credit" ? "credit" : "liquid";
    const sharePercent =
      totalGrossPositiveCents > 0
        ? Math.max(0, Math.round((Math.abs(toCents(balance)) / totalGrossPositiveCents) * 1000) / 10)
        : 0;
    return {
      id: acc._id,
      name: acc.name,
      type: acc.type,
      bucket,
      currency: acc.currency || primaryCurrency,
      balance,
      sharePercent,
    };
  });

  // Separate cashflow (strictly non-investment accounts, excluding transfers) vs investment account activity
  let liquidIncomeCents = 0;
  let liquidExpenseCents = 0;
  let invDepositCents = 0;
  let invReturnCents = 0;
  let invWithdrawCents = 0;
  let invLossCents = 0;

  const monthlyMap = new Map<string, { label: string; incomeCents: number; expenseCents: number }>();
  for (const m of buildLastMonthsWindow(6)) {
    monthlyMap.set(m.monthKey, { label: m.label, incomeCents: 0, expenseCents: 0 });
  }

  for (const tx of transactions) {
    const accType = getTxAccountType(tx, accountTypeMap);
    const amtCents = toCents(toSafeNumber(tx.amount));

    if (tx.type === "transfer") {
      // Transfers between liquid accounts or into an investment account are tracked via balances, not expenses/income.
      // Incoming transfer into an investment account counts as capital deposited if destination is investment.
      if (accType === "investment" && (tx.description || "").startsWith("Transfer from:")) {
        invDepositCents += amtCents;
      } else if (accType === "investment" && !(tx.description || "").startsWith("Transfer from:")) {
        invWithdrawCents += amtCents;
      }
      continue;
    }

    if (accType === "investment") {
      const kind = classifyInvestmentTxKind(tx);
      if (kind === "deposit") invDepositCents += amtCents;
      else if (kind === "return") invReturnCents += amtCents;
      else if (kind === "withdraw") invWithdrawCents += amtCents;
      else if (kind === "loss") invLossCents += amtCents;
      continue;
    }

    // Credit card bill payments reduce debt — they are not household income
    if (accType === "credit" && tx.type === "income") {
      continue;
    }

    // Spending / Banking / Cash / Credit cashflow
    if (tx.type === "income") {
      liquidIncomeCents += amtCents;
    } else if (tx.type === "expense") {
      liquidExpenseCents += amtCents;
    }

    const { monthKey, label } = getMonthKeyAndLabel(tx.date);
    const bucket = monthlyMap.get(monthKey);
    if (bucket) {
      if (tx.type === "income") bucket.incomeCents += amtCents;
      else if (tx.type === "expense") bucket.expenseCents += amtCents;
    } else if (monthKey !== "unknown") {
      // Include historical months if within recent dataset only if not older than window? Keep window clean + prepend/sort
      monthlyMap.set(monthKey, {
        label,
        incomeCents: tx.type === "income" ? amtCents : 0,
        expenseCents: tx.type === "expense" ? amtCents : 0,
      });
    }
  }

  // Add dividend & fee transactions from InvestmentTransaction holdings ledger
  for (const itx of investmentTransactions) {
    const amtCents = toCents(toSafeNumber(itx.amount));
    if (itx.type === "DIVIDEND") invReturnCents += amtCents;
    else if (itx.type === "FEE") invLossCents += amtCents;
  }

  const monthlyCashflow: MonthlyCashflowPoint[] = Array.from(monthlyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([monthKey, val]) => ({
      monthKey,
      label: val.label,
      income: toDecimal(val.incomeCents),
      expense: toDecimal(val.expenseCents),
      net: toDecimal(val.incomeCents - val.expenseCents),
    }));

  const holdingsUnrealizedGainCents = holdingsCurrentCents - holdingsCostBasisCents;
  const totalInvestedCapitalCents = invDepositCents + holdingsCostBasisCents;
  const totalNetReturnCents = holdingsUnrealizedGainCents + invReturnCents - invLossCents;
  const roiBaseCents = totalInvestedCapitalCents > 0 ? totalInvestedCapitalCents : investmentAccountsCents;
  const investmentRoiPercent =
    roiBaseCents > 0 ? Math.round((totalNetReturnCents / roiBaseCents) * 1000) / 10 : 0;

  const liquidAndCreditCents = liquidCents + creditCents;
  const netWorthCents = liquidAndCreditCents + totalInvestmentCents;

  const splitDenominator = Math.max(0, liquidAndCreditCents) + Math.max(0, totalInvestmentCents);
  const liquidPercent =
    splitDenominator > 0
      ? Math.round((Math.max(0, liquidAndCreditCents) / splitDenominator) * 1000) / 10
      : 0;
  const investmentPercent =
    splitDenominator > 0 ? Math.round((100 - liquidPercent) * 10) / 10 : 0;

  // Build Investment Allocation series across both Investment Accounts and Asset Holdings
  const invAllocRaw: Array<Omit<InvestmentAllocationPoint, "sharePercent">> = [
    ...accounts
      .filter((a) => a.type === "investment")
      .map((a) => {
        const val = toSafeNumber(a.balance);
        return {
          id: a._id,
          name: a.name,
          kind: "account" as const,
          category: "Investment Account",
          currency: a.currency || primaryCurrency,
          currentValue: val,
          costBasis: val,
          gainLoss: 0,
          roiPercent: 0,
        };
      }),
    ...investments.map((inv) => {
      const qty = toSafeNumber(inv.quantity);
      const cur = toDecimal(Math.round(qty * toSafeNumber(inv.currentPrice) * 100));
      const basis = toDecimal(Math.round(qty * toSafeNumber(inv.averageCost) * 100));
      const gain = toDecimal(toCents(cur) - toCents(basis));
      const roi = basis > 0 ? Math.round((gain / basis) * 1000) / 10 : 0;
      return {
        id: inv._id,
        name: inv.assetName,
        kind: "holding" as const,
        category: inv.assetType || "Stock",
        currency: inv.currency || primaryCurrency,
        currentValue: cur,
        costBasis: basis,
        gainLoss: gain,
        roiPercent: roi,
      };
    }),
  ];

  const totalInvAllocCents = invAllocRaw.reduce(
    (sum, item) => sum + Math.max(0, toCents(item.currentValue)),
    0
  );
  const investmentAllocation: InvestmentAllocationPoint[] = invAllocRaw
    .sort((a, b) => b.currentValue - a.currentValue)
    .map((item) => ({
      ...item,
      sharePercent:
        totalInvAllocCents > 0
          ? Math.round((Math.max(0, toCents(item.currentValue)) / totalInvAllocCents) * 1000) / 10
          : 0,
    }));

  const netCashflowCents = liquidIncomeCents - liquidExpenseCents;
  const savingsRatePercent =
    liquidIncomeCents > 0
      ? Math.max(-100, Math.min(100, Math.round((netCashflowCents / liquidIncomeCents) * 1000) / 10))
      : 0;

  return {
    primaryCurrency,
    liquidCashTotal: toDecimal(liquidAndCreditCents),
    creditBalanceTotal: toDecimal(creditCents),
    investmentAccountsTotal: toDecimal(investmentAccountsCents),
    holdingsCurrentValue: toDecimal(holdingsCurrentCents),
    holdingsCostBasis: toDecimal(holdingsCostBasisCents),
    totalPortfolioValue: toDecimal(totalInvestmentCents),
    netWorth: toDecimal(netWorthCents),
    liquidIncome: toDecimal(liquidIncomeCents),
    liquidExpense: toDecimal(liquidExpenseCents),
    netCashflow: toDecimal(netCashflowCents),
    savingsRatePercent,
    investmentCapitalDeposited: toDecimal(totalInvestedCapitalCents),
    investmentReturnsEarned: toDecimal(invReturnCents),
    investmentWithdrawals: toDecimal(invWithdrawCents),
    investmentLossesAndFees: toDecimal(invLossCents),
    holdingsUnrealizedGain: toDecimal(holdingsUnrealizedGainCents),
    totalInvestmentNetReturn: toDecimal(totalNetReturnCents),
    investmentRoiPercent,
    liquidAccounts: accountSeries.filter((a) => a.bucket === "liquid"),
    investmentAccounts: accountSeries.filter((a) => a.bucket === "investment"),
    creditAccounts: accountSeries.filter((a) => a.bucket === "credit"),
    allAccountsSeries: accountSeries,
    wealthSplit: {
      liquidPercent,
      investmentPercent,
      liquidTotal: toDecimal(liquidAndCreditCents),
      investmentTotal: toDecimal(totalInvestmentCents),
    },
    monthlyCashflow,
    investmentAllocation,
  };
}

export function computeAccountAnalytics(input: {
  account: AnalyticsAccount;
  transactions: AnalyticsTransaction[];
}): AccountAnalyticsResult {
  const { account, transactions } = input;
  const mode: "investment" | "cashflow" = account.type === "investment" ? "investment" : "cashflow";
  const currentBalance = toSafeNumber(account.balance);

  // Deduplicate if caller accidentally passes duplicated records
  const uniqueTxs = Array.from(new Map(transactions.map((t) => [t._id, t])).values());

  // Sort newest-first to reconstruct historical balance backwards accurately
  const newestFirst = [...uniqueTxs].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  let runningCents = toCents(currentBalance);
  const reversePoints: AccountBalancePoint[] = [];

  let totalIncomeCents = 0;
  let totalExpenseCents = 0;
  let capitalInvestedCents = 0;
  let returnsEarnedCents = 0;
  let withdrawalsCents = 0;
  let lossesAndFeesCents = 0;
  let transferInCount = 0;
  let transferOutCount = 0;

  const monthlyMap = new Map<
    string,
    { label: string; primaryInCents: number; secondaryInCents: number; outCents: number }
  >();
  for (const m of buildLastMonthsWindow(6)) {
    monthlyMap.set(m.monthKey, {
      label: m.label,
      primaryInCents: 0,
      secondaryInCents: 0,
      outCents: 0,
    });
  }

  for (const tx of newestFirst) {
    const amtCents = toCents(toSafeNumber(tx.amount));
    const isIncomingTransfer =
      tx.type === "transfer" && (tx.description || "").startsWith("Transfer from:");

    let deltaCents = 0;
    let kindLabel: string = tx.type;

    if (tx.type === "transfer") {
      if (isIncomingTransfer) {
        deltaCents = amtCents;
        transferInCount += 1;
        kindLabel = "transfer_in";
        if (mode === "investment") capitalInvestedCents += amtCents;
      } else {
        deltaCents = -amtCents;
        transferOutCount += 1;
        kindLabel = "transfer_out";
        if (mode === "investment") withdrawalsCents += amtCents;
      }
    } else if (tx.type === "income") {
      deltaCents = amtCents;
      if (mode === "investment") {
        const invKind = classifyInvestmentTxKind(tx);
        kindLabel = invKind;
        if (invKind === "return") returnsEarnedCents += amtCents;
        else capitalInvestedCents += amtCents;
      } else {
        totalIncomeCents += amtCents;
        kindLabel = "income";
      }
    } else {
      deltaCents = -amtCents;
      if (mode === "investment") {
        const invKind = classifyInvestmentTxKind(tx);
        kindLabel = invKind;
        if (invKind === "loss") lossesAndFeesCents += amtCents;
        else withdrawalsCents += amtCents;
      } else {
        totalExpenseCents += amtCents;
        kindLabel = "expense";
      }
    }

    const d = new Date(tx.date);
    const shortDate = Number.isNaN(d.getTime())
      ? "N/A"
      : d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

    reversePoints.push({
      id: tx._id,
      date: tx.date,
      shortDate,
      label: tx.description,
      delta: toDecimal(deltaCents),
      balanceAfter: toDecimal(runningCents),
      kind: kindLabel,
    });

    runningCents -= deltaCents;

    // Populate monthly chart bucket
    const { monthKey, label } = getMonthKeyAndLabel(tx.date);
    const bucket = monthlyMap.get(monthKey) || {
      label,
      primaryInCents: 0,
      secondaryInCents: 0,
      outCents: 0,
    };
    if (tx.type !== "transfer") {
      if (mode === "investment") {
        if (kindLabel === "return") bucket.secondaryInCents += amtCents;
        else if (kindLabel === "deposit") bucket.primaryInCents += amtCents;
        else bucket.outCents += amtCents;
      } else {
        if (tx.type === "income") bucket.primaryInCents += amtCents;
        else bucket.outCents += amtCents;
      }
    } else if (mode === "investment") {
      if (isIncomingTransfer) bucket.primaryInCents += amtCents;
      else bucket.outCents += amtCents;
    }
    if (monthKey !== "unknown") monthlyMap.set(monthKey, bucket);
  }

  // Chronological order (oldest -> newest) for balance curve
  const balanceSeries = reversePoints.reverse();
  if (balanceSeries.length === 1) {
    // Include starting balance point before the sole transaction so SVG line/area renders clearly
    const first = balanceSeries[0];
    const startBal = toDecimal(toCents(first.balanceAfter) - toCents(first.delta));
    balanceSeries.unshift({
      id: `${account._id}-opening`,
      date: first.date,
      shortDate: "Start",
      label: "Before first entry",
      delta: 0,
      balanceAfter: startBal,
      kind: "opening",
    });
  }

  const monthlySeries: AccountMonthlyActivityPoint[] = Array.from(monthlyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([monthKey, val]) => ({
      monthKey,
      label: val.label,
      primaryIn: toDecimal(val.primaryInCents),
      secondaryIn: toDecimal(val.secondaryInCents),
      out: toDecimal(val.outCents),
    }));

  const netReturnCents = returnsEarnedCents - lossesAndFeesCents;
  const roiBaseCents = capitalInvestedCents > 0 ? capitalInvestedCents : toCents(currentBalance);
  const roiPercent =
    roiBaseCents > 0 ? Math.round((netReturnCents / roiBaseCents) * 1000) / 10 : 0;

  return {
    mode,
    currency: account.currency || "BDT",
    currentBalance,
    totalIncome: toDecimal(totalIncomeCents),
    totalExpense: toDecimal(totalExpenseCents),
    netFlow: toDecimal(totalIncomeCents - totalExpenseCents),
    capitalInvested: toDecimal(capitalInvestedCents),
    returnsEarned: toDecimal(returnsEarnedCents),
    withdrawals: toDecimal(withdrawalsCents),
    lossesAndFees: toDecimal(lossesAndFeesCents),
    netReturn: toDecimal(netReturnCents),
    roiPercent,
    transferInCount,
    transferOutCount,
    balanceSeries,
    monthlySeries,
  };
}
