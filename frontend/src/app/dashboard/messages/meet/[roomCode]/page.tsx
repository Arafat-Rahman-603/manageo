import Link from "next/link";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { backendFetch, BackendHttpError } from "@/lib/backend-client";
import { MeetLobbyClient } from "@/components/comm/MeetLobbyClient";

export const dynamic = "force-dynamic";

interface CallRoomPayload {
  call?: {
    participants?: unknown[];
  } | null;
  session?: {
    id: string;
    roomCode: string;
    title?: string;
    mode?: string;
    status?: string;
  } | null;
}

export default async function MeetRoomPage({
  params,
}: {
  params: Promise<{ roomCode: string }>;
}) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    redirect("/login");
  }

  const { roomCode } = await params;
  const normalizedCode = roomCode.trim().toLowerCase();

  let data: CallRoomPayload | null = null;
  let restricted = false;

  try {
    data = await backendFetch<CallRoomPayload>(
      `/api/comm/calls/${encodeURIComponent(normalizedCode)}`
    );
  } catch (err) {
    if (err instanceof BackendHttpError) {
      if (err.status === 403) {
        restricted = true;
      } else if (err.status === 401) {
        redirect("/login");
      }
    } else {
      throw err;
    }
  }

  if (restricted) {
    return (
      <div className="mx-auto max-w-lg rounded-3xl border border-outline-variant/60 bg-stitch-surface p-8 text-center">
        <h1 className="text-lg font-bold text-on-surface">Access restricted</h1>
        <p className="mt-2 text-sm text-on-surface-variant">
          Only members of this conversation can join this meeting room.
        </p>
        <Link
          href="/dashboard/messages"
          className="mt-5 inline-flex rounded-2xl bg-stitch-primary px-4 py-2 text-xs font-semibold text-on-primary"
        >
          Back to Messages & Meet
        </Link>
      </div>
    );
  }

  const callSession = data?.session;
  if (!callSession) {
    return (
      <div className="mx-auto max-w-lg rounded-3xl border border-outline-variant/60 bg-stitch-surface p-8 text-center">
        <h1 className="text-lg font-bold text-on-surface">Meeting not found</h1>
        <p className="mt-2 text-sm text-on-surface-variant">
          No meeting room matches code <span className="font-mono">{normalizedCode}</span>.
        </p>
        <Link
          href="/dashboard/messages"
          className="mt-5 inline-flex rounded-2xl bg-stitch-primary px-4 py-2 text-xs font-semibold text-on-primary"
        >
          Back to Messages & Meet
        </Link>
      </div>
    );
  }

  return (
    <MeetLobbyClient
      roomCode={callSession.roomCode}
      callId={String(callSession.id)}
      title={callSession.title || "Manageo Instant Meet"}
      defaultMode={callSession.mode === "audio" ? "audio" : "video"}
      status={callSession.status || "active"}
      activeParticipantCount={data?.call?.participants?.length || 0}
    />
  );
}
