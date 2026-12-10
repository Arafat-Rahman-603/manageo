import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { redirect } from "next/navigation";
import { backendFetch } from "@/lib/backend-client";
import { getUserSupportTickets } from "@/actions/ticket.actions";
import SupportClient from "./SupportClient";

export const dynamic = "force-dynamic";

export default async function SupportPage({
  searchParams,
}: {
  searchParams?: Promise<{ view?: string }>;
}) {
  const session = await getServerSession(authOptions);
  if (!session || !session.user) {
    redirect("/login");
  }

  const resolvedParams = (await searchParams) || {};
  const initialView = resolvedParams.view === "tickets" ? "tickets" : "ai";

  const [bootstrap, tickets] = await Promise.all([
    backendFetch<{
      user?: { isPlatformAdmin?: boolean; isSupportTeam?: boolean } | null;
    }>("/api/v1/bootstrap").catch(() => null),
    getUserSupportTickets(),
  ]);

  const isStaff = Boolean(
    bootstrap?.user?.isPlatformAdmin || bootstrap?.user?.isSupportTeam
  );

  return (
    <div className="min-h-full">
      <SupportClient
        initialTickets={tickets}
        user={session.user}
        isStaff={isStaff}
        initialView={initialView}
      />
    </div>
  );
}

