import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { redirect } from "next/navigation";
import { backendFetch } from "@/lib/backend-client";
import {
  getSupportAgentDashboardData,
  getSupportCustomerDirectory,
} from "@/actions/ticket.actions";
import SupportAgentClient from "./SupportAgentClient";

export const dynamic = "force-dynamic";

export default async function SupportAgentPage() {
  const session = await getServerSession(authOptions);
  if (!session || !session.user) {
    redirect("/login");
  }

  const bootstrap = await backendFetch<{
    user?: { isPlatformAdmin?: boolean; isSupportTeam?: boolean } | null;
  }>("/api/v1/bootstrap").catch(() => null);

  const user = bootstrap?.user;
  if (!user || (!user.isPlatformAdmin && !user.isSupportTeam)) {
    redirect("/dashboard/support");
  }

  const [dashboardData, customerDirectory] = await Promise.all([
    getSupportAgentDashboardData(),
    getSupportCustomerDirectory(),
  ]);

  return (
    <div className="min-h-full">
      <SupportAgentClient
        initialData={dashboardData}
        initialCustomers={customerDirectory}
        user={session.user}
      />
    </div>
  );
}
