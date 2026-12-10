import type {
  ActiveCallDTO,
  CommAttachment,
  GroupPermissionAllowlistKey,
  GroupPermissionKey,
  GroupPermissionScope,
  GroupPermissionsDTO,
} from "../types/comm";

const SENDER_PALETTE = [
  "#0284c7",
  "#db2777",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#0d9488",
  "#4f46e5",
  "#e11d48",
];

export function formatCompactDuration(seconds: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const rounded = Math.floor(seconds);
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDayLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const todayKey = now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === todayKey) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

export function getSenderColor(seed?: string | null): string {
  const input = (seed || "manageo").trim();
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return SENDER_PALETTE[hash % SENDER_PALETTE.length];
}

export function isImageAttachment(att: Pick<CommAttachment, "url" | "resourceType" | "originalFilename">): boolean {
  const name = (att.originalFilename || att.url || "").toLowerCase();
  if (/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(name)) return true;
  if (att.resourceType === "image" && !/\.pdf(\?|$)/i.test(name)) return true;
  return false;
}

export function isAudioAttachment(att: Pick<CommAttachment, "url" | "resourceType" | "originalFilename">): boolean {
  const name = (att.originalFilename || att.url || "").toLowerCase();
  if (/\.(mp3|wav|m4a|ogg|aac|flac|opus|webm)$/i.test(name)) return true;
  if (name.includes("voice-note")) return true;
  if (att.resourceType === "audio") return true;
  return false;
}

export function extractMeetRoomCode(text: string): string | null {
  if (!text) return null;
  const match = text.match(/\/dashboard\/messages\/meet\/([a-z0-9-]+)/i);
  return match?.[1]?.toLowerCase() || null;
}

export const PERMISSION_ALLOWLIST_MAP: Record<
  GroupPermissionKey,
  GroupPermissionAllowlistKey
> = {
  sendMessages: "allowedSenders",
  editGroupInfo: "allowedInfoEditors",
  addMembers: "allowedMemberAdders",
  startCalls: "allowedCallStarters",
  pinMessages: "allowedMessagePinners",
};

export const ALL_ALLOWLIST_KEYS: GroupPermissionAllowlistKey[] = [
  "allowedSenders",
  "allowedInfoEditors",
  "allowedMemberAdders",
  "allowedCallStarters",
  "allowedMessagePinners",
];

export const DEFAULT_GROUP_PERMISSIONS: GroupPermissionsDTO = {
  sendMessages: "everyone",
  editGroupInfo: "admins_only",
  addMembers: "admins_only",
  startCalls: "everyone",
  pinMessages: "admins_only",
  allowedSenders: [],
  allowedInfoEditors: [],
  allowedMemberAdders: [],
  allowedCallStarters: [],
  allowedMessagePinners: [],
};

function toIdStringList(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of val) {
    const str = item ? String(item).trim() : "";
    if (str && !seen.has(str)) {
      seen.add(str);
      out.push(str);
    }
  }
  return out;
}

function parseScope(
  raw: unknown,
  fallback: GroupPermissionScope
): GroupPermissionScope {
  if (raw === "everyone" || raw === "admins_only" || raw === "selected_members") {
    return raw;
  }
  return fallback;
}

export function normalizeGroupPermissions(raw: unknown): GroupPermissionsDTO {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_GROUP_PERMISSIONS };
  }
  const r = raw as Record<string, unknown>;
  return {
    sendMessages: parseScope(r.sendMessages, DEFAULT_GROUP_PERMISSIONS.sendMessages),
    editGroupInfo: parseScope(r.editGroupInfo, DEFAULT_GROUP_PERMISSIONS.editGroupInfo),
    addMembers: parseScope(r.addMembers, DEFAULT_GROUP_PERMISSIONS.addMembers),
    startCalls: parseScope(r.startCalls, DEFAULT_GROUP_PERMISSIONS.startCalls),
    pinMessages: parseScope(r.pinMessages, DEFAULT_GROUP_PERMISSIONS.pinMessages),
    allowedSenders: toIdStringList(r.allowedSenders),
    allowedInfoEditors: toIdStringList(r.allowedInfoEditors),
    allowedMemberAdders: toIdStringList(r.allowedMemberAdders),
    allowedCallStarters: toIdStringList(r.allowedCallStarters),
    allowedMessagePinners: toIdStringList(r.allowedMessagePinners),
  };
}

export function hasGroupPermission(
  conv: {
    type?: string;
    participants?: Array<{ userId: { toString(): string } | string; role?: string }>;
    groupPermissions?: unknown;
  },
  userId: string,
  permission: GroupPermissionKey
): boolean {
  if (!conv) return false;
  if (conv.type !== "group") return true;

  const participant = (conv.participants || []).find(
    (p) => (typeof p.userId === "string" ? p.userId : p.userId.toString()) === userId
  );
  if (!participant) return false;
  if (participant.role === "admin") return true;

  const perms = normalizeGroupPermissions(conv.groupPermissions);
  const scope = perms[permission];
  if (scope === "everyone") return true;
  if (scope === "admins_only") return false;

  const allowlistKey = PERMISSION_ALLOWLIST_MAP[permission];
  return perms[allowlistKey].includes(userId);
}

export type MobileCallConnectionPhase =
  | "calling"
  | "ringing"
  | "connecting"
  | "waiting"
  | "connected";

export interface MobileCallStatusInfo {
  phase: MobileCallConnectionPhase;
  label: string;
  compactLabel: string;
  showTimer: boolean;
  connectedAt: number | null;
}

export function deriveMobileCallStatus(
  call: Pick<
    ActiveCallDTO,
    | "status"
    | "participants"
    | "invitedUserIds"
    | "invitedOnlineUserIds"
    | "calleeOnline"
    | "answeredAt"
    | "connectedAt"
  >,
  currentUserId: string
): MobileCallStatusInfo {
  const otherParticipants = (call.participants || []).filter(
    (p) => p.userId !== currentUserId
  );
  const otherInvited = (call.invitedUserIds || []).filter(
    (id) => id && id !== currentUserId
  );

  if (otherParticipants.length === 0) {
    if (otherInvited.length > 0) {
      const online =
        Boolean(call.calleeOnline) ||
        (call.invitedOnlineUserIds || []).some((id) => otherInvited.includes(id));
      if (online) {
        return {
          phase: "ringing",
          label: "Ringing...",
          compactLabel: "Ringing",
          showTimer: false,
          connectedAt: null,
        };
      }
      return {
        phase: "calling",
        label: "Calling...",
        compactLabel: "Calling",
        showTimer: false,
        connectedAt: null,
      };
    }
    return {
      phase: "waiting",
      label: "Waiting for others...",
      compactLabel: "Waiting",
      showTimer: false,
      connectedAt: null,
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
    };
  }

  return {
    phase: "connecting",
    label: "Connecting...",
    compactLabel: "Connecting",
    showTimer: false,
    connectedAt: null,
  };
}
