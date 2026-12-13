import type {
  GroupPermissionScope,
  GroupPermissionsShape,
} from "@/lib/comm/permissions";

export type { GroupPermissionScope };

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

export type GroupPermissionsDTO = GroupPermissionsShape;

export interface CommUserSummary {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
  online: boolean;
  isTeammate?: boolean;
  connectionStatus?: "none" | "pending_sent" | "pending_received" | "accepted" | "declined" | "blocked";
}

export interface CommE2eePublicKeyJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}

export interface CommConversationTheme {
  preset: "default" | "ocean" | "sunset" | "forest" | "violet" | "rose" | "custom";
  accentColor?: string;
  bgGradient?: string;
  bgPattern?: "dots" | "grid" | "none";
  bgImageUrl?: string;
  bgImagePublicId?: string;
  bgOpacity?: number;
  bgBlur?: number;
  bgFit?: "cover" | "contain";
  bgPosition?: "top" | "center" | "bottom";
  quickEmoji?: string;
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
  e2eePublicKey?: CommE2eePublicKeyJwk;
}

export interface CommLastMessageSummary {
  messageId: string;
  senderId: string;
  senderName: string;
  text: string;
  type: "text" | "attachment" | "call" | "system";
  createdAt: string;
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
  disappearingSeconds?: number;
  isEncrypted?: boolean;
  theme?: CommConversationTheme;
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
  isEncrypted?: boolean;
  encryptionIv?: string;
  expiresAt?: string | null;
  isDeleted: boolean;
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

export interface CallPeerSummaryDTO {
  userId: string;
  name: string;
  avatarUrl?: string;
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
  invitedPeers?: CallPeerSummaryDTO[];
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

export interface CallReactionBurst {
  id: string;
  userId: string;
  userName: string;
  emoji: string;
  timestamp: number;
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
}

export type CommRealtimeEvent =
  | {
      type: "chat:message";
      conversationId: string;
      message: CommMessageDTO;
    }
  | {
      type: "chat:message_updated";
      conversationId: string;
      message: CommMessageDTO;
    }
  | {
      type: "chat:message_deleted";
      conversationId: string;
      messageId: string;
    }
  | {
      type: "chat:reaction";
      conversationId: string;
      messageId: string;
      reactions: CommReactionDTO[];
    }
  | {
      type: "chat:read";
      conversationId: string;
      userId: string;
      readAt: string;
    }
  | {
      type: "chat:typing";
      conversationId: string;
      userId: string;
      userName: string;
      isTyping: boolean;
    }
  | {
      type: "chat:conversation_updated";
      conversationId: string;
      removedUserId?: string;
      deleted?: boolean;
    }
  | {
      type: "chat:request_updated";
      conversationId: string;
      requestStatus: "pending" | "accepted" | "declined";
    }
  | {
      type: "comm:block_updated";
      blockerId: string;
      blockedId: string;
      blocked: boolean;
    }
  | {
      type: "presence:update";
      userId: string;
      online: boolean;
    }
  | {
      type: "call:incoming";
      call: ActiveCallDTO;
    }
  | {
      type: "call:accepted";
      callId: string;
      userId: string;
      call: ActiveCallDTO;
    }
  | {
      type: "call:connected";
      callId: string;
      connectedAt: number;
      call: ActiveCallDTO;
    }
  | {
      type: "call:declined";
      callId: string;
      userId: string;
      ended?: boolean;
    }
  | {
      type: "call:participant_joined";
      callId: string;
      participant: CallParticipantDTO;
      call: ActiveCallDTO;
    }
  | {
      type: "call:participant_left";
      callId: string;
      userId: string;
      call: ActiveCallDTO;
    }
  | {
      type: "call:media_updated";
      callId: string;
      userId: string;
      media: CallParticipantMediaState;
    }
  | {
      type: "call:room_locked";
      callId: string;
      isLocked: boolean;
    }
  | {
      type: "call:kicked";
      callId: string;
      reason?: string;
    }
  | {
      type: "call:reaction";
      callId: string;
      reaction: CallReactionBurst;
    }
  | {
      type: "call:ended";
      callId: string;
      conversationId?: string;
      reason?: "ended" | "missed" | "declined" | "timeout";
    }
  | {
      type: "call:force_mute";
      callId: string;
      byUserId: string;
      targetUserId?: string;
    }
  | {
      type: "chat:cleared";
      conversationId: string;
      userId: string;
    }
  | {
      type: "rtc:signal";
      callId: string;
      fromUserId: string;
      targetUserId: string;
      signalType: "offer" | "answer" | "ice";
      payload: unknown;
    }
  | {
      type: "ai:incident_call";
      incident: AiIncidentCallDTO;
    }
  | {
      type: "ai:incident_resolved";
      incidentId: string;
      status: "acknowledged" | "resolved";
    };
