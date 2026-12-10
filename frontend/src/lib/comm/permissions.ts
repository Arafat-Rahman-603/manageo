export type GroupPermissionScope = "everyone" | "admins_only" | "selected_members";

export type GroupPermissionKey =
  | "sendMessages"
  | "editGroupInfo"
  | "addMembers"
  | "startCalls"
  | "pinMessages";

export type GroupPermissionAllowlistKey =
  | "allowedSenders"
  | "allowedInfoEditors"
  | "allowedMemberAdders"
  | "allowedCallStarters"
  | "allowedMessagePinners";

export interface GroupPermissionsShape {
  sendMessages: GroupPermissionScope;
  editGroupInfo: GroupPermissionScope;
  addMembers: GroupPermissionScope;
  startCalls: GroupPermissionScope;
  pinMessages: GroupPermissionScope;
  allowedSenders: string[];
  allowedInfoEditors: string[];
  allowedMemberAdders: string[];
  allowedCallStarters: string[];
  allowedMessagePinners: string[];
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

export const DEFAULT_GROUP_PERMISSIONS: GroupPermissionsShape = {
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

export function normalizeGroupPermissions(raw: unknown): GroupPermissionsShape {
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

/**
 * Evaluates whether `userId` is permitted to perform `permission` in a conversation.
 * Non-group conversations allow all actions (for their participants).
 * Group admins always have every permission regardless of scope.
 */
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
