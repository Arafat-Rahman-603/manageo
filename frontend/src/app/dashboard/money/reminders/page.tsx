import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { redirect } from "next/navigation";
import { backendFetch } from "@/lib/backend-client";
import { getFinancialReminders } from "@/actions/financialReminder.actions";
import { getAccounts } from "@/actions/account.actions";
import FinancialRemindersClient from "./FinancialRemindersClient";

export const metadata = {
  title: "Financial Reminders & Upcoming Payments | Manageo",
  description: "Track bills, recurring subscriptions, loan installments, and investment milestones.",
};

export default async function FinancialRemindersPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    redirect("/login");
  }

  const [remindersRes, accountsRes, investmentsRes, debtsRes, goalsRes] = await Promise.all([
    getFinancialReminders({ status: "all" }),
    getAccounts(),
    backendFetch<{ investments?: unknown[] }>("/api/finance/investments").catch(() => ({ investments: [] })),
    backendFetch<{ debts?: unknown[] }>("/api/finance/debts?status=Active").catch(() => ({ debts: [] })),
    backendFetch<{ goals?: Array<{ status?: string }> }>("/api/goals").catch(() => ({ goals: [] })),
  ]);

  const serializedInvestments = investmentsRes.investments || [];
  const serializedDebts = debtsRes.debts || [];
  const serializedGoals = (goalsRes.goals || []).filter((g) => g.status !== "Achieved");

  return (
    <div className="w-full min-h-full max-w-lg mx-auto md:max-w-5xl">
      <FinancialRemindersClient
        initialReminders={remindersRes.success ? (remindersRes.reminders || []) : []}
        accounts={accountsRes.accounts || []}
        investments={serializedInvestments}
        debts={serializedDebts}
        goals={serializedGoals}
      />
    </div>
  );
}
