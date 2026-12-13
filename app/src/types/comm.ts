export interface CommAttachment {
  url: string;
  publicId: string;
  resourceType?: string;
  originalFilename?: string;
}

export type CommRingtonePreset =
  | "manageo_chime"
  | "classic_ring"
  | "crystal_marimba"
  | "soft_piano"
  | "digital_pulse"
  | "custom"
  | "silent";

export interface CommSettingsDTO {
  ringtone: CommRingtonePreset;
  ringtoneVolume: number;
  muteMessageChime: boolean;
  customRingtoneUrl?: string;
  customRingtonePublicId?: string;
  customRingtoneName?: string;
}

export interface CommUser {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
  isPlatformAdmin?: boolean;
  isSupportTeam?: boolean;
  commSettings?: CommSettingsDTO;
}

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

export interface GroupPermissionsDTO {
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

export interface CommUserSummary {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
  online: boolean;
  isTeammate?: boolean;
  connectionStatus?: "none" | "pending_sent" | "pending_received" | "accepted" | "blocked";
}

export interface CommConversationParticipant {
  userId: string;
  name: string;
  email: string;
  avatarUrl?: string;
  online: boolean;
  role: "admin" | "member";
  lastReadAt: string;
  muted: boolean;
  pinned: boolean;
}

export interface CommLastMessageSummary {
  messageId: string;
  senderId: string;
  senderName: string;
  text: string;
  type: "text" | "attachment" | "call" | "system";
  createdAt: string;
}

export interface CallParticipantMediaState {
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  handRaised: boolean;
}

export interface CallParticipantDTO {
  userId: string;
  name: string;
  avatarUrl?: string;
  joinedAt: number;
  media: CallParticipantMediaState;
}

export interface ActiveCallDTO {
  callId: string;
  roomCode: string;
  conversationId?: string;
  workspaceId?: string;
  title: string;
  callCategory?: "direct" | "professional";
  agenda?: string;
  mode: "audio" | "video";
  isGroup: boolean;
  hostId: string;
  hostName: string;
  status: "ringing" | "active" | "ended";
  isLocked?: boolean;
  startedAt: number;
  answeredAt?: number | null;
  connectedAt?: number | null;
  invitedOnlineUserIds?: string[];
  calleeOnline?: boolean;
  participants: CallParticipantDTO[];
  invitedUserIds: string[];
}

export interface CallHistoryDTO {
  id: string;
  roomCode: string;
  conversationId?: string;
  workspaceId?: string;
  title: string;
  callCategory?: "direct" | "professional";
  agenda?: string;
  mode: "audio" | "video";
  isGroup: boolean;
  hostId: string;
  status: "ringing" | "active" | "ended" | "missed" | "declined";
  startedAt: string;
  endedAt?: string | null;
  durationSeconds: number;
  participantCount: number;
}

export interface CommConversationDTO {
  id: string;
  type: "direct" | "group";
  name: string;
  description?: string;
  avatarColor?: string;
  workspaceId?: string;
  workspaceName?: string;
  isWorkspaceChannel?: boolean;
  groupPermissions?: GroupPermissionsDTO;
  createdBy: string;
  requestStatus: "pending" | "accepted" | "declined";
  requestedBy?: string;
  requestMessageCount: number;
  isBlockedByMe?: boolean;
  isBlockedByPeer?: boolean;
  isArchived?: boolean;
  participants: CommConversationParticipant[];
  lastMessage?: CommLastMessageSummary;
  lastMessageAt: string;
  unreadCount: number;
  activeCall?: ActiveCallDTO | null;
}

export interface CommReactionDTO {
  emoji: string;
  userIds: string[];
}

export interface CommMessageDTO {
  id: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  senderEmail?: string;
  senderAvatarUrl?: string;
  type: "text" | "attachment" | "call" | "system";
  content: string;
  attachments: CommAttachment[];
  replyTo?: {
    messageId: string;
    senderName: string;
    preview: string;
  };
  reactions: CommReactionDTO[];
  readBy: Array<{ userId: string; readAt: string }>;
  callMetadata?: {
    callId: string;
    roomCode?: string;
    mode: "audio" | "video";
    status: "ringing" | "active" | "ended" | "missed" | "declined";
    durationSeconds?: number;
    participantCount?: number;
  };
  editedAt?: string | null;
  pinnedAt?: string | null;
  pinnedByName?: string;
  viewOnce?: boolean;
  viewOnceOpened?: boolean;
  viewOnceMediaKind?: "image" | "video";
  isDeleted: boolean;
  createdAt: string;
}

export interface AiIncidentCallDTO {
  incidentId: string;
  title: string;
  severity: "critical" | "high" | "warning";
  source: "health_check" | "server_error" | "client_error" | "script" | "manual";
  summary: string;
  diagnosis: string;
  suggestedFix: string;
  route?: string;
  metrics?: Record<string, unknown>;
  spokenBriefing: string;
  voiceLang: "en-US" | "bn-BD";
  occurrences: number;
  createdAt: string;
  status?: "open" | "acknowledged" | "resolved";
}

export interface RingtonePresetMeta {
  id: CommRingtonePreset;
  label: string;
  description: string;
}

export const RINGTONE_PRESETS: RingtonePresetMeta[] = [
  {
    id: "manageo_chime",
    label: "Manageo Signature",
    description: "Warm harmonic dual chime",
  },
  {
    id: "classic_ring",
    label: "Classic Phone",
    description: "Traditional alternating trill",
  },
  {
    id: "crystal_marimba",
    label: "Crystal Marimba",
    description: "Bright ascending marimba notes",
  },
  {
    id: "soft_piano",
    label: "Soft Piano",
    description: "Gentle chord progression",
  },
  {
    id: "digital_pulse",
    label: "Digital Pulse",
    description: "Crisp modern synth beep",
  },
  {
    id: "silent",
    label: "Silent (Visual Only)",
    description: "Mute call ringtone",
  },
];
