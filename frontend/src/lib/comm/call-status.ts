import type { ActiveCallDTO } from "@/lib/comm/types";

export type CallConnectionPhase =
  | "calling"
  | "ringing"
  | "connecting"
  | "waiting"
  | "connected";

export type CallStatusInput = Pick<
  ActiveCallDTO,
  | "status"
  | "participants"
  | "invitedUserIds"
  | "invitedOnlineUserIds"
  | "calleeOnline"
  | "hostId"
  | "answeredAt"
  | "connectedAt"
  | "isGroup"
>;

export interface CallStatusInfo {
  phase: CallConnectionPhase;
  label: string;
  compactLabel: string;
  showTimer: boolean;
  connectedAt: number | null;
  calleeOnline: boolean;
}

export function formatCallDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

/**
 * Derives user-facing call state strictly distinguishing:
 * - "calling": peer offline / not yet reachable on SSE or presence
 * - "ringing": peer online & reachable while call has not yet been answered
 * - "waiting": solo instant meet room with no invited peer yet
 * - "connecting": peer accepted/joined room, WebRTC media handshake still completing
 * - "connected": WebRTC peer connected -> timer starts from connectedAt
 */
export function deriveCallStatusInfo(params: {
  call: CallStatusInput;
  currentUserId: string;
  presenceOverrides?: Record<string, boolean>;
  peerConnectionStates?: Record<string, string>;
  localConnectedAt?: number | null;
  requireWebRtc?: boolean;
}): CallStatusInfo {
  const {
    call,
    currentUserId,
    presenceOverrides,
    peerConnectionStates,
    localConnectedAt = null,
    requireWebRtc = true,
  } = params;

  const otherParticipants = (call.participants || []).filter(
    (p) => p.userId !== currentUserId
  );
  const otherInvitedIds = (call.invitedUserIds || []).filter(
    (id) => id && id !== currentUserId
  );

  const serverOnlineSet = new Set(call.invitedOnlineUserIds || []);
  let calleeOnline = false;
  if (otherInvitedIds.length > 0) {
    if (call.invitedOnlineUserIds === undefined && !presenceOverrides) {
      calleeOnline = Boolean(call.calleeOnline);
    } else {
      calleeOnline = otherInvitedIds.some((id) => {
        if (presenceOverrides && id in presenceOverrides) {
          return Boolean(presenceOverrides[id]);
        }
        return serverOnlineSet.has(id);
      });
      if (
        !calleeOnline &&
        call.invitedOnlineUserIds === undefined &&
        presenceOverrides &&
        otherInvitedIds.every((id) => !(id in presenceOverrides))
      ) {
        calleeOnline = Boolean(call.calleeOnline);
      }
    }
  }

  const anyPeerConnected =
    otherParticipants.some(
      (p) => peerConnectionStates?.[p.userId] === "connected"
    ) ||
    Object.values(peerConnectionStates || {}).some((st) => st === "connected");

  if (
    anyPeerConnected ||
    (call.status === "active" &&
      (call.connectedAt != null || localConnectedAt != null))
  ) {
    const effectiveConnectedAt =
      call.connectedAt ?? localConnectedAt ?? call.answeredAt ?? Date.now();
    return {
      phase: "connected",
      label: "Connected",
      compactLabel: "Connected",
      showTimer: true,
      connectedAt: effectiveConnectedAt,
      calleeOnline: true,
    };
  }

  if (otherParticipants.length === 0) {
    if (otherInvitedIds.length > 0) {
      if (calleeOnline) {
        return {
          phase: "ringing",
          label: "Ringing...",
          compactLabel: "Ringing",
          showTimer: false,
          connectedAt: null,
          calleeOnline: true,
        };
      }
      return {
        phase: "calling",
        label: "Calling...",
        compactLabel: "Calling",
        showTimer: false,
        connectedAt: null,
        calleeOnline: false,
      };
    }

    return {
      phase: "waiting",
      label: "Waiting for others...",
      compactLabel: "Waiting",
      showTimer: false,
      connectedAt: null,
      calleeOnline: false,
    };
  }

  if (requireWebRtc) {
    const hasWebRtcPeerConnected = otherParticipants.some(
      (p) => peerConnectionStates?.[p.userId] === "connected"
    );
    const effectiveConnectedAt = call.connectedAt ?? localConnectedAt ?? null;
    if (
      (hasWebRtcPeerConnected || call.connectedAt != null || localConnectedAt != null) &&
      effectiveConnectedAt !== null
    ) {
      return {
        phase: "connected",
        label: "Connected",
        compactLabel: "Connected",
        showTimer: true,
        connectedAt: effectiveConnectedAt,
        calleeOnline,
      };
    }

    return {
      phase: "connecting",
      label: "Connecting...",
      compactLabel: "Connecting",
      showTimer: false,
      connectedAt: null,
      calleeOnline,
    };
  }

  const effectiveConnectedAt = call.connectedAt ?? call.answeredAt ?? null;
  if (effectiveConnectedAt !== null) {
    return {
      phase: "connected",
      label: "Connected",
      compactLabel: "Connected",
      showTimer: true,
      connectedAt: effectiveConnectedAt,
      calleeOnline,
    };
  }

  return {
    phase: "connecting",
    label: "Connecting...",
    compactLabel: "Connecting",
    showTimer: false,
    connectedAt: null,
    calleeOnline,
  };
}
