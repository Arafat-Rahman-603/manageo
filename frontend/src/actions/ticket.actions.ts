"use server";

import {
  backendFetch,
  getSessionAndWorkspaceHeaders,
} from "@/lib/backend-client";

// 1. Create a Support Ticket (User)
export async function createSupportTicket(data: {
  subject: string;
  category: "billing" | "technical" | "account" | "feature_request" | "general";
  priority: "low" | "medium" | "high" | "urgent";
  message: string;
  attachments?: { url: string; publicId: string; originalFilename?: string }[];
}) {
  const res = await backendFetch<{
    success: boolean;
    ticketNumber: string;
    ticketId: string;
  }>("/api/support/tickets", {
    method: "POST",
    body: {
      subject: data.subject.trim(),
      category: data.category || "general",
      priority: data.priority || "medium",
      message: data.message.trim(),
      attachments: data.attachments || [],
    },
  });

  return {
    success: true,
    ticketNumber: res.ticketNumber,
    ticketId: res.ticketId,
  };
}

// 2. Get User's Own Support Tickets
export async function getUserSupportTickets() {
  const res = await backendFetch<{ tickets?: unknown[] }>("/api/support/tickets");
  return res.tickets || [];
}

// 3. Get Support Ticket Details (User or Agent)
export async function getTicketDetails(ticketId: string) {
  return backendFetch<Record<string, unknown>>(
    `/api/support/tickets/${encodeURIComponent(ticketId)}`
  );
}

// 4. Reply to a Support Ticket
export async function replyToSupportTicket(
  ticketId: string,
  dataOrMessage:
    | string
    | {
        message: string;
        attachments?: {
          url: string;
          publicId: string;
          originalFilename?: string;
        }[];
      }
) {
  const data =
    typeof dataOrMessage === "string"
      ? { message: dataOrMessage, attachments: [] }
      : dataOrMessage;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await backendFetch<{ success: boolean; ticket: any }>(
    `/api/support/tickets/${encodeURIComponent(ticketId)}/messages`,
    {
      method: "POST",
      body: {
        message: data.message.trim(),
        attachments: data.attachments || [],
      },
    }
  );

  return { success: true, ticket: res.ticket };
}

// 5. Admin / Staff: Get All Tickets with Metrics & Filters
export async function getAdminSupportTickets(filters?: {
  status?: string;
  priority?: string;
  category?: string;
  assignedTo?: string;
  search?: string;
}) {
  const params = new URLSearchParams();
  if (filters?.status && filters.status !== "all") {
    params.set("status", filters.status);
  }
  if (filters?.priority && filters.priority !== "all") {
    params.set("priority", filters.priority);
  }
  if (filters?.category && filters.category !== "all") {
    params.set("category", filters.category);
  }
  if (filters?.assignedTo && filters.assignedTo !== "all") {
    params.set("assignedTo", filters.assignedTo);
  }
  if (filters?.search?.trim()) {
    params.set("search", filters.search.trim());
  }

  const qs = params.toString();
  const res = await backendFetch<{
    tickets?: unknown[];
    metrics?: {
      total: number;
      open: number;
      inProgress: number;
      resolved: number;
    };
  }>(`/api/admin/tickets${qs ? `?${qs}` : ""}`);

  return {
    tickets: res.tickets || [],
    metrics: res.metrics || {
      total: 0,
      open: 0,
      inProgress: 0,
      resolved: 0,
    },
  };
}

// 6. Admin: Assign Ticket to Support Agent
export async function assignSupportTicket(
  ticketId: string,
  agentId: string | null
) {
  await backendFetch<{ success: boolean }>(
    `/api/support/tickets/${encodeURIComponent(ticketId)}`,
    {
      method: "PATCH",
      body: { assignedTo: agentId },
    }
  );
  return { success: true };
}

// 7. Update Ticket Status (Open, In Progress, Resolved, Closed)
export async function updateTicketStatus(
  ticketId: string,
  status: "open" | "in_progress" | "resolved" | "closed"
) {
  await backendFetch<{ success: boolean }>(
    `/api/support/tickets/${encodeURIComponent(ticketId)}`,
    {
      method: "PATCH",
      body: { status },
    }
  );
  return { success: true, status };
}

// 8. Get Support Agents List for Assignment Dropdowns
export async function getSupportAgentsList() {
  const res = await backendFetch<{ agents?: unknown[] }>("/api/admin/tickets");
  return res.agents || [];
}

// 9. Support Agent Operations Center: Complete Dashboard Data
export async function getSupportAgentDashboardData() {
  const { user } = await getSessionAndWorkspaceHeaders();
  if (!user) {
    throw new Error("Unauthorized: Authentication required");
  }

  const [ticketsRes, overviewRes] = await Promise.all([
    backendFetch<{
      tickets?: unknown[];
      agents?: unknown[];
      metrics?: {
        total: number;
        open: number;
        inProgress: number;
        resolved: number;
        closed: number;
        myAssigned: number;
        myOpen: number;
        unassigned: number;
      };
    }>("/api/admin/tickets"),
    user.isPlatformAdmin
      ? backendFetch<{ metrics?: { totalUsers?: number } }>("/api/admin/overview").catch(
          () => null
        )
      : Promise.resolve(null),
  ]);

  const metrics = ticketsRes.metrics || {
    total: 0,
    open: 0,
    inProgress: 0,
    resolved: 0,
    closed: 0,
    myAssigned: 0,
    myOpen: 0,
    unassigned: 0,
  };

  return {
    currentAgent: {
      _id: user.id,
      name: user.name || "Support Specialist",
      email: user.email || "",
      isPlatformAdmin: Boolean(user.isPlatformAdmin),
      isSupportTeam: Boolean(user.isSupportTeam),
    },
    metrics: {
      ...metrics,
      totalCustomers: overviewRes?.metrics?.totalUsers ?? 0,
    },
    tickets: ticketsRes.tickets || [],
    agents: ticketsRes.agents || [],
  };
}

