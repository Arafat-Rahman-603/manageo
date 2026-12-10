// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type TasksPageAny = any;
import { getTasks } from "@/actions/task.actions";
import KanbanBoard from "./KanbanBoard";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { backendFetch } from "@/lib/backend-client";
import { getWorkspaceMembers } from "@/actions/workspaceMember.actions";

export default async function TasksPage() {
  const session = await getServerSession(authOptions);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const currentUserId = (session?.user as any)?.id || "";

  const [bootstrap, tasksRes] = await Promise.all([
    session?.user
      ? backendFetch<{
          user?: { preferences?: { taskSettings?: Record<string, unknown> } } | null;
          activeWorkspace?: { _id: string; name: string; type: string; role?: string } | null;
        }>("/api/v1/bootstrap").catch(() => null)
      : Promise.resolve(null),
    getTasks(),
  ]);

  const taskSettings = bootstrap?.user?.preferences?.taskSettings || {};
  const tasks = tasksRes.tasks || [];
  const activeWorkspace = bootstrap?.activeWorkspace ?? undefined;
  let workspaceMembers: TasksPageAny[] = [];
  if (activeWorkspace?._id) {
    try {
      workspaceMembers = await getWorkspaceMembers(String(activeWorkspace._id));
    } catch {
      workspaceMembers = [];
    }
  }

  return (
    <div className="w-full min-h-full mx-auto md:max-w-6xl">
      <KanbanBoard
        initialTasks={tasks}
        taskSettings={taskSettings}
        workspaceMembers={workspaceMembers}
        activeWorkspace={activeWorkspace}
        currentUserId={currentUserId}
      />
    </div>
  );
}
