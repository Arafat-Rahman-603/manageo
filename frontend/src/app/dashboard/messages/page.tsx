import { Suspense } from "react";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { backendFetch } from "@/lib/backend-client";
import type { CommConversationDTO } from "@/lib/comm/types";
import { MessengerWorkspace } from "@/components/comm/MessengerWorkspace";

export const dynamic = "force-dynamic";

export default async function MessagesPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    redirect("/login");
  }

  const data = await backendFetch<{ conversations?: CommConversationDTO[] }>(
    "/api/comm/conversations"
  );
  const initialConversations = data.conversations || [];

  return (
    <Suspense fallback={<div className="p-6 text-sm text-on-surface-variant">Loading Messages & Meet...</div>}>
      <MessengerWorkspace initialConversations={initialConversations} />
    </Suspense>
  );
}