// 10. Support Agent: Customer Directory with Workspaces and Ticket History
export async function getSupportCustomerDirectory(filters?: {
  search?: string;
  plan?: string;
}) {
  const { user } = await getSessionAndWorkspaceHeaders();
  if (!user) {
    throw new Error("Unauthorized: Authentication required");
  }

  // Verify staff access via /api/admin/tickets and compute ticket counts per user
  const ticketsRes = await backendFetch<{
    tickets?: Array<{
      userId?: string | { _id?: string };
      status?: string;
    }>;
  }>("/api/admin/tickets");

  const ticketCountMap = new Map<string, { total: number; open: number }>();
  for (const t of ticketsRes.tickets || []) {
    const uid =
      typeof t.userId === "string" ? t.userId : t.userId?._id || "";
    if (!uid) continue;
    const prev = ticketCountMap.get(uid) || { total: 0, open: 0 };
    prev.total += 1;
    if (t.status === "open" || t.status === "in_progress") {
      prev.open += 1;
    }
    ticketCountMap.set(uid, prev);
  }

  // Admin users have access to /api/admin/users; non-admin support agents gracefully return empty if forbidden
  const params = new URLSearchParams();
  if (filters?.search?.trim()) params.set("search", filters.search.trim());
  if (filters?.plan && filters.plan !== "all") params.set("plan", filters.plan);
  const qs = params.toString();

  try {
    const usersRes = await backendFetch<{
      users?: Array<{
        _id: string;
        name?: string;
        email?: string;
        avatarUrl?: string | null;
        avatarPublicId?: string | null;
        image?: string | null;
        accountType?: string;
        plan?: string;
        subscription?: { plan?: string };
        createdAt?: string;
        isSuspended?: boolean;
        isPlatformAdmin?: boolean;
        isSupportTeam?: boolean;
        workspaces?: Array<{
          workspaceId?: string;
          name?: string;
          type?: string;
          role?: string;
        }>;
      }>;
    }>(`/api/admin/users${qs ? `?${qs}` : ""}`);

    return (usersRes.users || []).slice(0, 100).map((u) => {
      const stats = ticketCountMap.get(u._id) || { total: 0, open: 0 };
      return {
        _id: u._id,
        name: u.name,
        email: u.email,
        avatarUrl: u.avatarUrl || null,
        avatarPublicId: u.avatarPublicId || null,
        image: u.image || null,
        accountType: u.accountType || "individual",
        plan: u.plan || u.subscription?.plan || "free",
        createdAt: u.createdAt,
        isSuspended: Boolean(u.isSuspended),
        isPlatformAdmin: Boolean(u.isPlatformAdmin),
        isSupportTeam: Boolean(u.isSupportTeam),
        totalTickets: stats.total,
        openTickets: stats.open,
        workspaces: u.workspaces || [],
      };
    });
  } catch {
    return [];
  }
}

// 11. Support Agent: Claim Ticket (One-click Assign to Self)
export async function claimSupportTicket(ticketId: string) {
  await backendFetch<{ success: boolean }>(
    `/api/support/tickets/${encodeURIComponent(ticketId)}`,
    {
      method: "PATCH",
      body: { claim: true },
    }
  );
  return { success: true };
}

// 12. Support Agent: Send Direct Message / Email to Customer
export async function sendDirectAgentEmail(_data: {
  userId: string;
  subject: string;
  message: string;
}) {
  await backendFetch("/api/admin/tickets");
  throw new Error("Direct support email endpoint is not available in backend");
}

// 13. Customer: Mark Ticket as Read (Clears Red Unread Badge)
export async function markTicketReadByUser(ticketId: string) {
  await backendFetch<{ success: boolean }>(
    `/api/support/tickets/${encodeURIComponent(ticketId)}`,
    {
      method: "PATCH",
      body: { markRead: true },
    }
  );
  return { success: true };
}

// 14. Support Specialist / Admin: Mark Ticket Read by Staff
export async function markTicketReadByStaff(ticketId: string) {
  await backendFetch<{ success: boolean }>(
    `/api/support/tickets/${encodeURIComponent(ticketId)}`,
    {
      method: "PATCH",
      body: { markRead: true },
    }
  );
  return { success: true };
}

// 15. Real-time Unread Support Ticket Counts for Nav Badges
export async function getUnreadSupportCounts() {
  try {
    const res = await backendFetch<{
      unreadSupportCount?: number;
      staffUnreadSupportCount?: number;
    }>("/api/support/tickets");
    return {
      unreadSupportCount: res.unreadSupportCount ?? 0,
      staffUnreadSupportCount: res.staffUnreadSupportCount ?? 0,
    };
  } catch {
    return { unreadSupportCount: 0, staffUnreadSupportCount: 0 };
  }
}
