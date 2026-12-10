import {
  classifyInvestmentTxKind,
  computeAccountAnalytics,
  computeMoneyOverviewMetrics,
  getCurrencySymbol,
} from "@/lib/money-analytics";

describe("Money & Investment Analytics Engine", () => {
  it("separates liquid cashflow from investment deposits/returns and inter-account transfers", () => {
    const accounts = [
      { _id: "acc-cash", name: "Main Bank", type: "checking", currency: "BDT", balance: 45000 },
      { _id: "acc-inv", name: "Brokerage Pool", type: "investment", currency: "BDT", balance: 112000 },
    ];

    const transactions = [
      {
        _id: "t1",
        amount: 60000,
        date: "2026-11-01T10:00:00.000Z",
        description: "Monthly Salary",
        type: "income" as const,
        accountId: { _id: "acc-cash", name: "Main Bank", type: "checking" },
      },
      {
        _id: "t2",
        amount: 15000,
        date: "2026-11-03T10:00:00.000Z",
        description: "Groceries & Utilities",
        type: "expense" as const,
        accountId: { _id: "acc-cash", name: "Main Bank", type: "checking" },
      },
      {
        _id: "t3",
        amount: 20000,
        date: "2026-11-05T10:00:00.000Z",
        description: "SIP Capital Deposit",
        type: "income" as const,
        investmentAction: "deposit" as const,
        accountId: { _id: "acc-inv", name: "Brokerage Pool", type: "investment" },
      },
      {
        _id: "t4",
        amount: 5000,
        date: "2026-11-10T10:00:00.000Z",
        description: "Partial Profit Booking Withdrawal",
        type: "expense" as const,
        investmentAction: "withdraw" as const,
        accountId: { _id: "acc-inv", name: "Brokerage Pool", type: "investment" },
      },
      {
        _id: "t5",
        amount: 4000,
        date: "2026-11-12T10:00:00.000Z",
        description: "Quarterly Dividend Payout",
        type: "income" as const,
        investmentAction: "return" as const,
        accountId: { _id: "acc-inv", name: "Brokerage Pool", type: "investment" },
      },
      {
        _id: "t6",
        amount: 10000,
        date: "2026-11-14T10:00:00.000Z",
        description: "Move to Brokerage",
        type: "transfer" as const,
        accountId: { _id: "acc-cash", name: "Main Bank", type: "checking" },
      },
    ];

    const investments = [
      {
        _id: "inv-1",
        assetName: "GP Stock",
        assetType: "Stock",
        quantity: 100,
        averageCost: 250,
        currentPrice: 300,
        currency: "BDT",
      },
    ];

    const metrics = computeMoneyOverviewMetrics({
      accounts,
      transactions,
      investments,
      investmentTransactions: [],
    });

    // Household cashflow MUST NOT include investment deposits/withdrawals/returns or transfers
    expect(metrics.liquidIncome).toBe(60000);
    expect(metrics.liquidExpense).toBe(15000);
    expect(metrics.netCashflow).toBe(45000);

    // Wealth split: 45,000 liquid + (112,000 investment account + 30,000 holdings = 142,000 portfolio)
    expect(metrics.liquidCashTotal).toBe(45000);
    expect(metrics.investmentAccountsTotal).toBe(112000);
    expect(metrics.holdingsCurrentValue).toBe(30000);
    expect(metrics.holdingsUnrealizedGain).toBe(5000);
    expect(metrics.totalPortfolioValue).toBe(142000);
    expect(metrics.netWorth).toBe(187000);

    // Investment capital & returns
    expect(metrics.investmentReturnsEarned).toBe(4000);
    expect(metrics.investmentWithdrawals).toBe(5000);
    expect(metrics.totalInvestmentNetReturn).toBe(9000); // 5,000 unrealized + 4,000 return
    expect(metrics.investmentCapitalDeposited).toBe(45000); // 20,000 deposit + 25,000 cost basis
    expect(metrics.investmentRoiPercent).toBe(20);
  });

  it("reconstructs per-account running balance curves and detects investment mode properly", () => {
    const invAccount = {
      _id: "acc-inv",
      name: "Growth Portfolio",
      type: "investment",
      currency: "USD",
      balance: 1350,
    };

    const txs = [
      {
        _id: "a1",
        amount: 1000,
        date: "2026-10-01T00:00:00.000Z",
        description: "Initial Deposit",
        type: "income" as const,
        investmentAction: "deposit" as const,
        accountId: "acc-inv",
      },
      {
        _id: "a2",
        amount: 350,
        date: "2026-11-01T00:00:00.000Z",
        description: "ETF Gain",
        type: "income" as const,
        investmentAction: "return" as const,
        accountId: "acc-inv",
      },
    ];

    const analytics = computeAccountAnalytics({ account: invAccount, transactions: txs });
    expect(analytics.mode).toBe("investment");
    expect(analytics.capitalInvested).toBe(1000);
    expect(analytics.returnsEarned).toBe(350);
    expect(analytics.netReturn).toBe(350);
    expect(analytics.roiPercent).toBe(35);
    expect(analytics.balanceSeries).toHaveLength(2);
    expect(analytics.balanceSeries[0].balanceAfter).toBe(1000);
    expect(analytics.balanceSeries[1].balanceAfter).toBe(1350);
    expect(getCurrencySymbol("USD")).toBe("$");
    expect(getCurrencySymbol("BDT")).toBe("৳");
  });

  it("treats credit card bill payments as debt repayment, not household income", () => {
    const metrics = computeMoneyOverviewMetrics({
      accounts: [{ _id: "cc", name: "Visa", type: "credit", currency: "BDT", balance: -3000 }],
      transactions: [
        {
          _id: "c1",
          amount: 5000,
          date: "2026-11-02T00:00:00.000Z",
          description: "Online shopping",
          type: "expense",
          accountId: { _id: "cc", name: "Visa", type: "credit" },
        },
        {
          _id: "c2",
          amount: 2000,
          date: "2026-11-20T00:00:00.000Z",
          description: "Card bill payment",
          type: "income",
          accountId: { _id: "cc", name: "Visa", type: "credit" },
        },
      ],
    });
    expect(metrics.liquidExpense).toBe(5000);
    expect(metrics.liquidIncome).toBe(0);
    expect(metrics.netWorth).toBe(-3000);
  });

  it("classifies legacy investment-account transactions heuristically when investmentAction is absent", () => {
    expect(
      classifyInvestmentTxKind({
        _id: "x1",
        amount: 500,
        date: "2026-11-01T00:00:00.000Z",
        description: "AAPL Dividend Payout",
        type: "income",
        accountId: "acc-inv",
      })
    ).toBe("return");

    expect(
      classifyInvestmentTxKind({
        _id: "x2",
        amount: 20,
        date: "2026-11-01T00:00:00.000Z",
        description: "Brokerage commission fee",
        type: "expense",
        accountId: "acc-inv",
      })
    ).toBe("loss");
  });
});
