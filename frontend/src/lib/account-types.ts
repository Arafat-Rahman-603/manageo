/**
 * Account-type semantics shared by forms, dashboards and detail pages.
 * Pure, client-safe metadata (no Mongoose / server imports).
 */

export type AccountTypeId = "cash" | "checking" | "savings" | "mobile" | "credit" | "investment";

export type EntryKind = "income" | "expense" | "transfer" | "revalue";

export interface EntryModeMeta {
  id: string;
  label: string;
  hint: string;
  kind: EntryKind;
  investmentAction?: "deposit" | "return" | "withdraw" | "loss";
  tone: "positive" | "negative" | "invest" | "warning" | "neutral";
  placeholder: string;
  submitLabel: string;
}

export interface AccountTypeMeta {
  id: AccountTypeId;
  label: string;
  description: string;
  bucket: "liquid" | "credit" | "investment";
  balanceLabel: string;
  openingLabel: string;
  openingHint: string;
  /** When true, the opening amount is entered as a positive "due" and stored as a negative balance. */
  openingIsLiability?: boolean;
  inLabel: string;
  outLabel: string;
  modes: EntryModeMeta[];
}

const transferMode: EntryModeMeta = {
  id: "transfer",
  label: "Transfer",
  hint: "Move money between your accounts — not income or expense",
  kind: "transfer",
  tone: "neutral",
  placeholder: "e.g. Move to savings",
  submitLabel: "Record transfer",
};

export const ACCOUNT_TYPES: Record<AccountTypeId, AccountTypeMeta> = {
  cash: {
    id: "cash",
    label: "Cash",
    description: "Wallet or physical cash in hand",
    bucket: "liquid",
    balanceLabel: "Cash in hand",
    openingLabel: "Cash you have now",
    openingHint: "Count the cash you currently hold.",
    inLabel: "Cash in",
    outLabel: "Cash out",
    modes: [
      { id: "expense", label: "Spend", hint: "Cash you paid out", kind: "expense", tone: "negative", placeholder: "e.g. Groceries, Rickshaw fare", submitLabel: "Record spending" },
      { id: "income", label: "Receive", hint: "Cash you received", kind: "income", tone: "positive", placeholder: "e.g. Salary in cash, Gift", submitLabel: "Record cash in" },
      transferMode,
    ],
  },
  checking: {
    id: "checking",
    label: "Bank (Current)",
    description: "Everyday bank / current account",
    bucket: "liquid",
    balanceLabel: "Available balance",
    openingLabel: "Current bank balance",
    openingHint: "Use the balance shown in your bank app.",
    inLabel: "Deposits",
    outLabel: "Payments",
    modes: [
      { id: "expense", label: "Payment", hint: "Bills, card payments, withdrawals", kind: "expense", tone: "negative", placeholder: "e.g. Rent, Electricity bill", submitLabel: "Record payment" },
      { id: "income", label: "Deposit", hint: "Salary, client payments, refunds", kind: "income", tone: "positive", placeholder: "e.g. Salary, Freelance payment", submitLabel: "Record deposit" },
      transferMode,
    ],
  },
  savings: {
    id: "savings",
    label: "Savings",
    description: "Savings account, DPS-style saving pot",
    bucket: "liquid",
    balanceLabel: "Saved balance",
    openingLabel: "Current savings",
    openingHint: "Total currently saved in this account.",
    inLabel: "Saved",
    outLabel: "Withdrawn",
    modes: [
      { id: "income", label: "Deposit", hint: "Money added to savings", kind: "income", tone: "positive", placeholder: "e.g. Monthly saving", submitLabel: "Record deposit" },
      { id: "interest", label: "Interest", hint: "Interest or profit credited", kind: "income", tone: "positive", placeholder: "e.g. Quarterly interest", submitLabel: "Record interest" },
      { id: "expense", label: "Withdraw", hint: "Money taken out of savings", kind: "expense", tone: "negative", placeholder: "e.g. Emergency withdrawal", submitLabel: "Record withdrawal" },
      transferMode,
    ],
  },
  mobile: {
    id: "mobile",
    label: "Mobile Banking",
    description: "bKash, Nagad, Rocket and similar wallets",
    bucket: "liquid",
    balanceLabel: "Wallet balance",
    openingLabel: "Current wallet balance",
    openingHint: "Balance shown in your mobile wallet app.",
    inLabel: "Received",
    outLabel: "Sent / Paid",
    modes: [
      { id: "expense", label: "Send / Pay", hint: "Send money, merchant payment, cash out", kind: "expense", tone: "negative", placeholder: "e.g. Send money, Mobile recharge", submitLabel: "Record payment" },
      { id: "income", label: "Received", hint: "Money received or cash in", kind: "income", tone: "positive", placeholder: "e.g. Received from client", submitLabel: "Record received" },
      transferMode,
    ],
  },
  credit: {
    id: "credit",
    label: "Credit Card",
    description: "Card balance you owe — counted as a liability",
    bucket: "credit",
    balanceLabel: "Outstanding due",
    openingLabel: "Current outstanding due",
    openingHint: "Enter what you currently owe on the card (0 if fully paid).",
    openingIsLiability: true,
    inLabel: "Payments",
    outLabel: "Charges",
    modes: [
      { id: "expense", label: "Charge", hint: "Purchase on card — increases what you owe", kind: "expense", tone: "negative", placeholder: "e.g. Online shopping, Restaurant", submitLabel: "Record charge" },
      { id: "income", label: "Pay bill / Refund", hint: "Card payment or refund — reduces what you owe", kind: "income", tone: "positive", placeholder: "e.g. Card bill payment", submitLabel: "Record payment" },
      transferMode,
    ],
  },
  investment: {
    id: "investment",
    label: "Investment",
    description: "Brokerage, FDR, mutual fund, crypto or any portfolio",
    bucket: "investment",
    balanceLabel: "Portfolio value",
    openingLabel: "Capital invested so far",
    openingHint: "Total amount you have put into this investment.",
    inLabel: "Invested + Profit",
    outLabel: "Withdrawn + Loss",
    modes: [
      { id: "deposit", label: "Invest", hint: "Add more capital", kind: "income", investmentAction: "deposit", tone: "invest", placeholder: "e.g. SIP top-up, New FDR", submitLabel: "Record investment" },
      { id: "return", label: "Profit", hint: "Profit, dividend or interest earned", kind: "income", investmentAction: "return", tone: "positive", placeholder: "e.g. Dividend, Profit booked", submitLabel: "Record profit" },
      { id: "loss", label: "Loss / Fee", hint: "Loss, brokerage fee or charge", kind: "expense", investmentAction: "loss", tone: "negative", placeholder: "e.g. Stop-loss hit, Brokerage fee", submitLabel: "Record loss" },
      { id: "withdraw", label: "Withdraw", hint: "Capital taken out of the investment", kind: "expense", investmentAction: "withdraw", tone: "warning", placeholder: "e.g. Partial withdrawal", submitLabel: "Record withdrawal" },
      { id: "revalue", label: "Update value", hint: "Enter today's total value — profit/loss is calculated for you", kind: "revalue", tone: "invest", placeholder: "e.g. Monthly portfolio check", submitLabel: "Update value" },
      transferMode,
    ],
  },
};

export const ACCOUNT_TYPE_ORDER: AccountTypeId[] = ["cash", "checking", "savings", "mobile", "credit", "investment"];

export function getAccountTypeMeta(type?: string): AccountTypeMeta {
  return ACCOUNT_TYPES[(type as AccountTypeId) || "cash"] || ACCOUNT_TYPES.cash;
}
