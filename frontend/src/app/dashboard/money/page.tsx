/* eslint-disable @typescript-eslint/no-explicit-any -- Unavoidable dynamic db payload */
import { getAccounts } from "@/actions/account.actions";
import { getRecentTransactions } from "@/actions/transaction.actions";
import { getInvestments } from "@/actions/investment.actions";
import MoneyClient from "./MoneyClient";

export default async function MoneyDashboard() {
  const [{ accounts }, { transactions }, { investments, investmentTransactions }] =
    await Promise.all([
      getAccounts(),
      getRecentTransactions(150),
      getInvestments(),
    ]);

  const totalBalance = accounts.reduce(
    (sum: number, acc: any) => sum + parseFloat(acc.balance || "0"),
    0
  );

  return (
    <div className="w-full min-h-full max-w-6xl mx-auto">
      <MoneyClient
        totalBalance={totalBalance}
        transactions={transactions}
        accounts={accounts}
        investments={investments}
        investmentTransactions={investmentTransactions}
      />
    </div>
  );
}
