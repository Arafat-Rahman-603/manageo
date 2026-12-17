"use client";

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Ban,
  Bell,
  BellOff,
  Briefcase,
  Building2,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Crop,
  Edit3,
  Eraser,
  Eye,
  FileText,
  Film,
  FolderOpen,
  Info,
  Link2,
  Loader2,
  Lock,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  MessagesSquare,
  Mic,
  MoreVertical,
  Palette,
  Paperclip,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  Pin,
  PinOff,
  Play,
  Reply,
  Search,
  Send,
  Shield,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  Smile,
  SmilePlus,
  Image as ImageIcon,
  Plus,
  Timer,
  Trash2,
  Upload,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  Video,
  X,
} from "lucide-react";
import { useComm } from "@/context/CommContext";
import { CommAvatar } from "@/components/comm/CommAvatar";
import { CommErrorBoundary } from "@/components/comm/CommErrorBoundary";
import { EmojiPickerPopover } from "@/components/comm/EmojiPickerPopover";
import { VoiceNotePlayer } from "@/components/comm/VoiceNotePlayer";
import { WallpaperCropModal } from "@/components/comm/WallpaperCropModal";
import { commRingtone, RINGTONE_PRESETS } from "@/lib/comm/ringtone";
import {
  computeSafetyFingerprint,
  decryptE2eeText,
  deriveSharedAesKey,
  encryptE2eeText,
  ensureUserE2eeIdentity,
  isEncryptedPayload,
} from "@/lib/comm/e2ee";
import type {
  CallHistoryDTO,
  CommAttachment,
  CommConversationDTO,
  CommConversationParticipant,
  CommConversationTheme,
  CommE2eePublicKeyJwk,
  CommMessageDTO,
  CommRealtimeEvent,
  CommRingtonePreset,
  CommSettingsDTO,
  CommUserSummary,
  GroupPermissionsDTO,
} from "@/lib/comm/types";
import {
  hasGroupPermission,
  normalizeGroupPermissions,
  PERMISSION_ALLOWLIST_MAP,
  type GroupPermissionKey,
  type GroupPermissionScope,
} from "@/lib/comm/permissions";
import { subscribeToCommEvents } from "@/lib/notifications/notification-events";
import {
  isNativeBubblesAllowed,
  isNativeManageoApp,
} from "@/lib/notifications/dispatch-client-notification";
import { AttachmentUpload, type Attachment } from "@/components/ui/AttachmentUpload";
import { FilePreviewModal, type PreviewableFile } from "@/components/ui/FilePreviewModal";
import { uploadFile } from "@/actions/cloudinary.actions";
import {
  buildAssetProxyUrl,
  isAudioAsset,
  isImageAsset,
  isVideoAsset,
} from "@/lib/media-utils";

const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const QUICK_EMOJI_OPTIONS = ["👍", "❤️", "😂", "🔥", "🎉", "😍", "🙏", "⚡"];

const CHAT_THEME_PRESETS: Record<
  Exclude<CommConversationTheme["preset"], "custom">,
  {
    label: string;
    accentColor: string;
    bgGradient: string;
    bgPattern: "dots" | "grid" | "none";
  }
> = {
  default: {
    label: "Stitch Default",
    accentColor: "",
    bgGradient: "",
    bgPattern: "dots",
  },
  ocean: {
    label: "Deep Ocean",
    accentColor: "#0284c7",
    bgGradient:
      "linear-gradient(160deg, rgba(14,165,233,0.14) 0%, rgba(30,58,138,0.08) 100%)",
    bgPattern: "dots",
  },
  sunset: {
    label: "Warm Sunset",
    accentColor: "#ea580c",
    bgGradient:
      "linear-gradient(160deg, rgba(249,115,22,0.14) 0%, rgba(225,29,72,0.08) 100%)",
    bgPattern: "dots",
  },
  forest: {
    label: "Emerald Forest",
    accentColor: "#059669",
    bgGradient:
      "linear-gradient(160deg, rgba(16,185,129,0.14) 0%, rgba(6,78,59,0.08) 100%)",
    bgPattern: "grid",
  },
  violet: {
    label: "Electric Violet",
    accentColor: "#7c3aed",
    bgGradient:
      "linear-gradient(160deg, rgba(139,92,246,0.14) 0%, rgba(67,56,202,0.08) 100%)",
    bgPattern: "dots",
  },
  rose: {
    label: "Crimson Rose",
    accentColor: "#e11d48",
    bgGradient:
      "linear-gradient(160deg, rgba(244,63,94,0.14) 0%, rgba(159,18,57,0.08) 100%)",
    bgPattern: "grid",
  },
};

const SENDER_ACCENT_CLASSES = [
  "text-sky-600 dark:text-sky-400",
  "text-emerald-600 dark:text-emerald-400",
  "text-amber-600 dark:text-amber-400",
  "text-violet-600 dark:text-violet-400",
  "text-rose-600 dark:text-rose-400",
  "text-teal-600 dark:text-teal-400",
  "text-indigo-600 dark:text-indigo-400",
  "text-orange-600 dark:text-orange-400",
];

function getSenderAccentClass(senderId: string): string {
  let hash = 0;
  for (let i = 0; i < senderId.length; i++) {
    hash = (hash * 31 + senderId.charCodeAt(i)) >>> 0;
  }
  return SENDER_ACCENT_CLASSES[hash % SENDER_ACCENT_CLASSES.length];
}

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatDayLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const todayKey = now.toDateString();
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (date.toDateString() === todayKey) return "Today";
  if (date.toDateString() === yest.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

function formatCompactDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function extractMeetRoomCode(text: string): string | null {
  const m = text.match(/\/dashboard\/messages\/meet\/([a-z0-9-]+)/i);
  return m?.[1]?.toLowerCase() || null;
}

interface MemoMessageBubbleProps {
  msg: CommMessageDTO;
  decryptedText?: string;
  seenByPeers: CommConversationParticipant[];
  themeAccentColor?: string;
  showDay: boolean;
  isMine: boolean;
  isGroup: boolean;
  isFirstInGroup: boolean;
  currentUserId: string;
  otherParticipantsCount: number;
  menuVisible: boolean;
  reactionPickerOpen: boolean;
  isJoiningCall: boolean;
  isHighlighted: boolean;
  canPin: boolean;
  activeCallId?: string | null;
  onToggleBubbleMenu: (msgId: string) => void;
  onOpenPreview: (file: PreviewableFile, gallery?: PreviewableFile[]) => void;
  onOpenViewOnce: (msg: CommMessageDTO) => void;
  onReply: (msg: CommMessageDTO) => void;
  onToggleReactionPicker: (msgId: string) => void;
  onToggleReaction: (msgId: string, emoji: string) => void;
  onTogglePin: (msg: CommMessageDTO) => void;
  onEdit: (msg: CommMessageDTO) => void;
  onDelete: (msg: CommMessageDTO) => void;
  onJoinCall: (callIdOrCode: string) => void;
  onJumpToMessage: (msgId: string) => void;
}

function FloatingReactionBar({
  anchorRef,
  isMine,
  showMoreReactions,
  setShowMoreReactions,
  onSelectEmoji,
}: {
  anchorRef: React.RefObject<HTMLDivElement | null>;
  isMine: boolean;
  showMoreReactions: boolean;
  setShowMoreReactions: React.Dispatch<React.SetStateAction<boolean>>;
  onSelectEmoji: (emoji: string) => void;
}) {
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const updatePos = useCallback(() => {
    if (typeof window === "undefined" || !anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const barWidth = 276;
    const barHeight = 46;
    const gap = 8;

    const top =
      rect.top - barHeight - gap >= 12
        ? rect.top - barHeight - gap
        : Math.min(vh - barHeight - 12, rect.bottom + gap);
    const preferredLeft = isMine ? rect.right - barWidth : rect.left;
    const left = Math.max(12, Math.min(window.innerWidth - barWidth - 12, preferredLeft));
    setCoords({ top, left });
  }, [anchorRef, isMine]);

  useEffect(() => {
    const timer = window.setTimeout(() => updatePos(), 0);
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [updatePos]);

  if (!coords || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      onClick={(ev) => ev.stopPropagation()}
      style={{
        position: "fixed",
        top: coords.top,
        left: coords.left,
        zIndex: 110,
      }}
      className="flex items-center gap-1 rounded-full border border-outline-variant/60 bg-surface-container-high px-2.5 py-1 shadow-2xl backdrop-blur-xl"
    >
      {QUICK_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          onClick={() => {
            setShowMoreReactions(false);
            onSelectEmoji(emoji);
          }}
          className="rounded-full p-1 text-base transition hover:scale-125"
        >
          {emoji}
        </button>
      ))}
      <button
        ref={moreBtnRef}
        type="button"
        onClick={() => setShowMoreReactions((v) => !v)}
        className={`flex h-7 w-7 items-center justify-center rounded-full border border-outline-variant/50 transition ${
          showMoreReactions
            ? "bg-stitch-primary text-on-primary"
            : "bg-surface-container text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
        }`}
        title="More emojis"
        aria-label="More reaction emojis"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
      {showMoreReactions && (
        <EmojiPickerPopover
          position="bottom"
          align={isMine ? "right" : "left"}
          anchorRef={moreBtnRef}
          onSelect={(emoji) => {
            setShowMoreReactions(false);
            onSelectEmoji(emoji);
          }}
          onClose={() => setShowMoreReactions(false)}
        />
      )}
    </div>,
    document.body
  );
}

const MemoMessageBubble = memo(function MemoMessageBubble({
  msg,
  decryptedText,
  seenByPeers,
  themeAccentColor,
  showDay,
  isMine,
  isGroup,
  isFirstInGroup,
  currentUserId,
  otherParticipantsCount,
  menuVisible,
  reactionPickerOpen,
  isJoiningCall,
  isHighlighted,
  canPin,
  activeCallId,
  onToggleBubbleMenu,
  onOpenPreview,
  onOpenViewOnce,
  onReply,
  onToggleReactionPicker,
  onToggleReaction,
  onTogglePin,
  onEdit,
  onDelete,
  onJoinCall,
  onJumpToMessage,
}: MemoMessageBubbleProps) {
  const longPressTimerRef = useRef<number | null>(null);
  const longPressResetTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const touchOriginRef = useRef<{ x: number; y: number } | null>(null);
  const swipeAxisRef = useRef<"pending" | "horizontal" | "vertical">("pending");
  const swipeTriggeredRef = useRef(false);
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);
  const bubbleContainerRef = useRef<HTMLDivElement | null>(null);
  const [showMoreReactions, setShowMoreReactions] = useState(false);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
      }
      if (longPressResetTimerRef.current !== null) {
        window.clearTimeout(longPressResetTimerRef.current);
      }
    };
  }, []);

  const triggerBubbleMenu = () => {
    if (msg.isDeleted) return;
    clearLongPress();
    longPressTriggeredRef.current = true;
    if (longPressResetTimerRef.current !== null) {
      window.clearTimeout(longPressResetTimerRef.current);
    }
    longPressResetTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = false;
    }, 450);
    if (typeof navigator !== "undefined" && navigator.vibrate) {
      navigator.vibrate(15);
    }
    onToggleBubbleMenu(msg.id);
  };
  const resolvedContent = decryptedText ??
    (msg.isEncrypted && isEncryptedPayload(msg.content)
      ? "End-to-end encrypted message (key unavailable on this device)"
      : msg.content);
  const readCountByOthers = msg.readBy.filter((r) => r.userId !== currentUserId).length;
  const imageAtts = msg.attachments.filter((a) => isImageAsset(a));
  const audioAtts = msg.attachments.filter((a) => !isImageAsset(a) && isAudioAsset(a));
  const videoAtts = msg.attachments.filter(
    (a) => !isImageAsset(a) && !isAudioAsset(a) && isVideoAsset(a)
  );
  const fileAtts = msg.attachments.filter(
    (a) => !isImageAsset(a) && !isAudioAsset(a) && !isVideoAsset(a)
  );
  const isPhotoOnly =
    !msg.isDeleted &&
    !msg.viewOnce &&
    imageAtts.length > 0 &&
    videoAtts.length === 0 &&
    audioAtts.length === 0 &&
    fileAtts.length === 0 &&
    !resolvedContent &&
    !msg.replyTo;
  const msgMeetCode =
    !msg.isDeleted && resolvedContent ? extractMeetRoomCode(resolvedContent) : null;
  const hasReactions = msg.reactions.length > 0 && !msg.isDeleted;

  const previewGalleryItems: PreviewableFile[] = useMemo(
    () =>
      imageAtts.map((ia) => ({
        title: ia.originalFilename || "Photo",
        url: buildAssetProxyUrl(ia.publicId, ia.url, {
          resourceType: ia.resourceType,
          filename: ia.originalFilename || ia.url,
        }),
        fallbackUrl: ia.url,
        originalFilename: ia.originalFilename,
        resourceType: ia.resourceType,
      })),
    [imageAtts]
  );

  return (
    <div id={`msg-${msg.id}`}>
      {showDay && (
        <div className="my-3 flex justify-center">
          <span
            suppressHydrationWarning
            className="rounded-full border border-outline-variant/40 bg-surface-container px-3 py-1 text-[11px] font-medium text-on-surface-variant shadow-xs"
          >
            {formatDayLabel(msg.createdAt)}
          </span>
        </div>
      )}

      {msg.type === "system" ? (
        <div className="my-1.5 flex justify-center">
          <span className="rounded-full border border-outline-variant/30 bg-surface-container-low/90 px-3 py-1 text-[11px] text-on-surface-variant">
            {msg.content}
          </span>
        </div>
      ) : msg.type === "call" && msg.callMetadata ? (
        (() => {
          const isLiveCallCard =
            (msg.callMetadata.status === "ringing" ||
              msg.callMetadata.status === "active") &&
            Boolean(activeCallId && activeCallId === msg.callMetadata.callId);
          return (
            <div className="my-2 flex justify-center">
              <div className="flex items-center gap-3 rounded-2xl border border-outline-variant/50 bg-surface-container px-4 py-2.5 text-xs shadow-xs">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-stitch-primary/30 bg-primary-container/60 text-on-primary-container">
                  {msg.callMetadata.mode === "video" ? (
                    <Video className="h-4 w-4" />
                  ) : (
                    <Phone className="h-4 w-4" />
                  )}
                </div>
                <div>
                  <p className="font-semibold text-on-surface">
                    {msg.senderName} ·{" "}
                    {msg.callMetadata.mode === "video" ? "Video Call" : "Audio Call"}
                  </p>
                  <p className="text-[11px] text-on-surface-variant">
                    {isLiveCallCard
                      ? "Active now"
                      : msg.callMetadata.durationSeconds
                        ? `Ended · ${formatCompactDuration(msg.callMetadata.durationSeconds)}`
                        : msg.callMetadata.status === "missed"
                          ? "Missed call"
                          : msg.callMetadata.status === "declined"
                            ? "Declined"
                            : "Ended"}
                  </p>
                </div>
                {isLiveCallCard && (
                  <button
                    type="button"
                    disabled={isJoiningCall}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onJoinCall(msg.callMetadata!.callId);
                    }}
                    className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {isJoiningCall ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>Joining...</span>
                      </>
                    ) : (
                      <span>Join</span>
                    )}
                  </button>
                )}
              </div>
            </div>
          );
        })()
      ) : (
        <div
          className={`group flex items-start gap-2 ${
            isMine ? "justify-end" : "justify-start"
          } ${isFirstInGroup ? "mt-2.5" : "mt-0.5"} ${hasReactions ? "mb-3" : ""}`}
        >
          {!isMine &&
            (isFirstInGroup ? (
              <CommAvatar
                name={msg.senderName}
                userId={msg.senderId}
                avatarUrl={msg.senderAvatarUrl}
                size="sm"
                className="mt-0.5"
              />
            ) : (
              <div className="w-9 shrink-0" aria-hidden="true" />
            ))}

          <div
            style={
              swipeOffsetX > 0
                ? {
                    transform: `translateX(${swipeOffsetX}px)`,
                    transition: "none",
                  }
                : { transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)" }
            }
            className={`relative flex max-w-[82%] touch-pan-y flex-col sm:max-w-[68%] ${
              isMine ? "items-end" : "items-start"
            }`}
          >
            {swipeOffsetX > 4 && (
              <div
                aria-hidden="true"
                style={{
                  opacity: Math.min(1, swipeOffsetX / 44),
                  transform: `translateY(-50%) scale(${
                    swipeOffsetX >= 48 ? 1.12 : 0.65 + 0.35 * Math.min(1, swipeOffsetX / 48)
                  })`,
                }}
                className={`pointer-events-none absolute -left-9 top-1/2 flex h-7 w-7 items-center justify-center rounded-full shadow-sm transition-colors ${
                  swipeOffsetX >= 48
                    ? "bg-stitch-primary text-on-primary"
                    : "bg-surface-container-high text-stitch-primary"
                }`}
              >
                <Reply className="h-3.5 w-3.5" />
              </div>
            )}
            <div
              ref={bubbleContainerRef}
              translate="no"
              onContextMenu={(ev) => {
                if (msg.isDeleted) return;
                ev.preventDefault();
                ev.stopPropagation();
                triggerBubbleMenu();
              }}
              onClickCapture={(ev) => {
                if (longPressTriggeredRef.current) {
                  ev.preventDefault();
                  ev.stopPropagation();
                  longPressTriggeredRef.current = false;
                }
              }}
              onTouchStart={(ev) => {
                if (msg.isDeleted) return;
                clearLongPress();
                longPressTriggeredRef.current = false;
                swipeAxisRef.current = "pending";
                const t = ev.touches[0];
                if (t) {
                  touchOriginRef.current = { x: t.clientX, y: t.clientY };
                }
                swipeTriggeredRef.current = false;
                longPressTimerRef.current = window.setTimeout(() => {
                  triggerBubbleMenu();
                }, 360);
              }}
              onTouchMove={(ev) => {
                const origin = touchOriginRef.current;
                const t = ev.touches[0];
                if (!origin || !t) {
                  clearLongPress();
                  return;
                }
                const dx = t.clientX - origin.x;
                const dy = t.clientY - origin.y;
                if (Math.hypot(dx, dy) > 10) {
                  clearLongPress();
                }
                if (swipeAxisRef.current === "pending" && Math.hypot(dx, dy) >= 10) {
                  swipeAxisRef.current =
                    dx > 8 && dx > Math.abs(dy) * 1.25 ? "horizontal" : "vertical";
                }
                if (swipeAxisRef.current === "horizontal" && !msg.isDeleted) {
                  const raw = Math.max(0, dx);
                  const damped = raw <= 52 ? raw : 52 + (raw - 52) * 0.35;
                  const clamped = Math.min(72, Math.round(damped));
                  setSwipeOffsetX(clamped);
                  if (clamped >= 48 && !swipeTriggeredRef.current) {
                    swipeTriggeredRef.current = true;
                    if (typeof navigator !== "undefined" && navigator.vibrate) {
                      navigator.vibrate(15);
                    }
                  } else if (clamped < 36 && swipeTriggeredRef.current) {
                    swipeTriggeredRef.current = false;
                  }
                }
              }}
              onTouchEnd={() => {
                clearLongPress();
                if (swipeTriggeredRef.current && !msg.isDeleted) {
                  onReply(msg);
                }
                swipeAxisRef.current = "pending";
                swipeTriggeredRef.current = false;
                touchOriginRef.current = null;
                setSwipeOffsetX(0);
              }}
              onTouchCancel={() => {
                clearLongPress();
                longPressTriggeredRef.current = false;
                swipeAxisRef.current = "pending";
                swipeTriggeredRef.current = false;
                touchOriginRef.current = null;
                setSwipeOffsetX(0);
              }}
              style={
                isMine && !isPhotoOnly && themeAccentColor
                  ? { backgroundColor: themeAccentColor, color: "#ffffff", WebkitTouchCallout: "none" }
                  : { WebkitTouchCallout: "none" }
              }
              className={`notranslate relative w-full select-none md:select-text transition-shadow ${
                isHighlighted ? "ring-2 ring-stitch-primary ring-offset-2 ring-offset-stitch-surface" : ""
              } ${
                isPhotoOnly
                  ? "rounded-2xl bg-surface-container p-1 shadow-sm"
                  : isMine
                    ? `rounded-2xl ${isFirstInGroup ? "rounded-tr-none" : ""} bg-stitch-primary px-3.5 py-2 text-on-primary shadow-sm`
                    : `rounded-2xl ${isFirstInGroup ? "rounded-tl-none" : ""} border border-outline-variant/35 bg-surface-container px-3.5 py-2 text-on-surface shadow-sm`
              }`}
            >
              {/* Speech-bubble SVG tail */}
              {!isPhotoOnly && isFirstInGroup && isMine && (
                <svg
                  aria-hidden="true"
                  width="9"
                  height="12"
                  viewBox="0 0 9 12"
                  style={themeAccentColor ? { color: themeAccentColor } : undefined}
                  className="pointer-events-none absolute -right-2 top-0 text-stitch-primary"
                >
                  <path d="M0 0H7.5C8.6 0 9.1 1.2 8.4 2L0 11.5V0Z" fill="currentColor" />
                </svg>
              )}
              {!isPhotoOnly && isFirstInGroup && !isMine && (
                <svg
                  aria-hidden="true"
                  width="9"
                  height="12"
                  viewBox="0 0 9 12"
                  className="pointer-events-none absolute -left-2 top-0 text-surface-container"
                >
                  <path d="M9 0H1.5C0.4 0 -0.1 1.2 0.6 2L9 11.5V0Z" fill="currentColor" />
                </svg>
              )}

              {/* Sender Name + Email inside incoming group bubble */}
              {!isMine && isGroup && isFirstInGroup && !msg.isDeleted && !isPhotoOnly && (
                <div className="mb-1 flex flex-wrap items-baseline gap-1.5">
                  <span className={`text-xs font-bold ${getSenderAccentClass(msg.senderId)}`}>
                    ~ {msg.senderName}
                  </span>
                  {msg.senderEmail && (
                    <span className="truncate text-[10px] text-on-surface-variant">
                      {msg.senderEmail}
                    </span>
                  )}
                </div>
              )}

              {msg.replyTo && (
                <button
                  type="button"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (msg.replyTo?.messageId) {
                      onJumpToMessage(msg.replyTo.messageId);
                    }
                  }}
                  className={`mb-2 block w-full rounded-xl border-l-2 px-2.5 py-1.5 text-left text-[11px] transition hover:opacity-85 ${
                    isMine
                      ? "border-on-primary/70 bg-on-primary/15 text-on-primary/90"
                      : "border-stitch-primary bg-surface-container-high text-on-surface-variant"
                  }`}
                >
                  <p className="font-semibold">{msg.replyTo.senderName}</p>
                  <p className="truncate">{msg.replyTo.preview}</p>
                </button>
              )}

              {msg.isDeleted ? (
                <p className="text-xs italic opacity-75">This message was deleted</p>
              ) : msg.viewOnce ? (
                <>
                  <button
                    type="button"
                    disabled={isMine || Boolean(msg.viewOnceOpened)}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (!isMine && !msg.viewOnceOpened) {
                        onOpenViewOnce(msg);
                      }
                    }}
                    className={`flex w-full min-w-[200px] items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-xs transition ${
                      isMine
                        ? "border-on-primary/25 bg-on-primary/15 text-on-primary"
                        : msg.viewOnceOpened
                          ? "border-outline-variant/40 bg-surface-container-high/60 text-on-surface-variant opacity-75"
                          : "border-stitch-primary/40 bg-primary-container/50 text-on-surface hover:bg-primary-container/70"
                    }`}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-current text-[11px] font-bold">
                      1
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">
                        {msg.viewOnceMediaKind === "video"
                          ? msg.viewOnceOpened
                            ? "Video opened"
                            : isMine
                              ? "View-once video sent"
                              : "View-once video"
                          : msg.viewOnceOpened
                            ? "Photo opened"
                            : isMine
                              ? "View-once photo sent"
                              : "View-once photo"}
                      </p>
                      <p className="text-[10px] opacity-80">
                        {msg.viewOnceOpened
                          ? "Expired after viewing"
                          : isMine
                            ? "Recipient can open once"
                            : "Tap to view once"}
                      </p>
                    </div>
                    <Eye className="h-4 w-4 shrink-0 opacity-80" />
                  </button>
                  {resolvedContent && (
                    <p className="mt-2 whitespace-pre-wrap break-words text-[15px] sm:text-sm leading-relaxed">
                      {resolvedContent}
                    </p>
                  )}
                </>
              ) : (
                <>
                  {/* Photo Gallery */}
                  {imageAtts.length > 0 && (
                    <div
                      className={`overflow-hidden rounded-xl ${
                        msg.content || videoAtts.length > 0 || audioAtts.length > 0 || fileAtts.length > 0
                          ? "mb-2"
                          : ""
                      } ${
                        imageAtts.length > 1
                          ? "grid w-[min(70vw,320px)] grid-cols-2 gap-1.5"
                          : "w-[min(70vw,300px)]"
                      }`}
                    >
                      {imageAtts.map((att, aIdx) => {
                        const proxyUrl = buildAssetProxyUrl(att.publicId, att.url, {
                          resourceType: att.resourceType,
                          filename: att.originalFilename || att.url,
                        });
                        return (
                          <button
                            key={`${att.publicId}-${aIdx}`}
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onOpenPreview(previewGalleryItems[aIdx], previewGalleryItems);
                            }}
                            className="group/img relative block w-full overflow-hidden rounded-xl bg-surface-container-highest focus:outline-none"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={proxyUrl}
                              alt={att.originalFilename || "Photo attachment"}
                              draggable={false}
                              style={{ WebkitTouchCallout: "none" }}
                              className={`w-full select-none object-cover transition-transform duration-200 group-hover/img:scale-[1.03] ${
                                imageAtts.length > 1
                                  ? "h-32 sm:h-36"
                                  : "max-h-[320px] min-h-[140px]"
                              }`}
                            />
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Video Cards */}
                  {videoAtts.length > 0 && (
                    <div
                      className={`${
                        msg.content || audioAtts.length > 0 || fileAtts.length > 0 ? "mb-2" : ""
                      } space-y-1.5`}
                    >
                      {videoAtts.map((att, aIdx) => {
                        const proxyUrl = buildAssetProxyUrl(att.publicId, att.url, {
                          resourceType: att.resourceType || "video",
                          filename: att.originalFilename || att.url,
                        });
                        return (
                          <button
                            key={`${att.publicId}-vid-${aIdx}`}
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onOpenPreview({
                                title: att.originalFilename || "Video",
                                url: proxyUrl,
                                fallbackUrl: att.url,
                                originalFilename: att.originalFilename,
                                resourceType: att.resourceType || "video",
                              });
                            }}
                            className={`flex w-full min-w-[220px] items-center gap-3 rounded-xl p-2.5 text-left text-xs transition ${
                              isMine
                                ? "bg-on-primary/15 text-on-primary hover:bg-on-primary/25"
                                : "bg-surface-container-high text-on-surface hover:bg-surface-container-highest"
                            }`}
                          >
                            <div
                              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                                isMine ? "bg-on-primary/20" : "bg-primary-container text-on-primary-container"
                              }`}
                            >
                              <Play className="h-4 w-4 fill-current" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-semibold">
                                {att.originalFilename || "Video"}
                              </p>
                              <p className="flex items-center gap-1 text-[10px] opacity-80">
                                <Film className="h-3 w-3" />
                                <span>Tap to play video</span>
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Voice Notes */}
                  {audioAtts.length > 0 && (
                    <div className={`${msg.content || fileAtts.length > 0 ? "mb-2" : ""} space-y-1.5`}>
                      {audioAtts.map((att, aIdx) => {
                        const proxyUrl = buildAssetProxyUrl(att.publicId, att.url, {
                          resourceType: att.resourceType || "video",
                          filename: att.originalFilename || att.url,
                        });
                        return (
                          <VoiceNotePlayer
                            key={`${att.publicId}-${aIdx}`}
                            src={proxyUrl}
                            isMine={isMine}
                            filename={att.originalFilename}
                          />
                        );
                      })}
                    </div>
                  )}

                  {/* Non-image Document Cards */}
                  {fileAtts.length > 0 && (
                    <div className={`${msg.content ? "mb-2" : ""} space-y-1.5`}>
                      {fileAtts.map((att, aIdx) => {
                        const proxyUrl = buildAssetProxyUrl(att.publicId, att.url, {
                          resourceType: att.resourceType,
                          filename: att.originalFilename || att.url,
                        });
                        return (
                          <button
                            key={`${att.publicId}-${aIdx}`}
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onOpenPreview({
                                title: att.originalFilename || "Attachment",
                                url: proxyUrl,
                                fallbackUrl: att.url,
                                originalFilename: att.originalFilename,
                                resourceType: att.resourceType,
                              });
                            }}
                            className={`flex w-full items-center gap-2.5 rounded-xl p-2.5 text-left text-xs transition ${
                              isMine
                                ? "bg-on-primary/15 text-on-primary hover:bg-on-primary/25"
                                : "bg-surface-container-high text-on-surface hover:bg-surface-container-highest"
                            }`}
                          >
                            <div
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                                isMine ? "bg-on-primary/20" : "bg-surface-container"
                              }`}
                            >
                              <FileText className="h-4 w-4" />
                            </div>
                            <span className="truncate font-medium">
                              {att.originalFilename || "Open file"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {resolvedContent && (
                    <p
                      translate="no"
                      className="notranslate whitespace-pre-wrap break-words text-[15px] sm:text-sm leading-relaxed"
                    >
                      {resolvedContent}
                    </p>
                  )}

                  {/* Rich Interactive Meet Join Card when link is shared */}
                  {msgMeetCode && (
                    <div
                      onClick={(ev) => ev.stopPropagation()}
                      className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-outline-variant/40 bg-surface-container-high/95 px-3 py-2 text-xs text-on-surface"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Video className="h-4 w-4 shrink-0 text-stitch-primary" />
                        <span className="truncate font-mono text-[11px]">{msgMeetCode}</span>
                      </div>
                      <button
                        type="button"
                        disabled={isJoiningCall}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onJoinCall(msgMeetCode);
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        {isJoiningCall ? (
                          <>
                            <Loader2 className="h-3 w-3 animate-spin" />
                            <span>Joining...</span>
                          </>
                        ) : (
                          <span>Join Meet</span>
                        )}
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* Timestamp & Read Receipt */}
              <div
                className={
                  isPhotoOnly
                    ? "absolute bottom-2.5 right-2.5 flex items-center gap-1 rounded-full bg-surface-container-highest/90 px-2 py-0.5 text-[10px] text-on-surface backdrop-blur-sm"
                    : `mt-1 flex items-center justify-end gap-1 text-[10px] ${
                        isMine ? "text-on-primary/80" : "text-on-surface-variant"
                      }`
                }
              >
                {msg.pinnedAt && !msg.isDeleted && (
                  <span
                    className="inline-flex items-center gap-0.5 font-semibold"
                    title={msg.pinnedByName ? `Pinned by ${msg.pinnedByName}` : "Pinned message"}
                  >
                    <Pin className="h-2.5 w-2.5" />
                    <span>Pinned</span>
                  </span>
                )}
                {msg.isEncrypted && !msg.isDeleted && (
                  <span title="End-to-end encrypted" className="inline-flex">
                    <Lock className="h-2.5 w-2.5 opacity-80" />
                  </span>
                )}
                {msg.editedAt && !msg.isDeleted && <span>edited</span>}
                <span suppressHydrationWarning>{formatMessageTime(msg.createdAt)}</span>
                {isMine && !msg.isDeleted && (
                  readCountByOthers >= otherParticipantsCount ? (
                    <span
                      title="Seen"
                      className={`inline-flex items-center rounded-full px-1 py-0.5 ${
                        themeAccentColor
                          ? "bg-white/20 text-white"
                          : "bg-on-primary/15 text-on-primary"
                      }`}
                    >
                      <CheckCheck className="h-3 w-3" />
                    </span>
                  ) : readCountByOthers > 0 ? (
                    <CheckCheck
                      className={`h-3.5 w-3.5 ${
                        themeAccentColor ? "text-white" : "text-on-primary"
                      }`}
                    />
                  ) : (
                    <Check
                      className={`h-3.5 w-3.5 opacity-80 ${
                        themeAccentColor ? "text-white" : ""
                      }`}
                    />
                  )
                )}
              </div>

              {/* Desktop Hover Floating Action Bar (mobile uses full-width Bottom Action Sheet) */}
              {!msg.isDeleted && (
                <div
                  onClick={(ev) => ev.stopPropagation()}
                  className={`hidden md:group-hover:flex md:group-focus-within:flex absolute md:top-1/2 md:-translate-y-1/2 z-20 items-center gap-0.5 rounded-full border border-outline-variant/60 bg-surface-container-high px-1 py-0.5 text-on-surface shadow-lg ${
                    menuVisible ? "md:flex" : ""
                  } ${isMine ? "md:-left-2 md:-translate-x-full" : "md:-right-2 md:translate-x-full"}`}
                >
                    <button
                      type="button"
                      onClick={() => onReply(msg)}
                      className="rounded-lg p-1.5 hover:bg-surface-container-highest"
                      title="Reply"
                    >
                      <Reply className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleReactionPicker(msg.id)}
                      className="rounded-lg p-1.5 hover:bg-surface-container-highest"
                      title="React"
                    >
                      <SmilePlus className="h-3.5 w-3.5" />
                    </button>
                    {resolvedContent && (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(resolvedContent).catch(() => {});
                        }}
                        className="rounded-lg p-1.5 hover:bg-surface-container-highest"
                        title="Copy Text"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canPin && (
                      <button
                        type="button"
                        onClick={() => onTogglePin(msg)}
                        className="rounded-lg p-1.5 hover:bg-surface-container-highest"
                        title={msg.pinnedAt ? "Unpin message" : "Pin message"}
                      >
                        {msg.pinnedAt ? (
                          <PinOff className="h-3.5 w-3.5 text-stitch-primary" />
                        ) : (
                          <Pin className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                    {isMine && msg.type !== "call" && resolvedContent && (
                      <button
                        type="button"
                        onClick={() => onEdit(msg)}
                        className="rounded-lg p-1.5 hover:bg-surface-container-highest"
                        title="Edit"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDelete(msg)}
                      className="rounded-lg p-1.5 text-error hover:bg-surface-container-highest"
                      title="Delete message (Me / Everyone)"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
              )}
            </div>

            {/* Messenger-style Circular Mini Seen Avatars */}
            {isMine && seenByPeers.length > 0 && !msg.isDeleted && (
              <div
                className="mt-1 flex items-center justify-end gap-1 pr-0.5"
                title={`Seen by ${seenByPeers.map((p) => p.name).join(", ")}`}
              >
                {seenByPeers.slice(0, 4).map((peer) => (
                  <CommAvatar
                    key={peer.userId}
                    name={peer.name}
                    userId={peer.userId}
                    avatarUrl={peer.avatarUrl}
                    size="2xs"
                  />
                ))}
                {seenByPeers.length > 4 && (
                  <span className="text-[10px] font-semibold text-on-surface-variant">
                    +{seenByPeers.length - 4}
                  </span>
                )}
              </div>
            )}

            {/* Floating Portal Reaction Picker Popup */}
            {reactionPickerOpen && (
              <FloatingReactionBar
                anchorRef={bubbleContainerRef}
                isMine={isMine}
                showMoreReactions={showMoreReactions}
                setShowMoreReactions={setShowMoreReactions}
                onSelectEmoji={(emoji) => onToggleReaction(msg.id, emoji)}
              />
            )}

            {/* WhatsApp-style Overlapping Reaction Pills */}
            {hasReactions && (
              <div
                className={`relative z-10 -mt-2.5 flex flex-wrap gap-1 ${
                  isMine ? "mr-3 justify-end" : "ml-3 justify-start"
                }`}
              >
                {msg.reactions.map((r) => {
                  const reactedByMe = r.userIds.includes(currentUserId);
                  return (
                    <button
                      key={r.emoji}
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onToggleReaction(msg.id, r.emoji);
                      }}
                      className={`inline-flex items-center gap-1 rounded-full border-2 border-stitch-surface px-2 py-0.5 text-[11px] font-medium shadow-xs transition ${
                        reactedByMe
                          ? "bg-primary-container text-on-primary-container"
                          : "bg-surface-container-high text-on-surface"
                      }`}
                    >
                      <span>{r.emoji}</span>
                      <span>{r.userIds.length}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

function MessengerWorkspaceInner({
  initialConversations,
}: {
  initialConversations: CommConversationDTO[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    currentUser,
    activeCall,
    isJoiningCall,
    presenceOverrides,
    setUnreadMessagesCount,
    setActiveConversationId,
    floatingChatEnabled,
    setFloatingChatEnabled,
    floatingChatPosition,
    setFloatingChatPosition,
    floatingChatHideOnMobile,
    setFloatingChatHideOnMobile,
    browserNotificationPermission,
    requestBrowserNotificationPermission,
    commSettings,
    updateCommSettings,
    setCommSettingsLocal,
    startConversationCall,
    startInstantMeet,
    createMeetLinkOnly,
    joinCallRoomById,
  } = useComm();
  const [notifBannerDismissed, setNotifBannerDismissed] = useState(false);

  const initialChatParam = searchParams?.get("chat");
  const [conversations, setConversations] =
    useState<CommConversationDTO[]>(initialConversations);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (
      initialChatParam &&
      initialConversations.some((c) => c.id === initialChatParam)
    ) {
      return initialChatParam;
    }
    return initialConversations[0]?.id || null;
  });
  const [mobileShowThread, setMobileShowThread] = useState<boolean>(() =>
    Boolean(
      initialChatParam &&
        initialConversations.some((c) => c.id === initialChatParam)
    )
  );
  const [bubbleBannerDismissed, setBubbleBannerDismissed] = useState(false);
  const [nativeBubbleBannerVisible, setNativeBubbleBannerVisible] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("manageo-chat-thread-open", mobileShowThread);
    return () => {
      root.classList.remove("manageo-chat-thread-open");
    };
  }, [mobileShowThread]);

  useEffect(() => {
    const syncNativeBubble = () => {
      setNativeBubbleBannerVisible(
        isNativeManageoApp() && !isNativeBubblesAllowed()
      );
    };
    syncNativeBubble();
    window.addEventListener("manageo-native-perm-change", syncNativeBubble);
    return () => {
      window.removeEventListener("manageo-native-perm-change", syncNativeBubble);
    };
  }, []);
  const handledUrlParamsRef = useRef(false);

  const [leftTab, setLeftTab] = useState<
    "all" | "team" | "requests" | "groups" | "calls"
  >("all");
  const [requestSubTab, setRequestSubTab] = useState<
    "pending" | "declined" | "blocked"
  >("pending");
  const [showArchived, setShowArchived] = useState(false);
  const [rowMenuConvId, setRowMenuConvId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [joinCodeInput, setJoinCodeInput] = useState("");

  // E2EE, Theme & Avatar removal states
  const e2eeIdentityRef = useRef<{
    privateJwk: JsonWebKey;
    publicJwk: CommE2eePublicKeyJwk;
  } | null>(null);
  const sharedAesKeyRef = useRef<CryptoKey | null>(null);
  const [e2eeFingerprint, setE2eeFingerprint] = useState<string | null>(null);
  const [decryptedContentMap, setDecryptedContentMap] = useState<
    Record<string, string>
  >({});
  const [themeModalOpen, setThemeModalOpen] = useState(false);
  const themeDialogRef = useRef<HTMLDialogElement | null>(null);
  const [draftThemePreset, setDraftThemePreset] =
    useState<CommConversationTheme["preset"]>("default");
  const [draftThemeAccent, setDraftThemeAccent] = useState("#2563eb");
  const [draftThemeBgTint, setDraftThemeBgTint] = useState("#0f172a");
  const [draftThemeUseTint, setDraftThemeUseTint] = useState(false);
  const [draftThemePattern, setDraftThemePattern] =
    useState<NonNullable<CommConversationTheme["bgPattern"]>>("dots");
  const [draftThemeBgImageUrl, setDraftThemeBgImageUrl] = useState("");
  const [draftThemeBgImagePublicId, setDraftThemeBgImagePublicId] = useState("");
  const [draftThemeBgOpacity, setDraftThemeBgOpacity] = useState(0.45);
  const [draftThemeBgBlur, setDraftThemeBgBlur] = useState(0);
  const [draftThemeBgFit, setDraftThemeBgFit] = useState<"cover" | "contain">("cover");
  const [draftThemeBgPosition, setDraftThemeBgPosition] = useState<
    "top" | "center" | "bottom"
  >("center");
  const [pendingCropSource, setPendingCropSource] = useState<{
    src: string;
    fileName: string;
    isObjectUrl: boolean;
  } | null>(null);
  const [draftThemeQuickEmoji, setDraftThemeQuickEmoji] = useState("👍");
  const [uploadingThemeBg, setUploadingThemeBg] = useState(false);
  const [themeNotice, setThemeNotice] = useState<string | null>(null);
  const themeBgInputRef = useRef<HTMLInputElement | null>(null);
  const draftUnsavedBgPublicIdRef = useRef<string | null>(null);
  const [composerEmojiOpen, setComposerEmojiOpen] = useState(false);
  const composerEmojiBtnRef = useRef<HTMLButtonElement | null>(null);
  const [quickEmojiAnchor, setQuickEmojiAnchor] = useState<
    "composer" | "header" | null
  >(null);
  const quickEmojiBtnRef = useRef<HTMLButtonElement | null>(null);
  const headerMoreBtnRef = useRef<HTMLButtonElement | null>(null);
  const [themeCustomEmojiOpen, setThemeCustomEmojiOpen] = useState(false);
  const themeCustomEmojiBtnRef = useRef<HTMLButtonElement | null>(null);
  const [savingTheme, setSavingTheme] = useState(false);
  const [removingAvatar, setRemovingAvatar] = useState(false);
  const [avatarNotice, setAvatarNotice] = useState<string | null>(null);
  const [avatarRemovedOverride, setAvatarRemovedOverride] = useState(false);

  // Active thread messages state
  const [messages, setMessages] = useState<CommMessageDTO[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [typingUsers, setTypingUsers] = useState<
    Record<string, { name: string; expiresAt: number }>
  >({});

  // Header three-dot menu, in-thread search, shared media drawer
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const headerMenuRef = useRef<HTMLDivElement | null>(null);

  const [threadSearchOpen, setThreadSearchOpen] = useState(false);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const [threadSearchResults, setThreadSearchResults] = useState<CommMessageDTO[]>([]);
  const [threadSearching, setThreadSearching] = useState(false);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);

  const [mediaDrawerOpen, setMediaDrawerOpen] = useState(false);
  const [mediaDrawerTab, setMediaDrawerTab] = useState<"photos" | "voice" | "files">("photos");
  const [mediaDrawerMessages, setMediaDrawerMessages] = useState<CommMessageDTO[]>([]);
  const [loadingMediaDrawer, setLoadingMediaDrawer] = useState(false);

  // Pinned messages state
  const [pinnedMessages, setPinnedMessages] = useState<CommMessageDTO[]>([]);
  const [pinnedDrawerOpen, setPinnedDrawerOpen] = useState(false);
  const [pinnedActiveIdx, setPinnedActiveIdx] = useState(0);

  // Composer state
  const [draft, setDraft] = useState("");
  const [composerToolsExpanded, setComposerToolsExpanded] = useState(false);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [viewOnceDraft, setViewOnceDraft] = useState(false);
  const [pastingImage, setPastingImage] = useState(false);
  const [showAttachmentBox, setShowAttachmentBox] = useState(false);

  const [replyTarget, setReplyTarget] = useState<CommMessageDTO | null>(null);
  const [editingMessage, setEditingMessage] = useState<CommMessageDTO | null>(null);

  // Auto-grow composer textarea smoothly up to 132px, collapsing back to 1 line on clear
  useEffect(() => {
    const el = composerTextareaRef.current;
    if (!el) return;
    if (!draft) {
      el.style.height = "36px";
      el.style.overflowY = "hidden";
      return;
    }
    el.style.height = "0px";
    const maxHeight = 132;
    const nextHeight = Math.min(el.scrollHeight, maxHeight);
    el.style.height = `${Math.max(nextHeight, 36)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [draft, editingMessage?.id, selectedId, composerToolsExpanded]);
  const [sending, setSending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [archiveNotice, setArchiveNotice] = useState<{
    conv: CommConversationDTO;
    archived: boolean;
  } | null>(null);
  const [openReactionMsgId, setOpenReactionMsgId] = useState<string | null>(null);
  const [activeBubbleMenuId, setActiveBubbleMenuId] = useState<string | null>(null);

  // Voice Note Recorder state
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceRecordingSeconds, setVoiceRecordingSeconds] = useState(0);
  const [uploadingVoiceNote, setUploadingVoiceNote] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceCancelledRef = useRef(false);
  const voiceTimerRef = useRef<number | null>(null);

  // Calls tab state
  const [callHistory, setCallHistory] = useState<CallHistoryDTO[]>([]);
  const [loadingCalls, setLoadingCalls] = useState(false);

  // Preview modal state
  const [previewFile, setPreviewFile] = useState<PreviewableFile | null>(null);
  const [previewGallery, setPreviewGallery] = useState<PreviewableFile[] | undefined>(
    undefined
  );
  const [previewDisableDownload, setPreviewDisableDownload] = useState(false);

  // Native <dialog> refs & states
  const dmDialogRef = useRef<HTMLDialogElement | null>(null);
  const groupDialogRef = useRef<HTMLDialogElement | null>(null);
  const groupInfoDialogRef = useRef<HTMLDialogElement | null>(null);
  const contactInfoDialogRef = useRef<HTMLDialogElement | null>(null);
  const clearChatDialogRef = useRef<HTMLDialogElement | null>(null);
  const deleteDialogRef = useRef<HTMLDialogElement | null>(null);
  const settingsDialogRef = useRef<HTMLDialogElement | null>(null);
  const meetDialogRef = useRef<HTMLDialogElement | null>(null);

  const [dmModalOpen, setDmModalOpen] = useState(false);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);
  const [contactInfoOpen, setContactInfoOpen] = useState(false);
  const [clearChatOpen, setClearChatOpen] = useState(false);
  const [clearingChat, setClearingChat] = useState(false);
  const [deleteDialogMsg, setDeleteDialogMsg] = useState<CommMessageDTO | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [meetModalOpen, setMeetModalOpen] = useState(false);

  // Custom ringtone upload state
  const ringtoneFileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingRingtone, setUploadingRingtone] = useState(false);
  const [removingRingtone, setRemovingRingtone] = useState(false);
  const [ringtoneNotice, setRingtoneNotice] = useState<string | null>(null);

  // Meet launch dialog state
  const [meetCategory, setMeetCategory] = useState<"direct" | "professional">("direct");
  const [meetTitleInput, setMeetTitleInput] = useState("");
  const [meetAgendaInput, setMeetAgendaInput] = useState("");
  const [meetTargetConvId, setMeetTargetConvId] = useState<string | null>(null);
  const [meetLockInput, setMeetLockInput] = useState(false);
  const [generatedMeetUrl, setGeneratedMeetUrl] = useState<string | null>(null);
  const [copiedGeneratedMeet, setCopiedGeneratedMeet] = useState(false);

  // Directory & Requests/Blocks
  const [userDirectory, setUserDirectory] = useState<CommUserSummary[]>([]);
  const [userSearch, setUserSearch] = useState("");
  const [addMemberSearch, setAddMemberSearch] = useState("");
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [blockedUsers, setBlockedUsers] = useState<CommUserSummary[]>([]);
  const [blockedSearchQuery, setBlockedSearchQuery] = useState("");

  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupDesc, setNewGroupDesc] = useState("");
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [creatingChat, setCreatingChat] = useState(false);

  // Group edit state
  const [editGroupName, setEditGroupName] = useState("");
  const [editGroupDesc, setEditGroupDesc] = useState("");
  const [permMemberSearch, setPermMemberSearch] = useState<Record<string, string>>({});
  const [savingGroup, setSavingGroup] = useState(false);
  const [copiedMeetBanner, setCopiedMeetBanner] = useState(false);

  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesContentRef = useRef<HTMLDivElement | null>(null);
  const initialScrollDoneRef = useRef(false);
  const pendingInitialScrollConvRef = useRef<string | null>(null);
  const isNearBottomRef = useRef(true);
  const prevScrollClientHeightRef = useRef<number>(0);
  const keyboardPinUntilRef = useRef<number>(0);
  const keyboardSnapTimersRef = useRef<number[]>([]);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const loadingOlderLockRef = useRef(false);
  const rowLongPressTimerRef = useRef<number | null>(null);
  const rowLongPressResetTimerRef = useRef<number | null>(null);
  const rowLongPressTriggeredRef = useRef(false);
  const rowMenuOpenedAtRef = useRef<number>(0);
  const bubbleSheetOpenedAtRef = useRef<number>(0);
  const rowTouchOriginRef = useRef<{ x: number; y: number } | null>(null);
  const sendingRef = useRef(false);
  const lastTypingSentAtRef = useRef(0);
  const selectedIdRef = useRef<string | null>(selectedId);

  useEffect(() => {
    selectedIdRef.current = selectedId;
    const isDesktop =
      typeof window !== "undefined" ? window.innerWidth >= 1024 : true;
    setActiveConversationId(isDesktop || mobileShowThread ? selectedId : null);
    return () => {
      setActiveConversationId(null);
    };
  }, [mobileShowThread, selectedId, setActiveConversationId]);

  // Publish client-side ECDH P-256 public key for 1:1 E2EE chats
  useEffect(() => {
    if (!currentUser.id) return;
    let cancelled = false;
    void ensureUserE2eeIdentity(currentUser.id).then(async (identity) => {
      if (cancelled || !identity) return;
      e2eeIdentityRef.current = identity;
      try {
        await fetch("/api/comm/e2ee-key", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ publicKey: identity.publicJwk }),
        });
      } catch {
        // Ignore transient publish failure
      }
    });
    return () => {
      cancelled = true;
    };
  }, [currentUser.id]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      if (window.localStorage.getItem("manageo_comm_notif_dismissed") === "1") {
        const timer = window.setTimeout(() => setNotifBannerDismissed(true), 0);
        return () => window.clearTimeout(timer);
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const selectedConversation = useMemo(
    () => conversations.find((c) => c.id === selectedId) || null,
    [conversations, selectedId]
  );

  const clearKeyboardSnapTimers = useCallback(() => {
    for (const tid of keyboardSnapTimersRef.current) {
      window.clearTimeout(tid);
    }
    keyboardSnapTimersRef.current = [];
  }, []);

  const pinScrollToLatestForKeyboard = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const distFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    if (!isNearBottomRef.current && distFromBottom >= 260) return;

    keyboardPinUntilRef.current = Date.now() + 900;
    isNearBottomRef.current = true;
    setShowScrollToBottom(false);
    clearKeyboardSnapTimers();

    const snap = () => {
      const el = scrollContainerRef.current;
      if (!el || Date.now() > keyboardPinUntilRef.current) return;
      el.scrollTop = el.scrollHeight;
      isNearBottomRef.current = true;
    };

    snap();
    window.requestAnimationFrame(snap);
    for (const delay of [80, 200, 380, 600]) {
      const tid = window.setTimeout(snap, delay);
      keyboardSnapTimersRef.current.push(tid);
    }
  }, [clearKeyboardSnapTimers]);

  // Derive shared AES-256-GCM key & decrypt encrypted messages for active direct thread
  const selectedDirectPeerE2eeKey = useMemo(() => {
    if (!selectedConversation || selectedConversation.type !== "direct") return null;
    const peer = selectedConversation.participants.find(
      (p) => p.userId !== currentUser.id
    );
    return peer?.e2eePublicKey || null;
  }, [selectedConversation, currentUser.id]);

  useEffect(() => {
    let cancelled = false;
    const convId = selectedConversation?.id;
    const isDirect = selectedConversation?.type === "direct";
    if (!convId || !isDirect || !selectedDirectPeerE2eeKey) {
      sharedAesKeyRef.current = null;
      const clearTimer = window.setTimeout(() => {
        if (!cancelled) {
          setE2eeFingerprint(null);
          setDecryptedContentMap({});
        }
      }, 0);
      return () => {
        cancelled = true;
        window.clearTimeout(clearTimer);
      };
    }

    void (async () => {
      const identity =
        e2eeIdentityRef.current || (await ensureUserE2eeIdentity(currentUser.id));
      if (cancelled || !identity) return;
      e2eeIdentityRef.current = identity;
      const [aesKey, fingerprint] = await Promise.all([
        deriveSharedAesKey(identity.privateJwk, selectedDirectPeerE2eeKey, convId),
        computeSafetyFingerprint(identity.publicJwk, selectedDirectPeerE2eeKey),
      ]);
      if (cancelled) return;
      sharedAesKeyRef.current = aesKey;
      setE2eeFingerprint(fingerprint);

      if (!aesKey) return;
      const encryptedMsgs = messages.filter(
        (m) =>
          !m.isDeleted &&
          m.isEncrypted &&
          Boolean(m.encryptionIv) &&
          isEncryptedPayload(m.content)
      );
      if (encryptedMsgs.length === 0) return;

      const pairs = await Promise.all(
        encryptedMsgs.map(async (m) => {
          const plain = await decryptE2eeText(aesKey, m.content, m.encryptionIv!);
          return plain !== null ? ([m.id, plain] as const) : null;
        })
      );
      if (cancelled) return;
      setDecryptedContentMap((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const pair of pairs) {
          if (pair && next[pair[0]] !== pair[1]) {
            next[pair[0]] = pair[1];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [
    selectedConversation?.id,
    selectedConversation?.type,
    selectedDirectPeerE2eeKey,
    currentUser.id,
    messages,
  ]);

  // Close Three-Dot menu on outside click or Escape key
  useEffect(() => {
    if (!headerMenuOpen) return;
    const handleMouseDown = (ev: MouseEvent) => {
      if (
        headerMenuRef.current &&
        !headerMenuRef.current.contains(ev.target as Node)
      ) {
        setHeaderMenuOpen(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setHeaderMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [headerMenuOpen]);

  // Keep global unread count aligned with accepted conversation unread totals
  useEffect(() => {
    const total = conversations
      .filter((c) => c.requestStatus !== "declined" && !c.isBlockedByMe)
      .reduce((sum, c) => sum + (c.unreadCount || 0), 0);
    setUnreadMessagesCount(total);
  }, [conversations, setUnreadMessagesCount]);

  // Switch thread if ?chat=<id> query param updates from notification toast navigation
  useEffect(() => {
    const chatId = searchParams?.get("chat");
    if (!chatId) return;
    const timer = window.setTimeout(() => {
      setSelectedId((cur) => (cur === chatId ? cur : chatId));
      setMobileShowThread(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [searchParams]);

  // Handle ?newMeet=1 once from Command Menu
  useEffect(() => {
    if (handledUrlParamsRef.current) return;
    handledUrlParamsRef.current = true;
    if (searchParams?.get("newMeet") === "1") {
      void startInstantMeet({
        title: `${currentUser.name}'s Instant Meet`,
        mode: "video",
        callCategory: "professional",
      });
    }
  }, [searchParams, currentUser.name, startInstantMeet]);

  const reloadConversations = useCallback(async () => {
    try {
      const res = await fetch("/api/comm/conversations", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { conversations?: CommConversationDTO[] };
      if (data.conversations) {
        setConversations(data.conversations);
      }
    } catch {
      // Ignore
    }
  }, []);

  const loadBlockedUsers = useCallback(async () => {
    try {
      const res = await fetch("/api/comm/blocks", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { blockedUsers?: CommUserSummary[] };
      if (data.blockedUsers) setBlockedUsers(data.blockedUsers);
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    if (leftTab !== "calls") return;
    let cancelled = false;
    void fetch("/api/comm/calls", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { history?: CallHistoryDTO[] } | null) => {
        if (!cancelled && data?.history) setCallHistory(data.history);
      })
      .finally(() => {
        if (!cancelled) setLoadingCalls(false);
      });
    return () => {
      cancelled = true;
    };
  }, [leftTab]);

  const markConversationRead = useCallback(async (conversationId: string) => {
    setConversations((prev) =>
      prev.map((c) => (c.id === conversationId ? { ...c, unreadCount: 0 } : c))
    );
    try {
      await fetch(`/api/comm/conversations/${encodeURIComponent(conversationId)}/read`, {
        method: "POST",
      });
    } catch {
      // Ignore
    }
  }, []);

  // Voice cleanup helper
  const stopVoiceStreams = useCallback(() => {
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;
    if (voiceStreamRef.current) {
      voiceStreamRef.current.getTracks().forEach((t) => t.stop());
      voiceStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      voiceCancelledRef.current = true;
      stopVoiceStreams();
    };
  }, [stopVoiceStreams]);

  // Load initial messages when selected conversation changes
  useEffect(() => {
    initialScrollDoneRef.current = false;
    pendingInitialScrollConvRef.current = selectedId || null;
    isNearBottomRef.current = true;
    loadingOlderLockRef.current = false;
    if (!selectedId) {
      const clearTimer = window.setTimeout(() => {
        setMessages([]);
        setPinnedMessages([]);
        setPinnedDrawerOpen(false);
        setPinnedActiveIdx(0);
        setHasMoreMessages(false);
        setNextCursor(null);
        setShowScrollToBottom(false);
      }, 0);
      return () => window.clearTimeout(clearTimer);
    }

    let cancelled = false;
    const loadingTimer = window.setTimeout(() => {
      if (!cancelled) {
        setShowScrollToBottom(false);
        setLoadingMessages(true);
        setTypingUsers({});
        setReplyTarget(null);
        setEditingMessage(null);
        setComposerToolsExpanded(false);
        setOpenReactionMsgId(null);
        setActiveBubbleMenuId(null);
        setHeaderMenuOpen(false);
        setThreadSearchOpen(false);
        setThreadSearchQuery("");
        setThreadSearchResults([]);
        setMediaDrawerOpen(false);
        setPinnedDrawerOpen(false);
        setPinnedActiveIdx(0);
        setPinnedMessages([]);
        setActionError(null);
      }
    }, 0);

    void fetch(`/api/comm/conversations/${encodeURIComponent(selectedId)}/messages?limit=40`, {
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            messages?: CommMessageDTO[];
            hasMore?: boolean;
            nextCursor?: string | null;
          } | null
        ) => {
          if (cancelled) return;
          if (data?.messages) {
            setMessages(data.messages);
            setHasMoreMessages(Boolean(data.hasMore));
            setNextCursor(data.nextCursor || null);
            if (typeof window === "undefined" || window.innerWidth >= 1024) {
              void markConversationRead(selectedId);
            }
          }
        }
      )
      .finally(() => {
        window.clearTimeout(loadingTimer);
        if (!cancelled) setLoadingMessages(false);
      });

    void fetch(
      `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages?pinnedOnly=1&limit=50`,
      { cache: "no-store" }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { messages?: CommMessageDTO[] } | null) => {
        if (!cancelled && data?.messages) {
          setPinnedMessages(data.messages);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      window.clearTimeout(loadingTimer);
    };
  }, [selectedId, markConversationRead]);

  // Reset initial scroll pin when mobile opens thread view from list
  useEffect(() => {
    if (!mobileShowThread || !selectedId) return;
    initialScrollDoneRef.current = false;
    pendingInitialScrollConvRef.current = selectedId;
    isNearBottomRef.current = true;
    const t = window.setTimeout(() => {
      setShowScrollToBottom(false);
      void markConversationRead(selectedId);
    }, 0);
    return () => window.clearTimeout(t);
  }, [markConversationRead, mobileShowThread, selectedId]);

  // Deterministically pin viewport to the latest message whenever a thread opens or finishes laying out
  useEffect(() => {
    if (!selectedId || loadingMessages) return;
    if (pendingInitialScrollConvRef.current !== selectedId) return;
    const threadVisible =
      typeof window === "undefined" || window.innerWidth >= 1024 || mobileShowThread;
    if (!threadVisible) return;

    const container = scrollContainerRef.current;
    if (!container) return;

    let cancelled = false;
    let userScrolledUp = false;
    const snapToBottom = () => {
      if (cancelled || userScrolledUp || !scrollContainerRef.current) return;
      scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
    };

    const onUserInteract = () => {
      userScrolledUp = true;
    };
    container.addEventListener("touchstart", onUserInteract, { passive: true });
    container.addEventListener("wheel", onUserInteract, { passive: true });

    snapToBottom();
    let raf2 = 0;
    let settleTimer = 0;
    const raf1 = window.requestAnimationFrame(() => {
      snapToBottom();
      raf2 = window.requestAnimationFrame(() => {
        snapToBottom();
        settleTimer = window.setTimeout(() => {
          if (!cancelled && pendingInitialScrollConvRef.current === selectedId) {
            initialScrollDoneRef.current = true;
            pendingInitialScrollConvRef.current = null;
          }
        }, 180);
      });
    });

    const contentEl = messagesContentRef.current;
    let ro: ResizeObserver | null = null;
    let roTimer = 0;
    if (contentEl && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        snapToBottom();
      });
      ro.observe(contentEl);
      roTimer = window.setTimeout(() => {
        ro?.disconnect();
        ro = null;
      }, 450);
    }

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (settleTimer) window.clearTimeout(settleTimer);
      if (roTimer) window.clearTimeout(roTimer);
      ro?.disconnect();
      container.removeEventListener("touchstart", onUserInteract);
      container.removeEventListener("wheel", onUserInteract);
    };
  }, [selectedId, loadingMessages, messages.length, mobileShowThread]);

  // Keep viewport pinned to latest messages when mobile virtual keyboard opens & resizes viewport
  useEffect(() => {
    if (!selectedId || loadingMessages) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    prevScrollClientHeightRef.current = container.clientHeight;

    const keepBottomIfNeeded = () => {
      const el = scrollContainerRef.current;
      if (!el) return;
      const nextHeight = el.clientHeight;
      const prevHeight = prevScrollClientHeightRef.current;
      const prevDistFromBottom =
        prevHeight > 0
          ? el.scrollHeight - el.scrollTop - prevHeight
          : el.scrollHeight - el.scrollTop - nextHeight;
      const withinPinWindow = Date.now() <= keyboardPinUntilRef.current;
      const shrankNearBottom =
        prevHeight > 0 && nextHeight < prevHeight && prevDistFromBottom < 180;

      if (withinPinWindow || shrankNearBottom) {
        el.scrollTop = el.scrollHeight;
        isNearBottomRef.current = true;
        setShowScrollToBottom(false);
      }
      prevScrollClientHeightRef.current = nextHeight;
    };

    const cancelKeyboardPinOnManualScroll = () => {
      keyboardPinUntilRef.current = 0;
      clearKeyboardSnapTimers();
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        keepBottomIfNeeded();
      });
      ro.observe(container);
    }

    const vv = window.visualViewport;
    vv?.addEventListener("resize", keepBottomIfNeeded);
    vv?.addEventListener("scroll", keepBottomIfNeeded);
    window.addEventListener("resize", keepBottomIfNeeded);
    container.addEventListener("touchstart", cancelKeyboardPinOnManualScroll, {
      passive: true,
    });
    container.addEventListener("wheel", cancelKeyboardPinOnManualScroll, {
      passive: true,
    });

    return () => {
      ro?.disconnect();
      vv?.removeEventListener("resize", keepBottomIfNeeded);
      vv?.removeEventListener("scroll", keepBottomIfNeeded);
      window.removeEventListener("resize", keepBottomIfNeeded);
      container.removeEventListener("touchstart", cancelKeyboardPinOnManualScroll);
      container.removeEventListener("wheel", cancelKeyboardPinOnManualScroll);
      clearKeyboardSnapTimers();
    };
  }, [clearKeyboardSnapTimers, loadingMessages, mobileShowThread, selectedId]);

  useEffect(() => {
    if (!archiveNotice) return;
    const t = window.setTimeout(() => setArchiveNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [archiveNotice]);

  useEffect(() => {
    return () => {
      if (rowLongPressTimerRef.current !== null) {
        window.clearTimeout(rowLongPressTimerRef.current);
      }
      if (rowLongPressResetTimerRef.current !== null) {
        window.clearTimeout(rowLongPressResetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Element | null;
      if (
        target?.closest(
          '[data-row-menu-popover="true"], [data-row-menu-sheet="true"], [data-row-menu-trigger="true"]'
        )
      ) {
        return;
      }
      setRowMenuConvId(null);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setActiveBubbleMenuId(null);
        setOpenReactionMsgId(null);
        setRowMenuConvId(null);
        setHeaderMenuOpen(false);
      }
    };
    const onHardwareBack = (ev: Event) => {
      if (activeBubbleMenuId) {
        ev.preventDefault();
        setActiveBubbleMenuId(null);
      } else if (openReactionMsgId) {
        ev.preventDefault();
        setOpenReactionMsgId(null);
      } else if (rowMenuConvId) {
        ev.preventDefault();
        setRowMenuConvId(null);
      } else if (mediaDrawerOpen) {
        ev.preventDefault();
        setMediaDrawerOpen(false);
      } else if (pinnedDrawerOpen) {
        ev.preventDefault();
        setPinnedDrawerOpen(false);
      } else if (threadSearchOpen) {
        ev.preventDefault();
        setThreadSearchOpen(false);
      } else if (headerMenuOpen) {
        ev.preventDefault();
        setHeaderMenuOpen(false);
      } else if (mobileShowThread) {
        ev.preventDefault();
        setMobileShowThread(false);
        router.replace("/dashboard/messages", { scroll: false });
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("manageo-hardware-back", onHardwareBack);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("manageo-hardware-back", onHardwareBack);
    };
  }, [
    activeBubbleMenuId,
    headerMenuOpen,
    mediaDrawerOpen,
    mobileShowThread,
    openReactionMsgId,
    pinnedDrawerOpen,
    router,
    rowMenuConvId,
    threadSearchOpen,
  ]);

  // In-thread message search query
  useEffect(() => {
    if (!threadSearchOpen || !selectedId) return;
    const q = threadSearchQuery.trim();
    if (!q) {
      const t = window.setTimeout(() => {
        setThreadSearchResults([]);
        setThreadSearching(false);
      }, 0);
      return () => window.clearTimeout(t);
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      setThreadSearching(true);
      void fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages?q=${encodeURIComponent(q)}&limit=50`,
        { cache: "no-store" }
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { messages?: CommMessageDTO[] } | null) => {
          if (!cancelled && data?.messages) {
            setThreadSearchResults(data.messages);
          }
        })
        .finally(() => {
          if (!cancelled) setThreadSearching(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [selectedId, threadSearchOpen, threadSearchQuery]);

  // Shared media slide-over drawer fetch
  useEffect(() => {
    if (!mediaDrawerOpen || !selectedId) return;
    let cancelled = false;
    const initTimer = window.setTimeout(() => {
      if (!cancelled) setLoadingMediaDrawer(true);
    }, 0);
    void fetch(
      `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages?mediaOnly=1&limit=80`,
      { cache: "no-store" }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { messages?: CommMessageDTO[] } | null) => {
        if (!cancelled && data?.messages) {
          setMediaDrawerMessages(data.messages);
        }
      })
      .finally(() => {
        window.clearTimeout(initTimer);
        if (!cancelled) setLoadingMediaDrawer(false);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(initTimer);
    };
  }, [mediaDrawerOpen, selectedId]);

  // Prune stale typing indicators
  useEffect(() => {
    if (Object.keys(typingUsers).length === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setTypingUsers((prev) => {
        let changed = false;
        const next: typeof prev = {};
        for (const [uid, info] of Object.entries(prev)) {
          if (info.expiresAt > now) {
            next[uid] = info;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [typingUsers]);

  // Real-time SSE subscription
  useEffect(() => {
    const unsub = subscribeToCommEvents((ev: CommRealtimeEvent) => {
      switch (ev.type) {
        case "chat:message": {
          const isCurrent = selectedIdRef.current === ev.conversationId;
          setConversations((prev) => {
            const exists = prev.some((c) => c.id === ev.conversationId);
            if (!exists) {
              void reloadConversations();
              return prev;
            }
            const updated = prev.map((c) => {
              if (c.id !== ev.conversationId) return c;
              return {
                ...c,
                lastMessageAt: ev.message.createdAt,
                lastMessage: {
                  messageId: ev.message.id,
                  senderId: ev.message.senderId,
                  senderName: ev.message.senderName,
                  text:
                    ev.message.content ||
                    (ev.message.attachments.some((a) => isAudioAsset(a))
                      ? "🎤 Voice note"
                      : ev.message.attachments.length > 0
                        ? "📷 Photo / Attachment"
                        : ""),
                  type: ev.message.type,
                  createdAt: ev.message.createdAt,
                },
                unreadCount:
                  isCurrent || ev.message.senderId === currentUser.id
                    ? 0
                    : (c.unreadCount || 0) + 1,
              };
            });
            return [...updated].sort((a, b) => {
              const aPinned = Boolean(
                a.participants.find((p) => p.userId === currentUser.id)?.pinned
              );
              const bPinned = Boolean(
                b.participants.find((p) => p.userId === currentUser.id)?.pinned
              );
              if (aPinned !== bPinned) return aPinned ? -1 : 1;
              return new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime();
            });
          });

          if (isCurrent) {
            setMessages((prev) =>
              prev.some((m) => m.id === ev.message.id) ? prev : [...prev, ev.message]
            );
            setTypingUsers((prev) => {
              if (!(ev.message.senderId in prev)) return prev;
              const copy = { ...prev };
              delete copy[ev.message.senderId];
              return copy;
            });
            if (ev.message.senderId !== currentUser.id) {
              void markConversationRead(ev.conversationId);
            }
            const scroller = scrollContainerRef.current;
            const nearBottom =
              !scroller ||
              scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 180;
            if (ev.message.senderId === currentUser.id || nearBottom) {
              window.requestAnimationFrame(() => {
                threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
              });
            }
          }
          break;
        }
        case "chat:message_updated": {
          if (selectedIdRef.current === ev.conversationId) {
            setMessages((prev) =>
              prev.map((m) => (m.id === ev.message.id ? ev.message : m))
            );
            setPinnedMessages((prev) => {
              const without = prev.filter((m) => m.id !== ev.message.id);
              if (ev.message.pinnedAt && !ev.message.isDeleted) {
                return [ev.message, ...without];
              }
              return without;
            });
          }
          break;
        }
        case "chat:message_deleted": {
          if (selectedIdRef.current === ev.conversationId) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === ev.messageId
                  ? { ...m, isDeleted: true, content: "", attachments: [], reactions: [] }
                  : m
              )
            );
            setPinnedMessages((prev) => prev.filter((m) => m.id !== ev.messageId));
          }
          break;
        }
        case "chat:cleared": {
          if (selectedIdRef.current === ev.conversationId) {
            setMessages([]);
            setPinnedMessages([]);
            setPinnedDrawerOpen(false);
            setPinnedActiveIdx(0);
            setHasMoreMessages(false);
            setNextCursor(null);
            setMediaDrawerMessages([]);
            setThreadSearchResults([]);
          }
          void reloadConversations();
          break;
        }
        case "chat:reaction": {
          if (selectedIdRef.current === ev.conversationId) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === ev.messageId ? { ...m, reactions: ev.reactions } : m
              )
            );
          }
          break;
        }
        case "chat:read": {
          if (selectedIdRef.current === ev.conversationId) {
            setMessages((prev) =>
              prev.map((m) => {
                if (m.readBy.some((r) => r.userId === ev.userId)) return m;
                return {
                  ...m,
                  readBy: [...m.readBy, { userId: ev.userId, readAt: ev.readAt }],
                };
              })
            );
          }
          break;
        }
        case "chat:typing": {
          if (
            selectedIdRef.current === ev.conversationId &&
            ev.userId !== currentUser.id
          ) {
            setTypingUsers((prev) => {
              const copy = { ...prev };
              if (ev.isTyping) {
                copy[ev.userId] = {
                  name: ev.userName,
                  expiresAt: Date.now() + 4500,
                };
              } else {
                delete copy[ev.userId];
              }
              return copy;
            });
          }
          break;
        }
        case "chat:request_updated": {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === ev.conversationId
                ? { ...c, requestStatus: ev.requestStatus }
                : c
            )
          );
          break;
        }
        case "comm:block_updated": {
          void reloadConversations();
          void loadBlockedUsers();
          break;
        }
        case "chat:conversation_updated": {
          if (ev.removedUserId === currentUser.id || ev.deleted) {
            setConversations((prev) => prev.filter((c) => c.id !== ev.conversationId));
            if (selectedIdRef.current === ev.conversationId) {
              setSelectedId(null);
              setMobileShowThread(false);
            }
          } else {
            void reloadConversations();
          }
          break;
        }
        case "call:incoming":
        case "call:participant_joined":
        case "call:participant_left":
        case "call:accepted": {
          if (ev.call.conversationId) {
            setConversations((prev) =>
              prev.map((c) =>
                c.id === ev.call.conversationId ? { ...c, activeCall: ev.call } : c
              )
            );
          }
          break;
        }
        case "call:ended": {
          if (ev.conversationId) {
            setConversations((prev) =>
              prev.map((c) =>
                c.id === ev.conversationId ? { ...c, activeCall: null } : c
              )
            );
          }
          break;
        }
      }
    });

    return () => unsub();
  }, [currentUser.id, loadBlockedUsers, markConversationRead, reloadConversations]);

  // Native <dialog> open/close lifecycles
  useEffect(() => {
    const d = dmDialogRef.current;
    if (!d) return;
    if (dmModalOpen && !d.open) d.showModal();
    else if (!dmModalOpen && d.open) d.close();
  }, [dmModalOpen]);

  useEffect(() => {
    const d = groupDialogRef.current;
    if (!d) return;
    if (groupModalOpen && !d.open) d.showModal();
    else if (!groupModalOpen && d.open) d.close();
  }, [groupModalOpen]);

  useEffect(() => {
    const d = groupInfoDialogRef.current;
    if (!d) return;
    if (groupInfoOpen && !d.open) d.showModal();
    else if (!groupInfoOpen && d.open) d.close();
  }, [groupInfoOpen]);

  useEffect(() => {
    const d = contactInfoDialogRef.current;
    if (!d) return;
    if (contactInfoOpen && !d.open) d.showModal();
    else if (!contactInfoOpen && d.open) d.close();
  }, [contactInfoOpen]);

  useEffect(() => {
    const d = clearChatDialogRef.current;
    if (!d) return;
    if (clearChatOpen && !d.open) d.showModal();
    else if (!clearChatOpen && d.open) d.close();
  }, [clearChatOpen]);

  useEffect(() => {
    const d = deleteDialogRef.current;
    if (!d) return;
    if (deleteDialogMsg && !d.open) d.showModal();
    else if (!deleteDialogMsg && d.open) d.close();
  }, [deleteDialogMsg]);

  useEffect(() => {
    const d = settingsDialogRef.current;
    if (!d) return;
    if (settingsModalOpen && !d.open) d.showModal();
    else if (!settingsModalOpen && d.open) d.close();
  }, [settingsModalOpen]);

  useEffect(() => {
    const d = meetDialogRef.current;
    if (!d) return;
    if (meetModalOpen && !d.open) d.showModal();
    else if (!meetModalOpen && d.open) d.close();
  }, [meetModalOpen]);

  useEffect(() => {
    const d = themeDialogRef.current;
    if (!d) return;
    if (themeModalOpen && !d.open) d.showModal();
    else if (!themeModalOpen && d.open) d.close();
  }, [themeModalOpen]);

  // Fetch user directory after 1+ search character using smart/fuzzy ranking
  useEffect(() => {
    if (!dmModalOpen && !groupModalOpen && !groupInfoOpen) return;
    let cancelled = false;
    const q = (groupInfoOpen ? addMemberSearch : userSearch).trim();
    if (q.length < 1) {
      const clearTimer = window.setTimeout(() => {
        if (!cancelled) {
          setUserDirectory([]);
          setLoadingUsers(false);
        }
      }, 0);
      return () => {
        cancelled = true;
        window.clearTimeout(clearTimer);
      };
    }

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      setLoadingUsers(true);
      void fetch(`/api/comm/users?q=${encodeURIComponent(q)}`, {
        cache: "no-store",
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { users?: CommUserSummary[] } | null) => {
          if (!cancelled && data?.users) {
            setUserDirectory(
              data.users.filter((u) => u.connectionStatus !== "blocked")
            );
          }
        })
        .finally(() => {
          if (!cancelled) setLoadingUsers(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [dmModalOpen, groupModalOpen, groupInfoOpen, userSearch, addMemberSearch]);

  const handleLoadOlderMessages = async () => {
    if (!selectedId || !nextCursor || loadingOlder || loadingOlderLockRef.current) return;
    loadingOlderLockRef.current = true;
    const container = scrollContainerRef.current;
    const prevScrollHeight = container?.scrollHeight || 0;
    const prevScrollTop = container?.scrollTop || 0;
    setLoadingOlder(true);
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages?limit=40&cursor=${encodeURIComponent(nextCursor)}`,
        { cache: "no-store" }
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        messages?: CommMessageDTO[];
        hasMore?: boolean;
        nextCursor?: string | null;
      };
      if (data.messages && data.messages.length > 0) {
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const uniqueOlder = data.messages!.filter((m) => !existingIds.has(m.id));
          return [...uniqueOlder, ...prev];
        });
        setHasMoreMessages(Boolean(data.hasMore));
        setNextCursor(data.nextCursor || null);
        window.requestAnimationFrame(() => {
          if (container) {
            const delta = container.scrollHeight - prevScrollHeight;
            container.scrollTop = prevScrollTop + delta;
          }
          window.setTimeout(() => {
            loadingOlderLockRef.current = false;
          }, 80);
        });
      } else {
        setHasMoreMessages(false);
        loadingOlderLockRef.current = false;
      }
    } catch {
      loadingOlderLockRef.current = false;
    } finally {
      setLoadingOlder(false);
    }
  };

  const emitTypingStatus = useCallback((isTyping: boolean) => {
    const convId = selectedIdRef.current;
    if (!convId) return;
    const now = Date.now();
    if (isTyping && now - lastTypingSentAtRef.current < 1800) return;
    lastTypingSentAtRef.current = now;
    void fetch(`/api/comm/conversations/${encodeURIComponent(convId)}/typing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isTyping }),
    }).catch(() => {});
  }, []);

  // Voice Note Recording Handlers
  const handleStartVoiceRecording = async () => {
    if (!selectedId || isRecordingVoice || uploadingVoiceNote) return;
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setActionError("Voice recording is not supported in this browser.");
      return;
    }

    setActionError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceStreamRef.current = stream;
      voiceChunksRef.current = [];
      voiceCancelledRef.current = false;

      const preferredMime =
        ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find(
          (m) => typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(m)
        ) || "";
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      const targetConvId = selectedId;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          voiceChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        if (voiceTimerRef.current !== null) {
          window.clearInterval(voiceTimerRef.current);
          voiceTimerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        if (voiceStreamRef.current === stream) {
          voiceStreamRef.current = null;
        }

        const wasCancelled = voiceCancelledRef.current;
        const chunks = voiceChunksRef.current;
        voiceChunksRef.current = [];
        setIsRecordingVoice(false);
        setVoiceRecordingSeconds(0);

        if (wasCancelled || chunks.length === 0) return;

        const mimeType = recorder.mimeType || "audio/webm";
        const blob = new Blob(chunks, { type: mimeType });
        if (blob.size <= 0) return;

        setUploadingVoiceNote(true);
        try {
          const ext = mimeType.includes("ogg")
            ? "ogg"
            : mimeType.includes("mp4") || mimeType.includes("m4a")
              ? "m4a"
              : "webm";
          const filename = `voice-note-${Date.now()}.${ext}`;
          const fd = new FormData();
          fd.append("file", blob, filename);
          fd.append("filename", filename);

          const uploadRes = await fetch("/api/comm/upload", {
            method: "POST",
            body: fd,
          });
          const uploadData = (await uploadRes.json().catch(() => ({}))) as {
            url?: string;
            publicId?: string;
            resourceType?: string;
            originalFilename?: string;
            error?: string;
          };
          if (!uploadRes.ok || !uploadData.url || !uploadData.publicId) {
            setActionError(uploadData.error || "Failed to upload voice note.");
            return;
          }

          const msgRes = await fetch(
            `/api/comm/conversations/${encodeURIComponent(targetConvId)}/messages`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                content: "",
                attachments: [
                  {
                    url: uploadData.url,
                    publicId: uploadData.publicId,
                    resourceType: uploadData.resourceType || "video",
                    originalFilename: uploadData.originalFilename || filename,
                  },
                ],
                ...(replyTarget ? { replyToMessageId: replyTarget.id } : {}),
              }),
            }
          );

          if (msgRes.ok) {
            const msgData = (await msgRes.json()) as { message?: CommMessageDTO };
            setReplyTarget(null);
            if (msgData.message && selectedIdRef.current === targetConvId) {
              setMessages((prev) =>
                prev.some((m) => m.id === msgData.message!.id)
                  ? prev
                  : [...prev, msgData.message!]
              );
              window.requestAnimationFrame(() => {
                threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
              });
            }
            await reloadConversations();
          } else {
            const err = (await msgRes.json().catch(() => ({}))) as { error?: string };
            setActionError(err.error || "Failed to send voice note.");
          }
        } catch {
          setActionError("Network error while sending voice note.");
        } finally {
          setUploadingVoiceNote(false);
        }
      };

      recorder.start(250);
      setVoiceRecordingSeconds(0);
      setIsRecordingVoice(true);
      voiceTimerRef.current = window.setInterval(() => {
        setVoiceRecordingSeconds((s) => s + 1);
      }, 1000);
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (window as any).ReactNativeWebView?.postMessage(
            JSON.stringify({ type: "manageo_request_media_permissions" })
          );
        } catch {
          // ignore
        }
      }
      setActionError("Microphone permission was denied or no microphone is available.");
      stopVoiceStreams();
      setIsRecordingVoice(false);
    }
  };

  const handleCancelVoiceRecording = () => {
    voiceCancelledRef.current = true;
    stopVoiceStreams();
    setIsRecordingVoice(false);
    setVoiceRecordingSeconds(0);
  };

  const handleSendVoiceRecording = () => {
    voiceCancelledRef.current = false;
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
  };

  // Clipboard image paste support directly in chat composer
  const handleComposerPaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imageItem = items.find((item) => item.type.startsWith("image/"));
    if (!imageItem) return;
    const file = imageItem.getAsFile();
    if (!file) return;
    e.preventDefault();
    setPastingImage(true);
    setActionError(null);
    try {
      const fd = new FormData();
      fd.append("file", file, file.name || `screenshot-${Date.now()}.png`);
      const uploaded = await uploadFile(fd, "manageo/chat");
      if (uploaded.success && uploaded.url && uploaded.publicId) {
        setAttachments((prev) => [
          ...prev,
          {
            url: uploaded.url!,
            publicId: uploaded.publicId!,
            resourceType: uploaded.resourceType || "image",
            originalFilename: uploaded.originalFilename || file.name || "Pasted image.png",
          },
        ]);
      } else {
        setActionError(uploaded.error || "Failed to upload pasted image.");
      }
    } catch {
      setActionError("Failed to upload pasted image.");
    } finally {
      setPastingImage(false);
    }
  };

  const handleSubmitComposer = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedId || sendingRef.current) return;
    setActionError(null);

    const trimmed = draft.trim();
    const shouldKeepKeyboardOpen =
      Boolean(trimmed) || document.activeElement === composerTextareaRef.current;
    const keepComposerFocused = () => {
      if (!shouldKeepKeyboardOpen) return;
      composerTextareaRef.current?.focus({ preventScroll: true });
    };

    if (editingMessage) {
      if (!trimmed) return;
      const targetEditMsg = editingMessage;
      sendingRef.current = true;
      setEditingMessage(null);
      setDraft("");
      keepComposerFocused();
      setSending(true);
      try {
        const res = await fetch(
          `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages/${encodeURIComponent(targetEditMsg.id)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: trimmed }),
          }
        );
        if (res.ok) {
          const data = (await res.json()) as { message?: CommMessageDTO };
          if (data.message) {
            setMessages((prev) =>
              prev.map((m) => (m.id === data.message!.id ? data.message! : m))
            );
          }
        } else {
          setEditingMessage(targetEditMsg);
          setDraft(trimmed);
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          setActionError(errData.error || "Failed to edit message.");
        }
      } finally {
        sendingRef.current = false;
        setSending(false);
        if (shouldKeepKeyboardOpen) {
          window.requestAnimationFrame(() => {
            composerTextareaRef.current?.focus({ preventScroll: true });
          });
        }
      }
      return;
    }

    if (!trimmed && attachments.length === 0) return;

    const currentAttachments = attachments;
    const currentReply = replyTarget;
    const currentViewOnce = viewOnceDraft;
    const hasVisualMedia = currentAttachments.some(
      (a) => isImageAsset(a) || isVideoAsset(a)
    );

    // Clear draft & restore focus synchronously inside the user gesture so mobile IME never closes
    sendingRef.current = true;
    setDraft("");
    setComposerToolsExpanded(false);
    setAttachments([]);
    setViewOnceDraft(false);
    setShowAttachmentBox(false);
    setReplyTarget(null);
    keepComposerFocused();
    setSending(true);
    emitTypingStatus(false);
    try {
      let outboundContent = trimmed;
      let encryptionFields: { isEncrypted?: boolean; encryptionIv?: string } = {};
      if (
        selectedConversation?.isEncrypted &&
        selectedConversation.type === "direct" &&
        trimmed &&
        sharedAesKeyRef.current
      ) {
        const encrypted = await encryptE2eeText(sharedAesKeyRef.current, trimmed);
        outboundContent = encrypted.ciphertext;
        encryptionFields = { isEncrypted: true, encryptionIv: encrypted.iv };
      }

      const payload: {
        content: string;
        attachments: CommAttachment[];
        replyToMessageId?: string;
        viewOnce?: boolean;
        isEncrypted?: boolean;
        encryptionIv?: string;
      } = {
        content: outboundContent,
        attachments: currentAttachments.map((a) => ({
          url: a.url,
          publicId: a.publicId,
          resourceType: a.resourceType,
          originalFilename: a.originalFilename,
        })),
        ...(currentReply ? { replyToMessageId: currentReply.id } : {}),
        ...(currentViewOnce && hasVisualMedia ? { viewOnce: true } : {}),
        ...encryptionFields,
      };

      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );

      if (res.ok) {
        const data = (await res.json()) as { message?: CommMessageDTO };
        if (data.message) {
          if (encryptionFields.isEncrypted && trimmed) {
            setDecryptedContentMap((prev) => ({
              ...prev,
              [data.message!.id]: trimmed,
            }));
          }
          setMessages((prev) =>
            prev.some((m) => m.id === data.message!.id) ? prev : [...prev, data.message!]
          );
          window.requestAnimationFrame(() => {
            const container = scrollContainerRef.current;
            if (container) {
              container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
            }
          });
        }
        await reloadConversations();
      } else {
        setDraft(trimmed);
        setAttachments(currentAttachments);
        setViewOnceDraft(currentViewOnce);
        if (currentReply) setReplyTarget(currentReply);
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(errData.error || "Unable to send message.");
      }
    } catch {
      setDraft(trimmed);
      setAttachments(currentAttachments);
      setViewOnceDraft(currentViewOnce);
      if (currentReply) setReplyTarget(currentReply);
      setActionError("Network error while sending message.");
    } finally {
      sendingRef.current = false;
      setSending(false);
      if (shouldKeepKeyboardOpen) {
        window.requestAnimationFrame(() => {
          composerTextareaRef.current?.focus({ preventScroll: true });
        });
      }
    }
  };

  const handleInsertEmojiIntoComposer = useCallback(
    (emoji: string) => {
      const textarea = composerTextareaRef.current;
      if (!textarea) {
        setDraft((prev) => prev + emoji);
        return;
      }
      const start = textarea.selectionStart ?? draft.length;
      const end = textarea.selectionEnd ?? draft.length;
      setDraft((prev) => prev.slice(0, start) + emoji + prev.slice(end));
      emitTypingStatus(true);
      window.requestAnimationFrame(() => {
        const el = composerTextareaRef.current;
        if (!el) return;
        const nextPos = start + emoji.length;
        el.focus();
        el.setSelectionRange(nextPos, nextPos);
      });
    },
    [draft.length, emitTypingStatus]
  );

  const handleSendQuickEmoji = async (emoji: string) => {
    if (!selectedId || sending || editingMessage) return;
    setActionError(null);
    setSending(true);
    emitTypingStatus(false);
    try {
      let outboundContent = emoji;
      let encryptionFields: { isEncrypted?: boolean; encryptionIv?: string } = {};
      if (
        selectedConversation?.isEncrypted &&
        selectedConversation.type === "direct" &&
        sharedAesKeyRef.current
      ) {
        const encrypted = await encryptE2eeText(sharedAesKeyRef.current, emoji);
        outboundContent = encrypted.ciphertext;
        encryptionFields = { isEncrypted: true, encryptionIv: encrypted.iv };
      }

      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content: outboundContent,
            attachments: [],
            ...(replyTarget ? { replyToMessageId: replyTarget.id } : {}),
            ...encryptionFields,
          }),
        }
      );

      if (res.ok) {
        const data = (await res.json()) as { message?: CommMessageDTO };
        setReplyTarget(null);
        setComposerEmojiOpen(false);
        if (data.message) {
          if (encryptionFields.isEncrypted) {
            setDecryptedContentMap((prev) => ({
              ...prev,
              [data.message!.id]: emoji,
            }));
          }
          setMessages((prev) =>
            prev.some((m) => m.id === data.message!.id) ? prev : [...prev, data.message!]
          );
          window.requestAnimationFrame(() => {
            threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
          });
        }
        await reloadConversations();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(errData.error || "Unable to send emoji.");
      }
    } finally {
      setSending(false);
    }
  };

  const discardUploadFromCloudinary = useCallback((att: Attachment) => {
    if (!att.publicId) return;
    void fetch(
      `/api/comm/upload?publicId=${encodeURIComponent(att.publicId)}&resourceType=${encodeURIComponent(att.resourceType || "")}`,
      { method: "DELETE" }
    );
  }, []);

  const handleRemoveStagedAttachment = useCallback(
    (idx: number) => {
      setAttachments((prev) => {
        const target = prev[idx];
        if (target) discardUploadFromCloudinary(target);
        const next = prev.filter((_, i) => i !== idx);
        if (next.length === 0) setViewOnceDraft(false);
        return next;
      });
    },
    [discardUploadFromCloudinary]
  );

  // Stable callbacks for MemoMessageBubble
  const handleToggleBubbleMenu = useCallback((msgId: string) => {
    bubbleSheetOpenedAtRef.current = Date.now();
    setActiveBubbleMenuId(msgId);
  }, []);

  const handleOpenPreview = useCallback(
    (file: PreviewableFile, gallery?: PreviewableFile[]) => {
      setPreviewDisableDownload(false);
      setPreviewGallery(gallery);
      setPreviewFile(file);
    },
    []
  );

  const handleOpenViewOnce = useCallback(async (msg: CommMessageDTO) => {
    const convId = selectedIdRef.current;
    if (!convId) return;
    setActionError(null);
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(msg.id)}/view-once`,
        { method: "POST" }
      );
      const data = (await res.json().catch(() => ({}))) as {
        attachments?: CommAttachment[];
        message?: CommMessageDTO;
        error?: string;
      };
      if (!res.ok) {
        if (res.status === 410) {
          setMessages((prev) =>
            prev.map((m) => (m.id === msg.id ? { ...m, viewOnceOpened: true } : m))
          );
        }
        setActionError(data.error || "Unable to open view-once media.");
        return;
      }

      if (data.message) {
        setMessages((prev) =>
          prev.map((m) => (m.id === data.message!.id ? data.message! : m))
        );
      } else {
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, viewOnceOpened: true } : m))
        );
      }

      const items: PreviewableFile[] = (data.attachments || []).map((att) => ({
        title: att.originalFilename || (att.resourceType === "video" ? "View-once Video" : "View-once Photo"),
        url: buildAssetProxyUrl(att.publicId, att.url, {
          resourceType: att.resourceType,
          filename: att.originalFilename || att.url,
        }),
        fallbackUrl: att.url,
        originalFilename: att.originalFilename,
        resourceType: att.resourceType,
      }));
      if (items.length > 0) {
        setPreviewDisableDownload(true);
        setPreviewGallery(items.length > 1 ? items : undefined);
        setPreviewFile(items[0]);
      }
    } catch {
      setActionError("Network error while opening view-once media.");
    }
  }, []);

  const handleReplyMsg = useCallback((msg: CommMessageDTO) => {
    const plain = decryptedContentMap[msg.id];
    setEditingMessage(null);
    setOpenReactionMsgId(null);
    setReplyTarget(plain ? { ...msg, content: plain } : msg);
    setActiveBubbleMenuId(null);
    composerTextareaRef.current?.focus({ preventScroll: true });
    window.requestAnimationFrame(() => {
      composerTextareaRef.current?.focus({ preventScroll: true });
    });
  }, [decryptedContentMap]);

  const handleToggleReactionPicker = useCallback((msgId: string) => {
    setOpenReactionMsgId((cur) => (cur === msgId ? null : msgId));
  }, []);

  const handleToggleReaction = useCallback(async (messageId: string, emoji: string) => {
    const convId = selectedIdRef.current;
    if (!convId) return;
    setOpenReactionMsgId(null);
    setActiveBubbleMenuId(null);
    const res = await fetch(
      `/api/comm/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emoji }),
      }
    );
    if (res.ok) {
      const data = (await res.json()) as {
        message?: CommMessageDTO;
        reactions?: CommMessageDTO["reactions"];
      };
      const nextReactions = data.message?.reactions || data.reactions;
      if (nextReactions) {
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, reactions: nextReactions } : m))
        );
      }
    }
  }, []);

  const handleEditMsg = useCallback((msg: CommMessageDTO) => {
    setEditingMessage(msg);
    setDraft(decryptedContentMap[msg.id] ?? msg.content);
    setReplyTarget(null);
    setActiveBubbleMenuId(null);
    window.requestAnimationFrame(() => {
      composerTextareaRef.current?.focus();
    });
  }, [decryptedContentMap]);

  const handleDeleteMsg = useCallback((msg: CommMessageDTO) => {
    setDeleteDialogMsg(msg);
    setActiveBubbleMenuId(null);
  }, []);

  const handleJoinCallMemo = useCallback(
    (callIdOrCode: string) => {
      void joinCallRoomById(callIdOrCode);
    },
    [joinCallRoomById]
  );

  const handleTogglePinMessage = useCallback(async (msg: CommMessageDTO) => {
    const convId = selectedIdRef.current;
    if (!convId) return;
    setActiveBubbleMenuId(null);
    const nextPinned = !msg.pinnedAt;
    const res = await fetch(
      `/api/comm/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(msg.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: nextPinned }),
      }
    );
    if (res.ok) {
      const data = (await res.json()) as { message?: CommMessageDTO };
      const updatedMsg = data.message;
      if (updatedMsg) {
        setMessages((prev) =>
          prev.map((m) => (m.id === updatedMsg.id ? updatedMsg : m))
        );
        setPinnedMessages((prev) => {
          const without = prev.filter((m) => m.id !== updatedMsg.id);
          if (updatedMsg.pinnedAt && !updatedMsg.isDeleted) {
            return [updatedMsg, ...without];
          }
          return without;
        });
      }
    } else {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setActionError(err.error || "Failed to update pin state.");
    }
  }, []);

  const handleConfirmDeleteMessage = async (scope: "me" | "everyone") => {
    if (!selectedId || !deleteDialogMsg) return;
    const messageId = deleteDialogMsg.id;
    setDeleteDialogMsg(null);
    const res = await fetch(
      `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages/${encodeURIComponent(messageId)}?scope=${scope}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      if (scope === "me") {
        setMessages((prev) => prev.filter((m) => m.id !== messageId));
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? { ...m, isDeleted: true, content: "", attachments: [], reactions: [] }
              : m
          )
        );
      }
      setPinnedMessages((prev) => prev.filter((m) => m.id !== messageId));
      void reloadConversations();
    } else {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setActionError(err.error || "Failed to delete message.");
    }
  };

  const handleClearChatForMe = async () => {
    if (!selectedId || clearingChat) return;
    setClearingChat(true);
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedId)}/clear`,
        { method: "POST" }
      );
      if (res.ok) {
        setMessages([]);
        setPinnedMessages([]);
        setPinnedDrawerOpen(false);
        setPinnedActiveIdx(0);
        setHasMoreMessages(false);
        setNextCursor(null);
        setMediaDrawerMessages([]);
        setThreadSearchResults([]);
        setClearChatOpen(false);
        await reloadConversations();
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(err.error || "Failed to clear chat.");
      }
    } finally {
      setClearingChat(false);
    }
  };

  const handleUploadCustomRingtone = async (
    ev: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file) return;
    setRingtoneNotice(null);

    if (file.size > 3 * 1024 * 1024) {
      setRingtoneNotice("Custom ringtone must be 3 MB or smaller.");
      return;
    }

    setUploadingRingtone(true);
    try {
      const fd = new FormData();
      fd.append("file", file, file.name);
      fd.append("filename", file.name);
      const res = await fetch("/api/comm/ringtone-upload", {
        method: "POST",
        body: fd,
      });
      const data = (await res.json().catch(() => ({}))) as {
        commSettings?: CommSettingsDTO;
        error?: string;
      };
      if (res.ok && data.commSettings) {
        setCommSettingsLocal(data.commSettings);
        setRingtoneNotice(`Custom ringtone "${data.commSettings.customRingtoneName || file.name}" saved.`);
      } else {
        setRingtoneNotice(data.error || "Failed to upload custom ringtone.");
      }
    } catch {
      setRingtoneNotice("Network error uploading custom ringtone.");
    } finally {
      setUploadingRingtone(false);
    }
  };

  const handleRemoveCustomRingtone = async () => {
    if (removingRingtone) return;
    setRemovingRingtone(true);
    setRingtoneNotice(null);
    try {
      const res = await fetch("/api/comm/ringtone-upload", { method: "DELETE" });
      const data = (await res.json().catch(() => ({}))) as {
        commSettings?: CommSettingsDTO;
        error?: string;
      };
      if (res.ok && data.commSettings) {
        setCommSettingsLocal(data.commSettings);
        setRingtoneNotice("Custom ringtone removed.");
      } else {
        setRingtoneNotice(data.error || "Failed to remove custom ringtone.");
      }
    } finally {
      setRemovingRingtone(false);
    }
  };

  const handleStartDirectChat = async (targetUserId: string) => {
    if (creatingChat) return;
    setCreatingChat(true);
    try {
      const res = await fetch("/api/comm/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "direct", targetUserId }),
      });
      if (res.ok) {
        const data = (await res.json()) as { conversation?: CommConversationDTO };
        if (data.conversation) {
          setConversations((prev) => {
            const exists = prev.some((c) => c.id === data.conversation!.id);
            return exists
              ? prev.map((c) => (c.id === data.conversation!.id ? data.conversation! : c))
              : [data.conversation!, ...prev];
          });
          setLeftTab(data.conversation.requestStatus === "pending" ? "requests" : "all");
          setSelectedId(data.conversation.id);
          setMobileShowThread(true);
          setDmModalOpen(false);
          setUserSearch("");
        }
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(err.error || "Could not start direct chat.");
      }
    } finally {
      setCreatingChat(false);
    }
  };

  const handleRespondToRequest = async (
    conversationId: string,
    requestAction: "accept" | "decline"
  ) => {
    const res = await fetch(
      `/api/comm/conversations/${encodeURIComponent(conversationId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestAction }),
      }
    );
    if (res.ok) {
      await reloadConversations();
      if (requestAction === "accept") {
        setLeftTab("all");
      } else {
        setSelectedId(null);
        setMobileShowThread(false);
      }
    }
  };

  const handleBlockOrUnblockPeer = async (targetUserId: string, block: boolean) => {
    setActionError(null);
    setConversations((prev) =>
      prev.map((c) => {
        if (c.type !== "direct") return c;
        const hasPeer = c.participants.some((p) => p.userId === targetUserId);
        return hasPeer ? { ...c, isBlockedByMe: block } : c;
      })
    );
    try {
      const res = await fetch(
        block
          ? "/api/comm/blocks"
          : `/api/comm/blocks?targetUserId=${encodeURIComponent(targetUserId)}`,
        {
          method: block ? "POST" : "DELETE",
          ...(block
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ targetUserId }),
              }
            : {}),
        }
      );
      if (res.ok) {
        if (block) {
          setUserDirectory((prev) => prev.filter((u) => u.id !== targetUserId));
        }
        await Promise.all([reloadConversations(), loadBlockedUsers()]);
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(
          err.error || (block ? "Failed to block user." : "Failed to unblock user.")
        );
        await reloadConversations();
      }
    } catch {
      setActionError("Network error while updating block status.");
      await reloadConversations();
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingChat || !newGroupName.trim() || selectedMemberIds.length === 0) return;
    setCreatingChat(true);
    try {
      const res = await fetch("/api/comm/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "group",
          name: newGroupName.trim(),
          description: newGroupDesc.trim() || undefined,
          memberIds: selectedMemberIds,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { conversation?: CommConversationDTO };
        if (data.conversation) {
          setConversations((prev) => [data.conversation!, ...prev]);
          setLeftTab("all");
          setSelectedId(data.conversation.id);
          setMobileShowThread(true);
          setGroupModalOpen(false);
          setNewGroupName("");
          setNewGroupDesc("");
          setSelectedMemberIds([]);
          setUserSearch("");
        }
      }
    } finally {
      setCreatingChat(false);
    }
  };

  const handleTogglePinOrMute = async (
    conv: CommConversationDTO,
    patch: { pinned?: boolean; muted?: boolean; archived?: boolean }
  ) => {
    setActionError(null);
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== conv.id) return c;
        const nextParticipants =
          patch.pinned !== undefined || patch.muted !== undefined
            ? c.participants.map((p) =>
                p.userId === currentUser.id
                  ? {
                      ...p,
                      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
                      ...(patch.muted !== undefined ? { muted: patch.muted } : {}),
                    }
                  : p
              )
            : c.participants;
        return {
          ...c,
          ...(patch.archived !== undefined ? { isArchived: patch.archived } : {}),
          participants: nextParticipants,
        };
      })
    );

    if (patch.archived !== undefined) {
      setArchiveNotice({ conv, archived: patch.archived });
      if (patch.archived && selectedId === conv.id) {
        setMobileShowThread(false);
        router.replace("/dashboard/messages", { scroll: false });
      } else if (!patch.archived) {
        const remainingArchived = conversations.filter(
          (c) => c.id !== conv.id && c.isArchived
        ).length;
        if (remainingArchived === 0) {
          setShowArchived(false);
        }
      }
    }

    try {
      const res = await fetch(`/api/comm/conversations/${encodeURIComponent(conv.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        await reloadConversations();
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(err.error || "Failed to update conversation.");
        await reloadConversations();
      }
    } catch {
      setActionError("Network error while updating conversation.");
      await reloadConversations();
    }
  };

  const handleLeaveGroupRow = async (conv: CommConversationDTO) => {
    setActionError(null);
    try {
      const res = await fetch(`/api/comm/conversations/${encodeURIComponent(conv.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leaveGroup: true }),
      });
      if (res.ok) {
        if (selectedId === conv.id) {
          setGroupInfoOpen(false);
          setSelectedId(null);
          setMobileShowThread(false);
          router.replace("/dashboard/messages", { scroll: false });
        }
        await reloadConversations();
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(err.error || "Failed to leave group.");
      }
    } catch {
      setActionError("Network error while leaving group.");
    }
  };

  const handleDeleteConversationRow = async (conv: CommConversationDTO) => {
    if (
      typeof window !== "undefined" &&
      !window.confirm(`Delete chat "${conv.name}" for all participants? This cannot be undone.`)
    ) {
      return;
    }
    setActionError(null);
    try {
      const res = await fetch(`/api/comm/conversations/${encodeURIComponent(conv.id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        if (selectedId === conv.id) {
          setSelectedId(null);
          setMobileShowThread(false);
          router.replace("/dashboard/messages", { scroll: false });
        }
        await reloadConversations();
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(err.error || "Failed to delete conversation.");
      }
    } catch {
      setActionError("Network error while deleting conversation.");
    }
  };

  const handleUpdateConversationPrivacy = async (
    convId: string,
    patch: { disappearingSeconds?: number; isEncrypted?: boolean }
  ) => {
    const res = await fetch(`/api/comm/conversations/${encodeURIComponent(convId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId
            ? {
                ...c,
                ...(patch.disappearingSeconds !== undefined
                  ? { disappearingSeconds: patch.disappearingSeconds }
                  : {}),
                ...(patch.isEncrypted !== undefined
                  ? { isEncrypted: patch.isEncrypted }
                  : {}),
              }
            : c
        )
      );
      await reloadConversations();
    } else {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setActionError(err.error || "Failed to update conversation settings.");
    }
  };

  const discardDraftWallpaper = useCallback((publicId: string | null) => {
    if (!publicId) return;
    void fetch(
      `/api/comm/upload?publicId=${encodeURIComponent(publicId)}&resourceType=image`,
      { method: "DELETE" }
    ).catch(() => {});
  }, []);

  const closeThemeModal = useCallback(() => {
    if (draftUnsavedBgPublicIdRef.current) {
      discardDraftWallpaper(draftUnsavedBgPublicIdRef.current);
      draftUnsavedBgPublicIdRef.current = null;
    }
    setThemeNotice(null);
    setThemeModalOpen(false);
  }, [discardDraftWallpaper]);

  const openThemeCustomizer = (conv: CommConversationDTO) => {
    const current = conv.theme || { preset: "default", bgPattern: "dots" };
    draftUnsavedBgPublicIdRef.current = null;
    setThemeNotice(null);
    setDraftThemePreset(current.preset || "default");
    setDraftThemeAccent(
      current.accentColor ||
        (current.preset !== "custom"
          ? CHAT_THEME_PRESETS[current.preset || "default"]?.accentColor
          : "") ||
        "#2563eb"
    );
    const hexMatch = current.bgGradient?.match(/#[0-9a-fA-F]{6}/);
    setDraftThemeBgTint(hexMatch ? hexMatch[0] : "#0f172a");
    setDraftThemeUseTint(Boolean(current.bgGradient));
    setDraftThemePattern(current.bgPattern || "dots");
    setDraftThemeBgImageUrl(current.bgImageUrl || "");
    setDraftThemeBgImagePublicId(current.bgImagePublicId || "");
    setDraftThemeBgOpacity(
      typeof current.bgOpacity === "number" ? current.bgOpacity : 0.45
    );
    setDraftThemeBgBlur(typeof current.bgBlur === "number" ? current.bgBlur : 0);
    setDraftThemeBgFit(current.bgFit === "contain" ? "contain" : "cover");
    setDraftThemeBgPosition(
      current.bgPosition === "top" || current.bgPosition === "bottom"
        ? current.bgPosition
        : "center"
    );
    setDraftThemeQuickEmoji(current.quickEmoji || "👍");
    setThemeModalOpen(true);
  };

  const handleUploadThemeBackground = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      setThemeNotice("Please choose an image file (JPG, PNG, WebP).");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setThemeNotice("Background photo must be under 10 MB.");
      return;
    }
    setUploadingThemeBg(true);
    setThemeNotice(null);
    try {
      const fd = new FormData();
      fd.append("file", file, file.name || `wallpaper-${Date.now()}.png`);
      const res = await fetch("/api/comm/upload", { method: "POST", body: fd });
      const data = (await res.json().catch(() => ({}))) as {
        url?: string;
        publicId?: string;
        error?: string;
      };
      if (!res.ok || !data.url || !data.publicId) {
        setThemeNotice(data.error || "Failed to upload background photo.");
        return;
      }
      if (
        draftUnsavedBgPublicIdRef.current &&
        draftUnsavedBgPublicIdRef.current !== data.publicId
      ) {
        discardDraftWallpaper(draftUnsavedBgPublicIdRef.current);
      }
      draftUnsavedBgPublicIdRef.current = data.publicId;
      setDraftThemeBgImageUrl(data.url);
      setDraftThemeBgImagePublicId(data.publicId);
    } catch {
      setThemeNotice("Network error while uploading background photo.");
    } finally {
      setUploadingThemeBg(false);
    }
  };

  const handleSaveTheme = async (themePayload: CommConversationTheme) => {
    if (!selectedConversation || savingTheme) return;
    setSavingTheme(true);
    setThemeNotice(null);
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedConversation.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ theme: themePayload }),
        }
      );
      if (res.ok) {
        draftUnsavedBgPublicIdRef.current = null;
        setConversations((prev) =>
          prev.map((c) =>
            c.id === selectedConversation.id ? { ...c, theme: themePayload } : c
          )
        );
        setThemeModalOpen(false);
        await reloadConversations();
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        const msg = err.error || "Failed to save chat theme.";
        setThemeNotice(msg);
        setActionError(msg);
      }
    } finally {
      setSavingTheme(false);
    }
  };

  const handleSaveQuickEmojiOnly = async (emoji: string) => {
    if (!selectedConversation) return;
    setQuickEmojiAnchor(null);
    const nextTheme: CommConversationTheme = {
      ...(selectedConversation.theme || { preset: "default", bgPattern: "dots" }),
      quickEmoji: emoji,
    };
    setConversations((prev) =>
      prev.map((c) =>
        c.id === selectedConversation.id ? { ...c, theme: nextTheme } : c
      )
    );
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedConversation.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ theme: nextTheme }),
        }
      );
      if (res.ok) {
        await reloadConversations();
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(err.error || "Failed to update quick emoji.");
        await reloadConversations();
      }
    } catch {
      setActionError("Network error updating quick emoji.");
    }
  };

  const handleRemoveProfileAvatar = async () => {
    if (removingAvatar) return;
    setRemovingAvatar(true);
    setAvatarNotice(null);
    try {
      const res = await fetch("/api/user/avatar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ remove: true }),
      });
      if (res.ok) {
        setAvatarRemovedOverride(true);
        setAvatarNotice("Profile photo removed and reverted to default avatar.");
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setAvatarNotice(err.error || "Could not remove profile photo.");
      }
    } catch {
      setAvatarNotice("Network error while removing profile photo.");
    } finally {
      setRemovingAvatar(false);
    }
  };

  const handleGroupUpdate = async (patch: Record<string, unknown>) => {
    if (!selectedConversation || savingGroup) return;
    setSavingGroup(true);
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedConversation.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        }
      );
      if (res.ok) {
        await reloadConversations();
        if (patch.leaveGroup) {
          setGroupInfoOpen(false);
          setSelectedId(null);
          setMobileShowThread(false);
        }
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(err.error || "Failed to update group.");
      }
    } finally {
      setSavingGroup(false);
    }
  };

  const handleDeleteGroup = async () => {
    if (!selectedConversation || savingGroup) return;
    setSavingGroup(true);
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedConversation.id)}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        setGroupInfoOpen(false);
        setConversations((prev) => prev.filter((c) => c.id !== selectedConversation.id));
        setSelectedId(null);
        setMobileShowThread(false);
      }
    } finally {
      setSavingGroup(false);
    }
  };

  const openMeetLauncher = (opts?: {
    category?: "direct" | "professional";
    targetConversation?: CommConversationDTO | null;
  }) => {
    setGeneratedMeetUrl(null);
    setMeetCategory(opts?.category || "direct");
    setMeetAgendaInput("");
    setMeetLockInput(false);
    if (opts?.targetConversation) {
      setMeetTargetConvId(opts.targetConversation.id);
      setMeetTitleInput(`${opts.targetConversation.name} Meeting`);
    } else {
      setMeetTargetConvId(null);
      setMeetTitleInput("");
    }
    setMeetModalOpen(true);
  };

  const handleStartMeetNow = async (mode: "audio" | "video") => {
    setMeetModalOpen(false);
    const title = meetTitleInput.trim() || `${currentUser.name}'s Meet`;
    const agenda = meetAgendaInput.trim() || undefined;
    const targetConv = meetTargetConvId
      ? conversations.find((c) => c.id === meetTargetConvId)
      : null;

    if (targetConv) {
      await startConversationCall(targetConv.id, mode, {
        callCategory: meetCategory,
        agenda,
        workspaceId: targetConv.workspaceId,
        title,
      });
      return;
    }

    const call = await startInstantMeet({
      title,
      agenda,
      callCategory: meetCategory,
      mode,
      isLocked: meetLockInput,
    });
    if (call && typeof navigator !== "undefined" && navigator.clipboard) {
      const url = `${window.location.origin}/dashboard/messages/meet/${call.roomCode}`;
      void navigator.clipboard.writeText(url).catch(() => {});
    }
  };

  const handleGenerateShareLink = async () => {
    const targetConv = meetTargetConvId
      ? conversations.find((c) => c.id === meetTargetConvId)
      : null;
    const res = await createMeetLinkOnly({
      title: meetTitleInput.trim() || `${currentUser.name}'s Scheduled Meet`,
      agenda: meetAgendaInput.trim() || undefined,
      callCategory: meetCategory,
      workspaceId: targetConv?.workspaceId,
      conversationId: targetConv?.id,
      mode: "video",
      isLocked: meetLockInput,
    });
    if (res && typeof window !== "undefined") {
      const full = `${window.location.origin}${res.meetPath}`;
      setGeneratedMeetUrl(full);
    }
  };

  const handleJoinByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCodeInput.trim().toLowerCase().replace(/^.*\/meet\//, "");
    if (!cleaned) return;
    await joinCallRoomById(cleaned);
    setJoinCodeInput("");
    setMeetModalOpen(false);
  };

  const isUserOnline = useCallback(
    (userId: string, fallbackOnline: boolean) => {
      if (userId in presenceOverrides) return presenceOverrides[userId];
      return fallbackOnline;
    },
    [presenceOverrides]
  );

  const pendingRequestCount = useMemo(
    () =>
      conversations.filter(
        (c) =>
          c.type === "direct" &&
          c.requestStatus === "pending" &&
          !c.isBlockedByMe &&
          !c.isBlockedByPeer
      ).length,
    [conversations]
  );

  const declinedConversations = useMemo(
    () => conversations.filter((c) => c.requestStatus === "declined"),
    [conversations]
  );

  const archivedConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return conversations.filter((c) => {
      if (!c.isArchived || c.requestStatus === "declined") return false;
      if (leftTab === "team" && !c.isWorkspaceChannel) return false;
      if (leftTab === "groups" && c.type !== "group") return false;
      if (!q) return true;
      if (c.type === "direct" && (c.isBlockedByMe || c.isBlockedByPeer)) {
        return false;
      }
      return (
        c.name.toLowerCase().includes(q) ||
        (c.workspaceName || "").toLowerCase().includes(q) ||
        (c.lastMessage?.text || "").toLowerCase().includes(q) ||
        c.participants.some((p) => p.name.toLowerCase().includes(q))
      );
    });
  }, [conversations, leftTab, searchQuery]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return conversations.filter((c) => {
      if (c.requestStatus === "declined") return false;
      if (leftTab === "team") {
        if (c.isArchived || !c.isWorkspaceChannel) return false;
      } else if (leftTab === "requests") {
        if (c.isArchived || c.requestStatus !== "pending") return false;
      } else if (leftTab === "groups") {
        if (c.isArchived || c.type !== "group") return false;
      } else if (leftTab === "all") {
        if (c.isArchived) return false;
        if (c.requestStatus === "pending" && c.id !== selectedId) return false;
      }

      if (!q) return true;
      if (c.type === "direct" && (c.isBlockedByMe || c.isBlockedByPeer)) {
        return false;
      }
      return (
        c.name.toLowerCase().includes(q) ||
        (c.workspaceName || "").toLowerCase().includes(q) ||
        (c.lastMessage?.text || "").toLowerCase().includes(q) ||
        c.participants.some((p) => p.name.toLowerCase().includes(q))
      );
    });
  }, [conversations, leftTab, searchQuery, selectedId]);

  const activeThemeSpec = useMemo(() => {
    const t = selectedConversation?.theme;
    const presetSpec =
      t?.preset && t.preset !== "custom" && CHAT_THEME_PRESETS[t.preset]
        ? CHAT_THEME_PRESETS[t.preset]
        : null;
    return {
      accentColor:
        t?.preset === "default"
          ? undefined
          : t?.accentColor || presetSpec?.accentColor || undefined,
      bgGradient:
        t?.preset === "default"
          ? undefined
          : t?.bgGradient || presetSpec?.bgGradient || undefined,
      bgPattern: (t?.bgPattern || presetSpec?.bgPattern || "dots") as
        | "dots"
        | "grid"
        | "none",
      bgImageUrl: t?.bgImageUrl || undefined,
      bgImagePublicId: t?.bgImagePublicId || undefined,
      bgOpacity: typeof t?.bgOpacity === "number" ? t.bgOpacity : 0.45,
      bgBlur: typeof t?.bgBlur === "number" ? t.bgBlur : 0,
      bgFit: t?.bgFit === "contain" ? ("contain" as const) : ("cover" as const),
      bgPosition:
        t?.bgPosition === "top" || t?.bgPosition === "bottom"
          ? t.bgPosition
          : ("center" as const),
      quickEmoji: t?.quickEmoji || "👍",
    };
  }, [selectedConversation?.theme]);

  const lastSeenMessageByPeer = useMemo(() => {
    const map = new Map<string, CommConversationParticipant[]>();
    if (!selectedConversation || messages.length === 0) return map;
    const peers = selectedConversation.participants.filter(
      (p) => p.userId !== currentUser.id
    );
    for (const peer of peers) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (
          m.senderId === currentUser.id &&
          !m.isDeleted &&
          m.readBy.some((r) => r.userId === peer.userId)
        ) {
          const list = map.get(m.id) || [];
          list.push(peer);
          map.set(m.id, list);
          break;
        }
      }
    }
    return map;
  }, [messages, selectedConversation, currentUser.id]);

  const myParticipant = selectedConversation?.participants.find(
    (p) => p.userId === currentUser.id
  );
  const directPeer =
    selectedConversation?.type === "direct"
      ? selectedConversation.participants.find((p) => p.userId !== currentUser.id)
      : undefined;
  const directPeerOnline =
    directPeer &&
    !selectedConversation?.isBlockedByMe &&
    !selectedConversation?.isBlockedByPeer
      ? isUserOnline(directPeer.userId, directPeer.online)
      : false;

  const isGroupAdmin =
    selectedConversation?.type === "group" && myParticipant?.role === "admin";
  const groupPerms: GroupPermissionsDTO = normalizeGroupPermissions(
    selectedConversation?.groupPermissions
  );
  const canSendMessages = selectedConversation
    ? hasGroupPermission(selectedConversation, currentUser.id, "sendMessages")
    : true;
  const canEditGroupInfo = selectedConversation
    ? hasGroupPermission(selectedConversation, currentUser.id, "editGroupInfo")
    : false;
  const canAddGroupMembers = selectedConversation
    ? hasGroupPermission(selectedConversation, currentUser.id, "addMembers")
    : false;
  const canStartCalls = selectedConversation
    ? hasGroupPermission(selectedConversation, currentUser.id, "startCalls")
    : true;
  const canPinMessages = selectedConversation
    ? hasGroupPermission(selectedConversation, currentUser.id, "pinMessages")
    : false;
  const sendRestrictedByGroup =
    selectedConversation?.type === "group" && !canSendMessages;
  const callsRestrictedByGroup =
    selectedConversation?.type === "group" && !canStartCalls;

  const togglePermissionMember = (permKey: GroupPermissionKey, targetUserId: string) => {
    const allowKey = PERMISSION_ALLOWLIST_MAP[permKey];
    const current = groupPerms[allowKey] || [];
    const nextList = current.includes(targetUserId)
      ? current.filter((id) => id !== targetUserId)
      : [...current, targetUserId];
    void handleGroupUpdate({
      groupPermissions: { [allowKey]: nextList },
    });
  };

  const isDirectPending =
    selectedConversation?.type === "direct" &&
    selectedConversation.requestStatus === "pending";
  const isIncomingRequest =
    Boolean(isDirectPending) && selectedConversation?.requestedBy !== currentUser.id;
  const isOutgoingLimitReached =
    Boolean(isDirectPending) &&
    selectedConversation?.requestedBy === currentUser.id &&
    (selectedConversation?.requestMessageCount || 0) >= 1;
  const isBlocked = Boolean(
    selectedConversation?.isBlockedByMe || selectedConversation?.isBlockedByPeer
  );
  const callsLockedForPending =
    selectedConversation?.type === "direct" &&
    selectedConversation.requestStatus !== "accepted";

  const activeTypingNames = Object.values(typingUsers).map((t) => t.name);

  // Categorized items for Shared Media, Voice & Files slide-over drawer
  const mediaDrawerBuckets = useMemo(() => {
    const photos: Array<{ msg: CommMessageDTO; att: CommAttachment; proxyUrl: string }> = [];
    const voice: Array<{ msg: CommMessageDTO; att: CommAttachment; proxyUrl: string }> = [];
    const files: Array<{ msg: CommMessageDTO; att: CommAttachment; proxyUrl: string }> = [];

    for (const m of mediaDrawerMessages) {
      for (const att of m.attachments) {
        const proxyUrl = buildAssetProxyUrl(att.publicId, att.url, {
          resourceType: att.resourceType,
          filename: att.originalFilename || att.url,
        });
        if (isImageAsset(att)) {
          photos.push({ msg: m, att, proxyUrl });
        } else if (isAudioAsset(att)) {
          voice.push({ msg: m, att, proxyUrl });
        } else {
          files.push({ msg: m, att, proxyUrl });
        }
      }
    }
    return { photos, voice, files };
  }, [mediaDrawerMessages]);

  const scrollToMessageId = (msgId: string) => {
    const el = document.getElementById(`msg-${msgId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setHighlightedMsgId(msgId);
      window.setTimeout(() => {
        setHighlightedMsgId((cur) => (cur === msgId ? null : cur));
      }, 2200);
    }
  };

  const openRowQuickMenu = useCallback((convId: string) => {
    if (rowLongPressTimerRef.current !== null) {
      window.clearTimeout(rowLongPressTimerRef.current);
      rowLongPressTimerRef.current = null;
    }
    rowLongPressTriggeredRef.current = true;
    rowMenuOpenedAtRef.current = Date.now();
    if (rowLongPressResetTimerRef.current !== null) {
      window.clearTimeout(rowLongPressResetTimerRef.current);
    }
    rowLongPressResetTimerRef.current = window.setTimeout(() => {
      rowLongPressTriggeredRef.current = false;
    }, 450);
    if (typeof navigator !== "undefined" && navigator.vibrate) {
      navigator.vibrate(15);
    }
    setRowMenuConvId(convId);
  }, []);

  const rowMenuConv = rowMenuConvId
    ? conversations.find((c) => c.id === rowMenuConvId) ?? null
    : null;
  const rowMenuMyEntry = rowMenuConv
    ? rowMenuConv.participants.find((p) => p.userId === currentUser.id) ?? null
    : null;
  const rowMenuPeer =
    rowMenuConv && rowMenuConv.type === "direct"
      ? rowMenuConv.participants.find((p) => p.userId !== currentUser.id) ?? null
      : null;
  const rowMenuCanLeaveGroup = Boolean(
    rowMenuConv && rowMenuConv.type === "group" && !rowMenuConv.isWorkspaceChannel
  );
  const rowMenuCanDelete = Boolean(
    rowMenuConv &&
      !rowMenuConv.isWorkspaceChannel &&
      (rowMenuConv.type === "direct" || rowMenuMyEntry?.role === "admin")
  );

  const sheetMsg = activeBubbleMenuId
    ? messages.find((m) => m.id === activeBubbleMenuId) ?? null
    : null;
  const sheetIsMine = sheetMsg ? sheetMsg.senderId === currentUser.id : false;
  const sheetText = sheetMsg
    ? decryptedContentMap[sheetMsg.id] ??
      (sheetMsg.isEncrypted && isEncryptedPayload(sheetMsg.content) ? "" : sheetMsg.content)
    : "";

  return (
    <div className="flex flex-1 min-h-0 w-full overflow-hidden bg-stitch-surface">
      {/* LEFT SIDEBAR: ALL / TEAM / REQUESTS / GROUPS / CALLS */}
      <aside
        className={`flex w-full shrink-0 flex-col border-r border-outline-variant/40 bg-surface-container-low lg:w-[348px] xl:w-[388px] ${
          mobileShowThread ? "hidden lg:flex" : "flex"
        }`}
      >
        {/* Top Toolbar */}
        <div className="border-b border-outline-variant/40 p-3.5 sm:p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-stitch-primary/30 bg-primary-container/60 text-on-primary-container shadow-inner">
                <MessagesSquare className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h1 className="truncate text-sm font-bold text-on-surface sm:text-base">
                  Messages & Meet
                </h1>
                <p className="truncate text-[11px] text-on-surface-variant">
                  Chats, channels &amp; HD calls
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setUserSearch("");
                  setDmModalOpen(true);
                }}
                className="flex h-8 w-8 items-center justify-center rounded-xl border border-outline-variant/60 bg-surface-container text-on-surface transition hover:bg-surface-container-high"
                title="New Direct Chat / Request"
                aria-label="New Direct Chat"
              >
                <MessageSquarePlus className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setUserSearch("");
                  setSelectedMemberIds([]);
                  setNewGroupName("");
                  setNewGroupDesc("");
                  setGroupModalOpen(true);
                }}
                className="flex h-8 w-8 items-center justify-center rounded-xl border border-outline-variant/60 bg-surface-container text-on-surface transition hover:bg-surface-container-high"
                title="New Group Chat"
                aria-label="New Group Chat"
              >
                <Users className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setRingtoneNotice(null);
                  setBlockedSearchQuery("");
                  void loadBlockedUsers();
                  setSettingsModalOpen(true);
                }}
                className="flex h-8 w-8 items-center justify-center rounded-xl border border-outline-variant/60 bg-surface-container text-on-surface transition hover:bg-surface-container-high"
                title="Ringtone, Floating Chat & Privacy Settings"
                aria-label="Messenger Settings"
              >
                <SlidersHorizontal className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Search input + Meet shortcut */}
          <div className="mt-3 flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-on-surface-variant" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search people, teams, groups..."
                className="h-9 w-full rounded-xl border border-outline-variant/60 bg-surface-container py-1.5 pl-9 pr-3 text-[16px] sm:text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => openMeetLauncher({ category: "professional" })}
              className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-stitch-primary px-3 text-xs font-semibold text-on-primary transition hover:opacity-90"
              title="Start or schedule Meet"
            >
              <Video className="h-3.5 w-3.5" />
              <span>Meet</span>
            </button>
          </div>

          {/* Subtle 1-click OS Notification Enable Pill */}
          {browserNotificationPermission === "default" && !notifBannerDismissed && (
            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-stitch-primary/30 bg-primary-container/35 px-2.5 py-1.5 text-[11px] text-on-surface">
              <button
                type="button"
                onClick={() => void requestBrowserNotificationPermission()}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-on-surface hover:text-stitch-primary"
              >
                <Bell className="h-3.5 w-3.5 shrink-0 text-stitch-primary" />
                <span className="truncate">Enable desktop call &amp; message alerts</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setNotifBannerDismissed(true);
                  try {
                    window.localStorage.setItem("manageo_comm_notif_dismissed", "1");
                  } catch {
                    // Ignore
                  }
                }}
                aria-label="Dismiss notification prompt"
                className="rounded p-0.5 text-on-surface-variant hover:bg-surface-container-highest"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Native Android Floating Chat Heads Setup Pill */}
          {nativeBubbleBannerVisible && !bubbleBannerDismissed && (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-on-surface">
              <Link
                href="/dashboard/settings?tab=messages"
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-on-surface hover:text-stitch-primary"
              >
                <MessagesSquare className="h-3.5 w-3.5 shrink-0 text-warning" />
                <span className="truncate">Floating Chat Heads OFF — Tap for easy setup</span>
              </Link>
              <button
                type="button"
                onClick={() => setBubbleBannerDismissed(true)}
                aria-label="Dismiss bubble setup prompt"
                className="rounded p-0.5 text-on-surface-variant hover:bg-surface-container-highest"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* 5 Filter Tabs: All, Team, Requests, Groups, Calls */}
          <div className="mt-3 flex items-center gap-1 overflow-x-auto rounded-xl bg-surface-container p-1 no-scrollbar">
            {(
              [
                { id: "all", label: "All" },
                { id: "team", label: "Team" },
                { id: "requests", label: "Requests", badge: pendingRequestCount },
                { id: "groups", label: "Groups" },
                { id: "calls", label: "Calls" },
              ] as Array<{ id: typeof leftTab; label: string; badge?: number }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  if (tab.id === "calls") setLoadingCalls(true);
                  if (tab.id === "requests") void loadBlockedUsers();
                  setLeftTab(tab.id);
                }}
                className={`relative flex flex-auto shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-[11px] font-semibold transition ${
                  leftTab === tab.id
                    ? "bg-stitch-primary text-on-primary shadow-sm"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                <span>{tab.label}</span>
                {tab.badge && tab.badge > 0 ? (
                  <span
                    className={`inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-bold ${
                      leftTab === tab.id
                        ? "bg-on-primary/25 text-on-primary"
                        : "bg-amber-500 text-white"
                    }`}
                  >
                    {tab.badge}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </div>

        {/* Conversations / Calls List */}
        <div className="flex-1 overflow-y-auto p-2">
          {leftTab === "calls" ? (
            <div className="space-y-3 p-1">
              <form
                onSubmit={handleJoinByCode}
                className="rounded-2xl border border-outline-variant/50 bg-surface-container p-3"
              >
                <label className="mb-1.5 block text-xs font-semibold text-on-surface">
                  Join Meeting by Code or Link
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={joinCodeInput}
                    onChange={(e) => setJoinCodeInput(e.target.value)}
                    placeholder="e.g. mgo-a1b2-c3d4"
                    className="min-w-0 flex-1 rounded-xl border border-outline-variant/60 bg-stitch-surface px-3 py-1.5 text-[16px] sm:text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!joinCodeInput.trim() || isJoiningCall}
                    className="inline-flex items-center gap-1 rounded-xl bg-stitch-primary px-3 py-1.5 text-xs font-semibold text-on-primary disabled:opacity-50"
                  >
                    {isJoiningCall ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>Joining...</span>
                      </>
                    ) : (
                      <span>Join</span>
                    )}
                  </button>
                </div>
              </form>

              {loadingCalls ? (
                <div className="flex items-center justify-center py-8 text-on-surface-variant">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </div>
              ) : callHistory.length === 0 ? (
                <p className="py-8 text-center text-xs text-on-surface-variant">
                  No recent calls or meetings yet.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {callHistory.map((item) => {
                    const isMissed =
                      item.status === "missed" || item.status === "declined";
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-2xl border border-outline-variant/40 bg-surface-container px-3 py-2.5"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <div
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                              isMissed
                                ? "bg-error-container text-on-error-container"
                                : "bg-stitch-primary/15 text-stitch-primary"
                            }`}
                          >
                            {isMissed ? (
                              <PhoneMissed className="h-4 w-4" />
                            ) : item.mode === "video" ? (
                              <Video className="h-4 w-4" />
                            ) : (
                              <PhoneIncoming className="h-4 w-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p className="truncate text-xs font-semibold text-on-surface">
                                {item.title}
                              </p>
                              {item.callCategory === "professional" && (
                                <span className="shrink-0 rounded-full bg-primary-container px-1.5 py-0.5 text-[9px] font-bold text-on-primary-container">
                                  Pro
                                </span>
                              )}
                            </div>
                            <p
                              suppressHydrationWarning
                              className="text-[11px] text-on-surface-variant"
                            >
                              {item.status === "active"
                                ? "Live now"
                                : item.durationSeconds > 0
                                  ? `${formatCompactDuration(item.durationSeconds)} · ${formatDayLabel(item.startedAt)}`
                                  : `${item.status} · ${formatDayLabel(item.startedAt)}`}
                            </p>
                          </div>
                        </div>

                        {item.status === "active" || item.status === "ringing" ? (
                          <button
                            type="button"
                            disabled={isJoiningCall}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void joinCallRoomById(item.id);
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {isJoiningCall ? (
                              <>
                                <Loader2 className="h-3 w-3 animate-spin" />
                                <span>Joining...</span>
                              </>
                            ) : (
                              <span>Join</span>
                            )}
                          </button>
                        ) : item.conversationId ? (
                          <button
                            type="button"
                            disabled={isJoiningCall || Boolean(activeCall)}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void startConversationCall(item.conversationId!, item.mode, {
                                callCategory: item.callCategory,
                              });
                            }}
                            className="rounded-xl border border-outline-variant/60 bg-stitch-surface p-2 text-on-surface hover:bg-surface-container-high disabled:opacity-50"
                            title="Call again"
                          >
                            <PhoneCall className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isJoiningCall}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void joinCallRoomById(item.roomCode);
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-outline-variant/60 bg-stitch-surface px-2.5 py-1.5 text-[11px] font-medium text-on-surface hover:bg-surface-container-high disabled:opacity-50"
                          >
                            {isJoiningCall ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : null}
                            <span>Reopen</span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : leftTab === "requests" ? (
            <div className="space-y-2 p-1">
              {/* Sub-filter Pills: Pending / Rejected / Blocked */}
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-surface-container p-1 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setRequestSubTab("pending")}
                  className={`flex items-center justify-center gap-1 rounded-lg py-1.5 transition ${
                    requestSubTab === "pending"
                      ? "bg-stitch-primary text-on-primary shadow-xs"
                      : "text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  <span>Pending</span>
                  {pendingRequestCount > 0 && (
                    <span
                      className={`rounded-full px-1.5 text-[9px] font-bold ${
                        requestSubTab === "pending"
                          ? "bg-on-primary/20 text-on-primary"
                          : "bg-amber-500 text-white"
                      }`}
                    >
                      {pendingRequestCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setRequestSubTab("declined")}
                  className={`flex items-center justify-center gap-1 rounded-lg py-1.5 transition ${
                    requestSubTab === "declined"
                      ? "bg-stitch-primary text-on-primary shadow-xs"
                      : "text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  <span>Rejected</span>
                  {declinedConversations.length > 0 && (
                    <span className="rounded-full bg-surface-container-highest px-1.5 text-[9px] font-bold text-on-surface">
                      {declinedConversations.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRequestSubTab("blocked");
                    void loadBlockedUsers();
                  }}
                  className={`flex items-center justify-center gap-1 rounded-lg py-1.5 transition ${
                    requestSubTab === "blocked"
                      ? "bg-stitch-primary text-on-primary shadow-xs"
                      : "text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  <span>Blocked</span>
                  {blockedUsers.length > 0 && (
                    <span className="rounded-full bg-error-container px-1.5 text-[9px] font-bold text-on-error-container">
                      {blockedUsers.length}
                    </span>
                  )}
                </button>
              </div>

              {requestSubTab === "blocked" ? (
                <div className="space-y-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-on-surface-variant" />
                    <input
                      type="search"
                      value={blockedSearchQuery}
                      onChange={(e) => setBlockedSearchQuery(e.target.value)}
                      placeholder="Search blocked users..."
                      className="w-full rounded-xl border border-outline-variant/60 bg-surface-container py-1.5 pl-8 pr-3 text-[16px] sm:text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                    />
                  </div>
                  {(() => {
                    const bq = blockedSearchQuery.trim().toLowerCase();
                    const list = bq
                      ? blockedUsers.filter(
                          (bu) =>
                            bu.name.toLowerCase().includes(bq) ||
                            bu.email.toLowerCase().includes(bq)
                        )
                      : blockedUsers;
                    if (list.length === 0) {
                      return (
                        <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
                          <ShieldOff className="mb-2 h-7 w-7 text-on-surface-variant/60" />
                          <p className="text-xs font-semibold text-on-surface">
                            {blockedUsers.length === 0
                              ? "No blocked users"
                              : "No blocked users match your search"}
                          </p>
                        </div>
                      );
                    }
                    return (
                      <div className="space-y-1.5">
                        {list.map((bu) => (
                          <div
                            key={bu.id}
                            className="flex items-center justify-between gap-2 rounded-2xl border border-outline-variant/40 bg-surface-container px-3 py-2.5 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <CommAvatar
                                name={bu.name}
                                userId={bu.id}
                                avatarUrl={bu.avatarUrl}
                                size="sm"
                              />
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-on-surface">
                                  {bu.name}
                                </p>
                                <p className="truncate text-[11px] text-on-surface-variant">
                                  {bu.email}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleBlockOrUnblockPeer(bu.id, false)}
                              className="shrink-0 rounded-xl bg-stitch-primary px-3 py-1.5 text-[11px] font-semibold text-on-primary hover:opacity-90"
                            >
                              Unblock
                            </button>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              ) : requestSubTab === "declined" ? (
                (() => {
                  const rq = searchQuery.trim().toLowerCase();
                  const list = rq
                    ? declinedConversations.filter(
                        (c) =>
                          c.name.toLowerCase().includes(rq) ||
                          c.participants.some((p) => p.name.toLowerCase().includes(rq))
                      )
                    : declinedConversations;
                  if (list.length === 0) {
                    return (
                      <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
                        <Ban className="mb-2 h-7 w-7 text-on-surface-variant/60" />
                        <p className="text-xs font-semibold text-on-surface">
                          No rejected requests
                        </p>
                      </div>
                    );
                  }
                  return (
                    <div className="space-y-1.5">
                      {list.map((conv) => {
                        const peer = conv.participants.find(
                          (p) => p.userId !== currentUser.id
                        );
                        return (
                          <div
                            key={conv.id}
                            className="flex items-center justify-between gap-2 rounded-2xl border border-outline-variant/40 bg-surface-container px-3 py-2.5 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <CommAvatar
                                name={conv.name}
                                userId={peer?.userId || conv.id}
                                avatarUrl={peer?.avatarUrl}
                                size="sm"
                              />
                              <div className="min-w-0">
                                <p
                                  translate="no"
                                  className="notranslate truncate font-semibold text-on-surface"
                                >
                                  {conv.name}
                                </p>
                                <p
                                  translate="no"
                                  className="notranslate truncate text-[11px] text-on-surface-variant"
                                >
                                  {conv.lastMessage?.text || "Declined message request"}
                                </p>
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  void handleRespondToRequest(conv.id, "accept")
                                }
                                className="rounded-xl bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                              >
                                Accept
                              </button>
                              {peer && !conv.isBlockedByMe && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleBlockOrUnblockPeer(peer.userId, true)
                                  }
                                  className="rounded-xl border border-error/40 px-2 py-1 text-[11px] font-semibold text-error hover:bg-error-container/50"
                                >
                                  Block
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()
              ) : filteredConversations.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
                  <MessageSquare className="mb-2 h-7 w-7 text-on-surface-variant/60" />
                  <p className="text-xs font-semibold text-on-surface">
                    No pending requests
                  </p>
                  <p className="mt-1 text-[11px] text-on-surface-variant">
                    New direct message requests appear here before entering your inbox.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {filteredConversations.map((conv) => {
                    const peer = conv.participants.find(
                      (p) => p.userId !== currentUser.id
                    );
                    const isIncoming = conv.requestedBy !== currentUser.id;
                    return (
                      <div
                        key={conv.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          setSelectedId(conv.id);
                          setMobileShowThread(true);
                        }}
                        onKeyDown={(ev) => {
                          if (ev.key === "Enter" || ev.key === " ") {
                            ev.preventDefault();
                            setSelectedId(conv.id);
                            setMobileShowThread(true);
                          }
                        }}
                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-2xl border px-3 py-2.5 text-xs transition ${
                          conv.id === selectedId
                            ? "border-stitch-primary/40 bg-primary-container/60"
                            : "border-outline-variant/40 bg-surface-container hover:bg-surface-container-high"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <CommAvatar
                            name={conv.name}
                            userId={peer?.userId || conv.id}
                            avatarUrl={peer?.avatarUrl}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p
                              translate="no"
                              className="notranslate truncate font-semibold text-on-surface"
                            >
                              {conv.name}
                            </p>
                            <p className="truncate text-[11px] text-amber-500">
                              {isIncoming ? "Incoming request" : "Sent · awaiting reply"}
                            </p>
                          </div>
                        </div>
                        {isIncoming && (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                void handleRespondToRequest(conv.id, "accept");
                              }}
                              className="rounded-xl bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                            >
                              Accept
                            </button>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                void handleRespondToRequest(conv.id, "decline");
                              }}
                              className="rounded-xl border border-outline-variant/60 px-2 py-1 text-[11px] font-semibold text-on-surface hover:bg-surface-container-highest"
                            >
                              Reject
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : filteredConversations.length === 0 && archivedConversations.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
              <MessageSquare className="mb-2 h-8 w-8 text-on-surface-variant/60" />
              <p className="text-sm font-medium text-on-surface">
                {leftTab === "team"
                  ? "No team workspace channels"
                  : "No conversations found"}
              </p>
              <p className="mt-1 text-xs text-on-surface-variant">
                {leftTab === "team"
                  ? "Workspace channels automatically sync with your team workspaces."
                  : "Send a chat request, create a group, or start a Meet."}
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              {/* Collapsible Archived Chats Banner at Top (WhatsApp-style) */}
              {archivedConversations.length > 0 &&
                (leftTab === "all" || leftTab === "team" || leftTab === "groups") && (
                  <div className="mb-2 rounded-2xl border border-outline-variant/40 bg-surface-container/60 p-1">
                    <button
                      type="button"
                      onClick={() => setShowArchived((v) => !v)}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container"
                    >
                      <span className="flex items-center gap-2">
                        <Archive className="h-3.5 w-3.5 text-stitch-primary" />
                        <span>Archived ({archivedConversations.length})</span>
                      </span>
                      <span className="text-[10px] text-stitch-primary">
                        {showArchived ? "Hide" : "Open"}
                      </span>
                    </button>

                    {showArchived && (
                      <div className="mt-1 space-y-1 border-t border-outline-variant/30 pt-1">
                        {archivedConversations.map((aconv) => {
                          const aPeer =
                            aconv.type === "direct"
                              ? aconv.participants.find(
                                  (p) => p.userId !== currentUser.id
                                )
                              : undefined;
                          const aMyEntry = aconv.participants.find(
                            (p) => p.userId === currentUser.id
                          );
                          return (
                            <div
                              key={aconv.id}
                              role="button"
                              tabIndex={0}
                              style={{ WebkitTouchCallout: "none" }}
                              onContextMenu={(ev) => {
                                ev.preventDefault();
                                ev.stopPropagation();
                                openRowQuickMenu(aconv.id);
                              }}
                              onClickCapture={(ev) => {
                                if (rowLongPressTriggeredRef.current) {
                                  ev.preventDefault();
                                  ev.stopPropagation();
                                  rowLongPressTriggeredRef.current = false;
                                }
                              }}
                              onTouchStart={(ev) => {
                                if (rowLongPressTimerRef.current !== null) {
                                  window.clearTimeout(rowLongPressTimerRef.current);
                                }
                                rowLongPressTriggeredRef.current = false;
                                const t = ev.touches[0];
                                rowTouchOriginRef.current = t ? { x: t.clientX, y: t.clientY } : null;
                                rowLongPressTimerRef.current = window.setTimeout(() => {
                                  openRowQuickMenu(aconv.id);
                                }, 360);
                              }}
                              onTouchMove={(ev) => {
                                const origin = rowTouchOriginRef.current;
                                const t = ev.touches[0];
                                if (origin && t && Math.hypot(t.clientX - origin.x, t.clientY - origin.y) < 12) {
                                  return;
                                }
                                if (rowLongPressTimerRef.current !== null) {
                                  window.clearTimeout(rowLongPressTimerRef.current);
                                  rowLongPressTimerRef.current = null;
                                }
                              }}
                              onTouchEnd={() => {
                                if (rowLongPressTimerRef.current !== null) {
                                  window.clearTimeout(rowLongPressTimerRef.current);
                                  rowLongPressTimerRef.current = null;
                                }
                                rowTouchOriginRef.current = null;
                              }}
                              onTouchCancel={() => {
                                if (rowLongPressTimerRef.current !== null) {
                                  window.clearTimeout(rowLongPressTimerRef.current);
                                  rowLongPressTimerRef.current = null;
                                }
                                rowLongPressTriggeredRef.current = false;
                                rowTouchOriginRef.current = null;
                              }}
                              onClick={() => {
                                if (rowLongPressTriggeredRef.current) {
                                  rowLongPressTriggeredRef.current = false;
                                  return;
                                }
                                setRowMenuConvId(null);
                                setSelectedId(aconv.id);
                                setMobileShowThread(true);
                              }}
                              onKeyDown={(ev) => {
                                if (ev.key === "Enter" || ev.key === " ") {
                                  ev.preventDefault();
                                  setSelectedId(aconv.id);
                                  setMobileShowThread(true);
                                }
                              }}
                              className={`group relative flex select-none items-center justify-between gap-2 rounded-2xl px-3 py-2 text-left text-xs transition ${
                                aconv.id === selectedId
                                  ? "bg-primary-container/60"
                                  : "hover:bg-surface-container"
                              }`}
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <CommAvatar
                                  name={aconv.name}
                                  userId={aPeer?.userId || aconv.id}
                                  avatarUrl={aPeer?.avatarUrl}
                                  isGroup={aconv.type === "group"}
                                  size="sm"
                                />
                                <div className="min-w-0">
                                  <p className="truncate font-semibold text-on-surface">
                                    {aconv.name}
                                  </p>
                                  <p className="truncate text-[11px] text-on-surface-variant">
                                    {aconv.lastMessage?.text || "Archived chat"}
                                  </p>
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    void handleTogglePinOrMute(aconv, {
                                      archived: false,
                                    });
                                  }}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-2 py-1 text-[10px] font-semibold text-on-surface hover:bg-surface-container-highest"
                                  title="Unarchive chat"
                                >
                                  <ArchiveRestore className="h-3 w-3" />
                                  <span>Unarchive</span>
                                </button>
                                <button
                                  type="button"
                                  data-row-menu-trigger="true"
                                  onPointerDown={(ev) => ev.stopPropagation()}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    rowMenuOpenedAtRef.current = Date.now();
                                    setRowMenuConvId((cur) =>
                                      cur === aconv.id ? null : aconv.id
                                    );
                                  }}
                                  aria-label="Archived conversation options"
                                  className="flex h-7 w-7 items-center justify-center rounded-full text-on-surface-variant hover:bg-surface-container-highest"
                                >
                                  <MoreVertical className="h-3.5 w-3.5" />
                                </button>
                              </div>

                              {rowMenuConvId === aconv.id && (
                                <div
                                  data-row-menu-popover="true"
                                  onClick={(ev) => ev.stopPropagation()}
                                  onPointerDown={(ev) => ev.stopPropagation()}
                                  onMouseDown={(ev) => ev.stopPropagation()}
                                  className="hidden md:block absolute right-3 top-11 z-40 w-48 rounded-2xl border border-outline-variant/60 bg-surface-container-high p-1 text-xs text-on-surface shadow-2xl"
                                >
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRowMenuConvId(null);
                                      void handleTogglePinOrMute(aconv, {
                                        pinned: !aMyEntry?.pinned,
                                      });
                                    }}
                                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left hover:bg-surface-container-highest"
                                  >
                                    {aMyEntry?.pinned ? (
                                      <PinOff className="h-3.5 w-3.5" />
                                    ) : (
                                      <Pin className="h-3.5 w-3.5" />
                                    )}
                                    <span>{aMyEntry?.pinned ? "Unpin" : "Pin"}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRowMenuConvId(null);
                                      void handleTogglePinOrMute(aconv, {
                                        muted: !aMyEntry?.muted,
                                      });
                                    }}
                                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left hover:bg-surface-container-highest"
                                  >
                                    {aMyEntry?.muted ? (
                                      <Bell className="h-3.5 w-3.5" />
                                    ) : (
                                      <BellOff className="h-3.5 w-3.5" />
                                    )}
                                    <span>{aMyEntry?.muted ? "Unmute" : "Mute"}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRowMenuConvId(null);
                                      void handleTogglePinOrMute(aconv, { archived: false });
                                    }}
                                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left hover:bg-surface-container-highest"
                                  >
                                    <ArchiveRestore className="h-3.5 w-3.5" />
                                    <span>Unarchive Chat</span>
                                  </button>
                                  {aconv.type === "direct" && aPeer && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setRowMenuConvId(null);
                                        void handleBlockOrUnblockPeer(
                                          aPeer.userId,
                                          !aconv.isBlockedByMe
                                        );
                                      }}
                                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-error hover:bg-surface-container-highest"
                                    >
                                      <Ban className="h-3.5 w-3.5" />
                                      <span>
                                        {aconv.isBlockedByMe ? "Unblock User" : "Block User"}
                                      </span>
                                    </button>
                                  )}
                                  {aconv.type === "group" && !aconv.isWorkspaceChannel && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setRowMenuConvId(null);
                                        void handleLeaveGroupRow(aconv);
                                      }}
                                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-error hover:bg-surface-container-highest"
                                    >
                                      <LogOut className="h-3.5 w-3.5" />
                                      <span>Leave Group</span>
                                    </button>
                                  )}
                                  {!aconv.isWorkspaceChannel &&
                                    (aconv.type === "direct" || aMyEntry?.role === "admin") && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setRowMenuConvId(null);
                                          void handleDeleteConversationRow(aconv);
                                        }}
                                        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-error hover:bg-surface-container-highest"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                        <span>Delete Chat</span>
                                      </button>
                                    )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

              {filteredConversations.map((conv, convIdx) => {
                const flipRowMenuUp =
                  convIdx >= filteredConversations.length - 2 &&
                  filteredConversations.length > 3;
                const isSelected = conv.id === selectedId;
                const myEntry = conv.participants.find(
                  (p) => p.userId === currentUser.id
                );
                const peer =
                  conv.type === "direct"
                    ? conv.participants.find((p) => p.userId !== currentUser.id)
                    : undefined;
                const online =
                  peer && !conv.isBlockedByMe && !conv.isBlockedByPeer
                    ? isUserOnline(peer.userId, peer.online)
                    : false;

                return (
                  <div
                    key={conv.id}
                    role="button"
                    tabIndex={0}
                    style={{ WebkitTouchCallout: "none" }}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                      openRowQuickMenu(conv.id);
                    }}
                    onClickCapture={(ev) => {
                      if (rowLongPressTriggeredRef.current) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        rowLongPressTriggeredRef.current = false;
                      }
                    }}
                    onClick={() => {
                      if (rowLongPressTriggeredRef.current) {
                        rowLongPressTriggeredRef.current = false;
                        return;
                      }
                      setRowMenuConvId(null);
                      setSelectedId(conv.id);
                      setMobileShowThread(true);
                    }}
                    onTouchStart={(ev) => {
                      if (rowLongPressTimerRef.current !== null) {
                        window.clearTimeout(rowLongPressTimerRef.current);
                      }
                      rowLongPressTriggeredRef.current = false;
                      const t = ev.touches[0];
                      rowTouchOriginRef.current = t ? { x: t.clientX, y: t.clientY } : null;
                      rowLongPressTimerRef.current = window.setTimeout(() => {
                        openRowQuickMenu(conv.id);
                      }, 360);
                    }}
                    onTouchMove={(ev) => {
                      const origin = rowTouchOriginRef.current;
                      const t = ev.touches[0];
                      if (origin && t && Math.hypot(t.clientX - origin.x, t.clientY - origin.y) < 12) {
                        return;
                      }
                      if (rowLongPressTimerRef.current !== null) {
                        window.clearTimeout(rowLongPressTimerRef.current);
                        rowLongPressTimerRef.current = null;
                      }
                    }}
                    onTouchEnd={() => {
                      if (rowLongPressTimerRef.current !== null) {
                        window.clearTimeout(rowLongPressTimerRef.current);
                        rowLongPressTimerRef.current = null;
                      }
                      rowTouchOriginRef.current = null;
                    }}
                    onTouchCancel={() => {
                      if (rowLongPressTimerRef.current !== null) {
                        window.clearTimeout(rowLongPressTimerRef.current);
                        rowLongPressTimerRef.current = null;
                      }
                      rowLongPressTriggeredRef.current = false;
                      rowTouchOriginRef.current = null;
                    }}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter" || ev.key === " ") {
                        ev.preventDefault();
                        setSelectedId(conv.id);
                        setMobileShowThread(true);
                      }
                    }}
                    className={`group relative flex w-full cursor-pointer select-none items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition ${
                      isSelected
                        ? "bg-primary-container/60 text-on-surface"
                        : "text-on-surface hover:bg-surface-container"
                    }`}
                  >
                    <CommAvatar
                      name={conv.name}
                      userId={peer?.userId || conv.id}
                      avatarUrl={peer?.avatarUrl}
                      isGroup={conv.type === "group"}
                      online={online}
                      size="md"
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            translate="no"
                            className="notranslate truncate text-sm font-semibold text-on-surface"
                          >
                            {conv.name}
                          </span>
                          {conv.isEncrypted && (
                            <span title="E2EE Enabled" className="inline-flex shrink-0">
                              <Lock className="h-3 w-3 text-emerald-500" />
                            </span>
                          )}
                          {conv.isWorkspaceChannel && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-primary-container px-1.5 py-0.5 text-[9px] font-bold text-on-primary-container">
                              <Building2 className="h-2.5 w-2.5" />
                              <span className="max-w-[64px] truncate">
                                {conv.workspaceName || "Team"}
                              </span>
                            </span>
                          )}
                        </div>
                        <span
                          suppressHydrationWarning
                          className="shrink-0 text-[11px] text-on-surface-variant"
                        >
                          {formatMessageTime(conv.lastMessageAt)}
                        </span>
                      </div>

                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <p className="truncate text-xs text-on-surface-variant">
                          {conv.isBlockedByMe ? (
                            <span className="font-medium text-error">Blocked</span>
                          ) : conv.activeCall ? (
                            <span className="font-semibold text-emerald-500">
                              Live call ({conv.activeCall.participants.length})
                            </span>
                          ) : conv.requestStatus === "pending" ? (
                            <span className="font-medium text-amber-500">
                              {conv.requestedBy === currentUser.id
                                ? "Request sent · awaiting reply"
                                : "Incoming message request"}
                            </span>
                          ) : conv.lastMessage ? (
                            <span translate="no" className="notranslate">
                              {conv.type === "group" && conv.lastMessage.senderName
                                ? `${conv.lastMessage.senderName.split(" ")[0]}: `
                                : ""}
                              {conv.lastMessage.text}
                            </span>
                          ) : (
                            "No messages yet"
                          )}
                        </p>

                        <div className="flex shrink-0 items-center gap-1">
                          {conv.isWorkspaceChannel && !conv.activeCall && (() => {
                            const canStartTeamCall = hasGroupPermission(
                              conv,
                              currentUser.id,
                              "startCalls"
                            );
                            return (
                              <button
                                type="button"
                                disabled={
                                  Boolean(activeCall) || isJoiningCall || !canStartTeamCall
                                }
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  void startConversationCall(conv.id, "video", {
                                    callCategory: "professional",
                                    workspaceId: conv.workspaceId,
                                    title: `${conv.name} Team Call`,
                                  });
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-stitch-primary/40 bg-stitch-surface px-1.5 py-0.5 text-[10px] font-semibold text-stitch-primary transition hover:bg-primary-container/60 disabled:opacity-40"
                                title={
                                  canStartTeamCall
                                    ? "1-click Team Call"
                                    : "You don't have permission to start calls in this group"
                                }
                              >
                                <Video className="h-2.5 w-2.5" />
                                <span>Team Call</span>
                              </button>
                            );
                          })()}
                          {myEntry?.pinned && (
                            <Pin className="h-3 w-3 text-on-surface-variant" />
                          )}
                          {myEntry?.muted && (
                            <BellOff className="h-3 w-3 text-on-surface-variant" />
                          )}
                          {conv.unreadCount > 0 && (
                            <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-stitch-primary px-1.5 text-[11px] font-bold text-on-primary">
                              {conv.unreadCount}
                            </span>
                          )}
                          <button
                            type="button"
                            data-row-menu-trigger="true"
                            onPointerDown={(ev) => ev.stopPropagation()}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              rowMenuOpenedAtRef.current = Date.now();
                              setRowMenuConvId((cur) =>
                                cur === conv.id ? null : conv.id
                              );
                            }}
                            aria-label="Conversation quick menu"
                            className="flex h-7 w-7 items-center justify-center rounded-full text-on-surface-variant opacity-70 transition md:opacity-0 md:group-hover:opacity-100 hover:bg-surface-container-highest"
                          >
                            <MoreVertical className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Desktop Hover / Context Quick Action Popover (mobile uses bottom sheet) */}
                    {rowMenuConvId === conv.id && (
                      <div
                        data-row-menu-popover="true"
                        onClick={(ev) => ev.stopPropagation()}
                        onPointerDown={(ev) => ev.stopPropagation()}
                        onMouseDown={(ev) => ev.stopPropagation()}
                        className={`hidden md:block absolute right-3 z-40 w-48 rounded-2xl border border-outline-variant/60 bg-surface-container-high p-1 text-xs text-on-surface shadow-2xl ${
                          flipRowMenuUp ? "bottom-12" : "top-12"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setRowMenuConvId(null);
                            void handleTogglePinOrMute(conv, {
                              pinned: !myEntry?.pinned,
                            });
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left hover:bg-surface-container-highest"
                        >
                          {myEntry?.pinned ? (
                            <PinOff className="h-3.5 w-3.5" />
                          ) : (
                            <Pin className="h-3.5 w-3.5" />
                          )}
                          <span>{myEntry?.pinned ? "Unpin" : "Pin"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRowMenuConvId(null);
                            void handleTogglePinOrMute(conv, {
                              muted: !myEntry?.muted,
                            });
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left hover:bg-surface-container-highest"
                        >
                          {myEntry?.muted ? (
                            <Bell className="h-3.5 w-3.5" />
                          ) : (
                            <BellOff className="h-3.5 w-3.5" />
                          )}
                          <span>{myEntry?.muted ? "Unmute" : "Mute"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRowMenuConvId(null);
                            void handleTogglePinOrMute(conv, {
                              archived: !conv.isArchived,
                            });
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left hover:bg-surface-container-highest"
                        >
                          {conv.isArchived ? (
                            <ArchiveRestore className="h-3.5 w-3.5" />
                          ) : (
                            <Archive className="h-3.5 w-3.5" />
                          )}
                          <span>{conv.isArchived ? "Unarchive Chat" : "Archive Chat"}</span>
                        </button>
                        {conv.unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setRowMenuConvId(null);
                              void markConversationRead(conv.id);
                            }}
                            className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left hover:bg-surface-container-highest"
                          >
                            <CheckCheck className="h-3.5 w-3.5" />
                            <span>Mark as Read</span>
                          </button>
                        )}
                        {conv.type === "direct" && peer && (
                          <button
                            type="button"
                            onClick={() => {
                              setRowMenuConvId(null);
                              void handleBlockOrUnblockPeer(
                                peer.userId,
                                !conv.isBlockedByMe
                              );
                            }}
                            className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-error hover:bg-surface-container-highest"
                          >
                            <Ban className="h-3.5 w-3.5" />
                            <span>
                              {conv.isBlockedByMe ? "Unblock User" : "Block User"}
                            </span>
                          </button>
                        )}
                        {conv.type === "group" && !conv.isWorkspaceChannel && (
                          <button
                            type="button"
                            onClick={() => {
                              setRowMenuConvId(null);
                              void handleLeaveGroupRow(conv);
                            }}
                            className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-error hover:bg-surface-container-highest"
                          >
                            <LogOut className="h-3.5 w-3.5" />
                            <span>Leave Group</span>
                          </button>
                        )}
                        {!conv.isWorkspaceChannel &&
                          (conv.type === "direct" || myEntry?.role === "admin") && (
                            <button
                              type="button"
                              onClick={() => {
                                setRowMenuConvId(null);
                                void handleDeleteConversationRow(conv);
                              }}
                              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-error hover:bg-surface-container-highest"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Delete Chat</span>
                            </button>
                          )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* RIGHT THREAD PANE */}
      <section
        className={`relative flex min-w-0 flex-1 flex-col bg-stitch-surface ${
          mobileShowThread ? "flex" : "hidden lg:flex"
        }`}
      >
        {!selectedConversation ? (
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
            {mobileShowThread && (
              <div className="mb-4 flex w-full justify-start lg:hidden">
                <button
                  type="button"
                  onClick={() => {
                    setMobileShowThread(false);
                    router.replace("/dashboard/messages", { scroll: false });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Back to Chats</span>
                </button>
              </div>
            )}
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-3xl border border-stitch-primary/30 bg-primary-container/60 text-on-primary-container shadow-lg">
              <MessagesSquare className="h-8 w-8" />
            </div>
            <h2 className="text-xl font-bold text-on-surface">Manageo Messages & Meet</h2>
            <p className="mt-2 max-w-md text-sm text-on-surface-variant">
              Send verified chat requests, record voice notes, launch P2P audio/video calls, and host professional meetings.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setUserSearch("");
                  setDmModalOpen(true);
                }}
                className="inline-flex items-center gap-2 rounded-2xl bg-stitch-primary px-4 py-2.5 text-sm font-semibold text-on-primary transition hover:opacity-90"
              >
                <MessageSquarePlus className="h-4 w-4" />
                <span>Send Chat Request</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setUserSearch("");
                  setSelectedMemberIds([]);
                  setGroupModalOpen(true);
                }}
                className="inline-flex items-center gap-2 rounded-2xl border border-outline-variant bg-surface-container px-4 py-2.5 text-sm font-semibold text-on-surface transition hover:bg-surface-container-high"
              >
                <Users className="h-4 w-4" />
                <span>Create Group</span>
              </button>

              <button
                type="button"
                onClick={() => openMeetLauncher({ category: "professional" })}
                className="inline-flex items-center gap-2 rounded-2xl border border-outline-variant bg-surface-container px-4 py-2.5 text-sm font-semibold text-on-surface transition hover:bg-surface-container-high"
              >
                <Video className="h-4 w-4 text-stitch-primary" />
                <span>Meet & Link</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Clean Conversation Header: Audio Call, Video Call, Three-Dot Menu ONLY */}
            <header className="relative z-40 flex min-h-[60px] shrink-0 items-center justify-between gap-3 border-b border-outline-variant/40 bg-surface-container-low/90 px-3 sm:px-4 pt-[calc(0.625rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] pb-2.5 md:py-3 backdrop-blur-sm">
              <div className="flex min-w-0 items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setMobileShowThread(false);
                    router.replace("/dashboard/messages", { scroll: false });
                  }}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-on-surface hover:bg-surface-container lg:hidden"
                  aria-label="Back to conversations"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>

                <CommAvatar
                  name={selectedConversation.name}
                  userId={directPeer?.userId || selectedConversation.id}
                  avatarUrl={directPeer?.avatarUrl}
                  isGroup={selectedConversation.type === "group"}
                  online={directPeerOnline}
                  size="md"
                />

                <div className="min-w-0">
                  <h2
                    translate="no"
                    className="notranslate truncate text-sm font-semibold leading-tight text-on-surface md:text-base"
                  >
                    {selectedConversation.name}
                  </h2>
                  <div className="mt-0.5 flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden text-xs text-on-surface-variant">
                    <span className="truncate">
                      {selectedConversation.isBlockedByMe ? (
                        <span className="text-error">Blocked by you</span>
                      ) : selectedConversation.isBlockedByPeer ? (
                        <span className="text-error">Messaging unavailable</span>
                      ) : activeTypingNames.length > 0 ? (
                        <span className="font-medium text-stitch-primary">
                          {activeTypingNames.join(", ")} typing…
                        </span>
                      ) : isDirectPending ? (
                        <span className="text-amber-500">Message Request</span>
                      ) : selectedConversation.type === "group" ? (
                        `${selectedConversation.participants.length} members`
                      ) : directPeerOnline ? (
                        <span className="text-emerald-500 font-medium">Online</span>
                      ) : (
                        "Offline"
                      )}
                    </span>
                    {selectedConversation.isEncrypted && (
                      <span
                        title={
                          e2eeFingerprint
                            ? `End-to-End Encrypted · Safety Code: ${e2eeFingerprint}`
                            : "End-to-End Encrypted"
                        }
                        className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-emerald-500"
                      >
                        <Lock className="h-2.5 w-2.5" />
                        <span>E2EE</span>
                      </span>
                    )}
                    {Boolean(selectedConversation.disappearingSeconds) && (
                      <span
                        title="Auto-deleting disappearing messages"
                        className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-500"
                      >
                        <Timer className="h-2.5 w-2.5" />
                        <span>
                          {selectedConversation.disappearingSeconds === 86400
                            ? "24h"
                            : "7d"}
                        </span>
                      </span>
                    )}
                    {selectedConversation.isWorkspaceChannel && (
                      <span className="hidden shrink-0 items-center gap-0.5 rounded-full bg-primary-container px-1.5 py-0.5 text-[10px] font-semibold leading-none text-on-primary-container sm:inline-flex">
                        <Building2 className="h-2.5 w-2.5" />
                        <span className="max-w-[80px] truncate">
                          {selectedConversation.workspaceName || "Team"}
                        </span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void startConversationCall(selectedConversation.id, "audio", {
                      callCategory: selectedConversation.isWorkspaceChannel
                        ? "professional"
                        : "direct",
                      workspaceId: selectedConversation.workspaceId,
                    })
                  }
                  disabled={
                    Boolean(activeCall) ||
                    isJoiningCall ||
                    callsLockedForPending ||
                    isBlocked ||
                    callsRestrictedByGroup
                  }
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-outline-variant/60 bg-surface-container text-on-surface transition hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-40"
                  title={
                    callsRestrictedByGroup
                      ? "You don't have permission to start calls in this group"
                      : callsLockedForPending
                        ? "Accept message request first to enable calling"
                        : "Start Audio Call"
                  }
                  aria-label="Start Audio Call"
                >
                  <Phone className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void startConversationCall(selectedConversation.id, "video", {
                      callCategory: selectedConversation.isWorkspaceChannel
                        ? "professional"
                        : "direct",
                      workspaceId: selectedConversation.workspaceId,
                    })
                  }
                  disabled={
                    Boolean(activeCall) ||
                    isJoiningCall ||
                    callsLockedForPending ||
                    isBlocked ||
                    callsRestrictedByGroup
                  }
                  className="flex h-9 items-center gap-1.5 rounded-xl bg-stitch-primary px-3 text-xs font-semibold text-on-primary transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                  title={
                    callsRestrictedByGroup
                      ? "You don't have permission to start calls in this group"
                      : callsLockedForPending
                        ? "Accept message request first to enable calling"
                        : "Start Video Call"
                  }
                >
                  {isJoiningCall ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Video className="h-4 w-4" />
                  )}
                  <span className="hidden sm:inline">Video</span>
                </button>

                {/* Three-Dot Menu */}
                <div ref={headerMenuRef} className="relative">
                  <button
                    ref={headerMoreBtnRef}
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={headerMenuOpen}
                    aria-label="Conversation options"
                    onClick={() => setHeaderMenuOpen((v) => !v)}
                    className="flex h-9 w-9 items-center justify-center rounded-xl border border-outline-variant/60 bg-surface-container text-on-surface transition hover:bg-surface-container-high"
                  >
                    <MoreVertical className="h-4 w-4" />
                  </button>
                  {quickEmojiAnchor === "header" && (
                    <EmojiPickerPopover
                      position="bottom"
                      align="right"
                      anchorRef={headerMoreBtnRef}
                      onSelect={(emoji) => void handleSaveQuickEmojiOnly(emoji)}
                      onClose={() => setQuickEmojiAnchor(null)}
                    />
                  )}

                  {headerMenuOpen && (
                    <div
                      role="menu"
                      className="absolute right-0 top-11 z-50 w-[min(88vw,272px)] max-h-[min(76dvh,calc(100dvh-132px))] overflow-y-auto overscroll-contain rounded-2xl border border-outline-variant/60 bg-surface-container-high/98 p-1.5 text-xs text-on-surface shadow-2xl ring-1 ring-outline-variant/40 backdrop-blur-xl"
                    >
                      {/* Top 3-Column Quick Actions Bar */}
                      <div className="mb-1 grid grid-cols-3 gap-1 rounded-xl bg-surface-container/80 p-1">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setHeaderMenuOpen(false);
                            void handleTogglePinOrMute(selectedConversation, {
                              pinned: !myParticipant?.pinned,
                            });
                          }}
                          className={`flex flex-col items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 text-[10px] font-semibold transition ${
                            myParticipant?.pinned
                              ? "bg-primary-container/60 text-on-primary-container"
                              : "text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
                          }`}
                        >
                          {myParticipant?.pinned ? (
                            <PinOff className="h-3.5 w-3.5" />
                          ) : (
                            <Pin className="h-3.5 w-3.5" />
                          )}
                          <span>{myParticipant?.pinned ? "Unpin" : "Pin"}</span>
                        </button>

                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setHeaderMenuOpen(false);
                            void handleTogglePinOrMute(selectedConversation, {
                              muted: !myParticipant?.muted,
                            });
                          }}
                          className={`flex flex-col items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 text-[10px] font-semibold transition ${
                            myParticipant?.muted
                              ? "bg-primary-container/60 text-on-primary-container"
                              : "text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
                          }`}
                        >
                          {myParticipant?.muted ? (
                            <Bell className="h-3.5 w-3.5" />
                          ) : (
                            <BellOff className="h-3.5 w-3.5" />
                          )}
                          <span>{myParticipant?.muted ? "Unmute" : "Mute"}</span>
                        </button>

                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setHeaderMenuOpen(false);
                            void handleTogglePinOrMute(selectedConversation, {
                              archived: !selectedConversation.isArchived,
                            });
                          }}
                          className={`flex flex-col items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 text-[10px] font-semibold transition ${
                            selectedConversation.isArchived
                              ? "bg-primary-container/60 text-on-primary-container"
                              : "text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
                          }`}
                        >
                          {selectedConversation.isArchived ? (
                            <ArchiveRestore className="h-3.5 w-3.5" />
                          ) : (
                            <Archive className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {selectedConversation.isArchived ? "Unarchive" : "Archive"}
                          </span>
                        </button>
                      </div>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          setThreadSearchOpen(true);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium hover:bg-surface-container-highest"
                      >
                        <Search className="h-4 w-4 text-on-surface-variant" />
                        <span>Search Messages</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          setPinnedDrawerOpen(false);
                          setMediaDrawerOpen(true);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium hover:bg-surface-container-highest"
                      >
                        <FolderOpen className="h-4 w-4 text-on-surface-variant" />
                        <span>Shared Media, Voice & Files</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          setMediaDrawerOpen(false);
                          setPinnedDrawerOpen(true);
                        }}
                        className="flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium hover:bg-surface-container-highest"
                      >
                        <span className="flex items-center gap-2.5">
                          <Pin className="h-4 w-4 text-on-surface-variant" />
                          <span>Pinned Messages</span>
                        </span>
                        {pinnedMessages.length > 0 && (
                          <span className="rounded-full bg-primary-container px-1.5 py-0.5 text-[10px] font-bold text-on-primary-container">
                            {pinnedMessages.length}
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        disabled={
                          callsLockedForPending || isBlocked || callsRestrictedByGroup
                        }
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          openMeetLauncher({
                            category: "professional",
                            targetConversation: selectedConversation,
                          });
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium hover:bg-surface-container-highest disabled:opacity-40"
                      >
                        <Briefcase className="h-4 w-4 text-stitch-primary" />
                        <span>Start Professional Meeting</span>
                      </button>

                      <div className="my-1 border-t border-outline-variant/40" />

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          openThemeCustomizer(selectedConversation);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium hover:bg-surface-container-highest"
                      >
                        <Palette className="h-4 w-4 text-stitch-primary" />
                        <span>Chat Theme & Wallpaper</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          setQuickEmojiAnchor("header");
                        }}
                        className="flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium hover:bg-surface-container-highest"
                      >
                        <span className="flex items-center gap-2.5">
                          <Smile className="h-4 w-4 text-stitch-primary" />
                          <span>Change Quick Emoji</span>
                        </span>
                        <span translate="no" className="notranslate text-base leading-none">
                          {activeThemeSpec.quickEmoji}
                        </span>
                      </button>

                      {/* Disappearing Messages Quick Selector */}
                      <div className="rounded-xl px-3 py-1.5">
                        <div className="mb-1 flex items-center gap-2 text-[11px] font-semibold text-on-surface-variant">
                          <Timer className="h-3.5 w-3.5" />
                          <span>Disappearing Messages</span>
                        </div>
                        <div className="grid grid-cols-3 gap-1 rounded-lg bg-surface-container p-0.5 text-[10px] font-semibold">
                          {(
                            [
                              { val: 0, label: "Off" },
                              { val: 86400, label: "24h" },
                              { val: 604800, label: "7d" },
                            ] as const
                          ).map((opt) => {
                            const active =
                              (selectedConversation.disappearingSeconds || 0) === opt.val;
                            return (
                              <button
                                key={opt.val}
                                type="button"
                                onClick={() => {
                                  setHeaderMenuOpen(false);
                                  void handleUpdateConversationPrivacy(
                                    selectedConversation.id,
                                    { disappearingSeconds: opt.val }
                                  );
                                }}
                                className={`rounded-md py-1 transition ${
                                  active
                                    ? "bg-stitch-primary text-on-primary"
                                    : "text-on-surface-variant hover:text-on-surface"
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {selectedConversation.type === "direct" && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setHeaderMenuOpen(false);
                            void handleUpdateConversationPrivacy(
                              selectedConversation.id,
                              { isEncrypted: !selectedConversation.isEncrypted }
                            );
                          }}
                          className="flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium hover:bg-surface-container-highest"
                        >
                          <span className="flex items-center gap-2.5">
                            <Lock
                              className={`h-4 w-4 ${
                                selectedConversation.isEncrypted
                                  ? "text-emerald-500"
                                  : "text-on-surface-variant"
                              }`}
                            />
                            <span>
                              {selectedConversation.isEncrypted
                                ? "Disable E2EE Secret Chat"
                                : "Enable E2EE Secret Chat"}
                            </span>
                          </span>
                        </button>
                      )}

                      {selectedConversation.type === "group" ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setHeaderMenuOpen(false);
                            setEditGroupName(selectedConversation.name);
                            setEditGroupDesc(selectedConversation.description || "");
                            setPermMemberSearch({});
                            setUserSearch("");
                            setAddMemberSearch("");
                            setGroupInfoOpen(true);
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium hover:bg-surface-container-highest"
                        >
                          <Info className="h-4 w-4 text-on-surface-variant" />
                          <span>Group Info & Permissions</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setHeaderMenuOpen(false);
                            setContactInfoOpen(true);
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium hover:bg-surface-container-highest"
                        >
                          <Info className="h-4 w-4 text-on-surface-variant" />
                          <span>Contact Info</span>
                        </button>
                      )}

                      <div className="my-1 border-t border-outline-variant/40" />

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          setClearChatOpen(true);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium text-on-surface hover:bg-surface-container-highest"
                      >
                        <Eraser className="h-4 w-4 text-on-surface-variant" />
                        <span>Clear Chat for Me</span>
                      </button>

                      {selectedConversation.type === "direct" && directPeer && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setHeaderMenuOpen(false);
                            void handleBlockOrUnblockPeer(
                              directPeer.userId,
                              !selectedConversation.isBlockedByMe
                            );
                          }}
                          className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-1.5 text-left font-medium hover:bg-surface-container-highest ${
                            selectedConversation.isBlockedByMe
                              ? "text-emerald-500"
                              : "text-error"
                          }`}
                        >
                          {selectedConversation.isBlockedByMe ? (
                            <ShieldOff className="h-4 w-4" />
                          ) : (
                            <Ban className="h-4 w-4" />
                          )}
                          <span>
                            {selectedConversation.isBlockedByMe
                              ? "Unblock User"
                              : "Block User"}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </header>

            {/* Sticky Pinned Message Banner */}
            {pinnedMessages.length > 0 && (() => {
              const safeIdx = pinnedActiveIdx % pinnedMessages.length;
              const activePinned = pinnedMessages[safeIdx];
              const previewText =
                activePinned.content ||
                activePinned.attachments[0]?.originalFilename ||
                "Attachment";

              return (
                <div className="z-20 flex items-center justify-between gap-2 border-b border-outline-variant/40 bg-surface-container-low/95 px-4 py-2 text-xs backdrop-blur-sm">
                  <button
                    type="button"
                    onClick={() => {
                      scrollToMessageId(activePinned.id);
                      setPinnedActiveIdx((idx) => (idx + 1) % pinnedMessages.length);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left transition hover:opacity-85"
                    title="Click to jump to pinned message"
                  >
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-primary-container/70 text-stitch-primary">
                      <Pin className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded-full bg-primary-container px-1.5 py-0.5 text-[10px] font-bold text-on-primary-container">
                          Pinned
                        </span>
                        <span className="text-[10px] font-semibold text-on-surface-variant">
                          {safeIdx + 1} of {pinnedMessages.length}
                        </span>
                        <span
                          translate="no"
                          className="notranslate truncate text-[11px] font-semibold text-stitch-primary"
                        >
                          · {activePinned.senderName}
                        </span>
                      </div>
                      <p
                        translate="no"
                        className="notranslate truncate text-xs text-on-surface"
                      >
                        {previewText}
                      </p>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setMediaDrawerOpen(false);
                        setPinnedDrawerOpen(true);
                      }}
                      className="rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1 text-[11px] font-semibold text-on-surface transition hover:bg-surface-container-high"
                    >
                      View all
                    </button>
                    {canPinMessages && (
                      <button
                        type="button"
                        onClick={() => void handleTogglePinMessage(activePinned)}
                        className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-2 py-1 text-[11px] font-medium text-on-surface-variant transition hover:bg-surface-container-high hover:text-on-surface"
                        title="Unpin message"
                      >
                        <PinOff className="h-3 w-3" />
                        <span className="hidden sm:inline">Unpin</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Inline In-Thread Search Bar */}
            {threadSearchOpen && (
              <div className="z-20 border-b border-outline-variant/40 bg-surface-container-low px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-on-surface-variant" />
                    <input
                      type="search"
                      autoFocus
                      value={threadSearchQuery}
                      onChange={(e) => setThreadSearchQuery(e.target.value)}
                      placeholder="Search messages or filenames in this conversation..."
                      className="w-full rounded-xl border border-outline-variant/60 bg-surface-container py-1.5 pl-8 pr-3 text-[16px] sm:text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setThreadSearchOpen(false);
                      setThreadSearchQuery("");
                      setThreadSearchResults([]);
                    }}
                    className="rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-container-high"
                  >
                    Close
                  </button>
                </div>

                {threadSearchQuery.trim() && (
                  <div className="mt-2 max-h-44 space-y-1 overflow-y-auto">
                    {threadSearching ? (
                      <div className="flex items-center gap-2 py-2 text-xs text-on-surface-variant">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Searching thread...</span>
                      </div>
                    ) : threadSearchResults.length === 0 ? (
                      <p className="py-1.5 text-xs text-on-surface-variant">
                        No matching messages found.
                      </p>
                    ) : (
                      threadSearchResults.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => scrollToMessageId(m.id)}
                          className="flex w-full items-center justify-between gap-2 rounded-xl bg-surface-container px-3 py-1.5 text-left text-xs hover:bg-surface-container-high"
                        >
                          <div translate="no" className="notranslate min-w-0 flex-1">
                            <span className="font-semibold text-stitch-primary">
                              {m.senderName}:{" "}
                            </span>
                            <span className="truncate text-on-surface">
                              {m.content ||
                                m.attachments[0]?.originalFilename ||
                                "Attachment"}
                            </span>
                          </div>
                          <span
                            suppressHydrationWarning
                            className="shrink-0 text-[10px] text-on-surface-variant"
                          >
                            {formatDayLabel(m.createdAt)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Incoming Request Banner */}
            {isIncomingRequest && !isBlocked && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs">
                <div>
                  <p className="font-bold text-on-surface">
                    {selectedConversation.name} wants to message you
                  </p>
                  <p className="text-on-surface-variant">
                    Accept to reply freely and enable audio/video calls, or decline/block.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void handleRespondToRequest(selectedConversation.id, "accept")
                    }
                    className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-1.5 font-semibold text-white hover:bg-emerald-500"
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    <span>Accept</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleRespondToRequest(selectedConversation.id, "decline")
                    }
                    className="rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 font-semibold text-on-surface hover:bg-surface-container-high"
                  >
                    Decline
                  </button>
                  {directPeer && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleBlockOrUnblockPeer(directPeer.userId, true)
                      }
                      className="rounded-xl bg-error px-3 py-1.5 font-semibold text-on-error"
                    >
                      Block
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Active Ongoing Call Join Banner (1-click Join) */}
            {selectedConversation.activeCall &&
              activeCall?.callId !== selectedConversation.activeCall.callId && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-500/15 px-4 py-2 text-xs">
                  <div className="flex items-center gap-2 text-on-surface">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
                    <span className="font-semibold">
                      Ongoing {selectedConversation.activeCall.mode} call (
                      {selectedConversation.activeCall.participants.length} joined)
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        if (typeof navigator !== "undefined" && navigator.clipboard) {
                          void navigator.clipboard.writeText(
                            `${window.location.origin}/dashboard/messages/meet/${selectedConversation.activeCall!.roomCode}`
                          );
                          setCopiedMeetBanner(true);
                          window.setTimeout(() => setCopiedMeetBanner(false), 1800);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-outline-variant/60 bg-surface-container px-2.5 py-1 font-medium text-on-surface"
                    >
                      {copiedMeetBanner ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedMeetBanner ? "Copied" : "Copy link"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isJoiningCall}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        void joinCallRoomById(selectedConversation.activeCall!.callId);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {isJoiningCall ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span>Joining...</span>
                        </>
                      ) : (
                        <span>Join Call</span>
                      )}
                    </button>
                  </div>
                </div>
              )}

            {/* Message Thread with Theme Wallpaper & Auto Scroll-to-Top Pagination */}
            <div
              style={
                activeThemeSpec.bgGradient
                  ? { backgroundImage: activeThemeSpec.bgGradient }
                  : undefined
              }
              className="relative flex min-h-0 flex-1 overflow-hidden"
            >
              {(activeThemeSpec.bgImagePublicId || activeThemeSpec.bgImageUrl) && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 overflow-hidden"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={buildAssetProxyUrl(
                      activeThemeSpec.bgImagePublicId,
                      activeThemeSpec.bgImageUrl,
                      { resourceType: "image" }
                    )}
                    alt=""
                    style={{
                      opacity: activeThemeSpec.bgOpacity,
                      filter:
                        activeThemeSpec.bgBlur > 0
                          ? `blur(${activeThemeSpec.bgBlur}px)`
                          : undefined,
                      transform:
                        activeThemeSpec.bgBlur > 0 ? "scale(1.06)" : undefined,
                    }}
                    className={`h-full w-full transition-[opacity,filter] duration-200 ${
                      activeThemeSpec.bgFit === "contain" ? "object-contain" : "object-cover"
                    } ${
                      activeThemeSpec.bgPosition === "top"
                        ? "object-top"
                        : activeThemeSpec.bgPosition === "bottom"
                          ? "object-bottom"
                          : "object-center"
                    }`}
                  />
                  <div className="absolute inset-0 bg-surface/35" />
                </div>
              )}
              {activeThemeSpec.bgPattern !== "none" && (
                <svg
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 h-full w-full text-on-surface opacity-[0.04]"
                >
                  <defs>
                    {activeThemeSpec.bgPattern === "grid" ? (
                      <pattern
                        id="comm-chat-wallpaper-grid"
                        width="32"
                        height="32"
                        patternUnits="userSpaceOnUse"
                      >
                        <path
                          d="M 32 0 L 0 0 0 32"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1"
                        />
                      </pattern>
                    ) : (
                      <pattern
                        id="comm-chat-wallpaper"
                        width="40"
                        height="40"
                        patternUnits="userSpaceOnUse"
                      >
                        <circle cx="8" cy="8" r="1.5" fill="currentColor" />
                        <circle cx="28" cy="28" r="1.5" fill="currentColor" />
                        <path
                          d="M27 7l3 3-3 3-3-3z"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1"
                        />
                        <path
                          d="M8 26v4M6 28h4"
                          stroke="currentColor"
                          strokeWidth="1"
                          strokeLinecap="round"
                        />
                      </pattern>
                    )}
                  </defs>
                  <rect
                    width="100%"
                    height="100%"
                    fill={
                      activeThemeSpec.bgPattern === "grid"
                        ? "url(#comm-chat-wallpaper-grid)"
                        : "url(#comm-chat-wallpaper)"
                    }
                  />
                </svg>
              )}

              <div
                ref={scrollContainerRef}
                translate="no"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  if (Date.now() <= keyboardPinUntilRef.current) {
                    el.scrollTop = el.scrollHeight;
                    isNearBottomRef.current = true;
                    setShowScrollToBottom(false);
                    return;
                  }
                  const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
                  isNearBottomRef.current = distFromBottom < 140;
                  setShowScrollToBottom(distFromBottom > 360);
                  if (
                    initialScrollDoneRef.current &&
                    pendingInitialScrollConvRef.current === null &&
                    el.scrollTop < 100 &&
                    el.scrollHeight > el.clientHeight + 80 &&
                    hasMoreMessages &&
                    !loadingOlder &&
                    !loadingOlderLockRef.current
                  ) {
                    void handleLoadOlderMessages();
                  }
                }}
                className="notranslate relative z-10 flex-1 overflow-x-hidden overflow-y-auto px-3 py-4 sm:px-4"
              >
                <div ref={messagesContentRef}>
                {hasMoreMessages && (
                  <div className="mb-3 flex justify-center">
                    <button
                      type="button"
                      onClick={() => void handleLoadOlderMessages()}
                      disabled={loadingOlder}
                      className="rounded-full border border-outline-variant/60 bg-surface-container px-4 py-1.5 text-xs font-medium text-on-surface transition hover:bg-surface-container-high disabled:opacity-50"
                    >
                      {loadingOlder ? "Loading older messages..." : "Load older messages"}
                    </button>
                  </div>
                )}

                {loadingMessages ? (
                  <div className="flex flex-1 items-center justify-center py-12 text-on-surface-variant">
                    <Loader2 className="h-6 w-6 animate-spin" />
                  </div>
                ) : messages.length === 0 ? (
                  <div className="py-16 text-center text-xs text-on-surface-variant">
                    {isDirectPending && !isIncomingRequest
                      ? "Send 1 intro request message to connect with this person."
                      : "Say hello to start this conversation!"}
                  </div>
                ) : (
                  messages.map((msg, idx) => {
                    const prevMsg = idx > 0 ? messages[idx - 1] : null;
                    const showDay =
                      !prevMsg ||
                      formatDayLabel(prevMsg.createdAt) !== formatDayLabel(msg.createdAt);
                    const isFirstInGroup =
                      showDay ||
                      !prevMsg ||
                      prevMsg.type === "system" ||
                      prevMsg.type === "call" ||
                      prevMsg.senderId !== msg.senderId;
                    const isMine = msg.senderId === currentUser.id;
                    const otherParticipantsCount = Math.max(
                      1,
                      selectedConversation.participants.length - 1
                    );

                    return (
                      <MemoMessageBubble
                        key={msg.id}
                        msg={msg}
                        decryptedText={decryptedContentMap[msg.id]}
                        seenByPeers={lastSeenMessageByPeer.get(msg.id) || []}
                        themeAccentColor={activeThemeSpec.accentColor}
                        showDay={showDay}
                        isMine={isMine}
                        isGroup={selectedConversation.type === "group"}
                        isFirstInGroup={isFirstInGroup}
                        currentUserId={currentUser.id}
                        otherParticipantsCount={otherParticipantsCount}
                        menuVisible={activeBubbleMenuId === msg.id}
                        reactionPickerOpen={openReactionMsgId === msg.id}
                        isJoiningCall={isJoiningCall}
                        isHighlighted={highlightedMsgId === msg.id}
                        canPin={canPinMessages}
                        activeCallId={selectedConversation.activeCall?.callId || null}
                        onToggleBubbleMenu={handleToggleBubbleMenu}
                        onOpenPreview={handleOpenPreview}
                        onOpenViewOnce={handleOpenViewOnce}
                        onReply={handleReplyMsg}
                        onToggleReactionPicker={handleToggleReactionPicker}
                        onToggleReaction={handleToggleReaction}
                        onTogglePin={handleTogglePinMessage}
                        onEdit={handleEditMsg}
                        onDelete={handleDeleteMsg}
                        onJoinCall={handleJoinCallMemo}
                        onJumpToMessage={scrollToMessageId}
                      />
                    );
                  })
                )}
                <div ref={threadEndRef} />
                </div>
              </div>

              {showScrollToBottom && !loadingMessages && (
                <button
                  type="button"
                  onClick={() => {
                    const container = scrollContainerRef.current;
                    if (container) {
                      container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
                    } else {
                      threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
                    }
                    setShowScrollToBottom(false);
                  }}
                  aria-label="Scroll to latest messages"
                  title="Jump to latest message"
                  className="absolute bottom-4 right-4 z-20 flex h-10 w-10 items-center justify-center rounded-full border border-outline-variant/60 bg-surface-container-high/95 text-on-surface shadow-lg backdrop-blur-md transition hover:bg-surface-container-highest"
                >
                  <ChevronDown className="h-5 w-5 text-stitch-primary" />
                </button>
              )}

              {/* Shared Media, Voice & Files Slide-Over Drawer */}
              {mediaDrawerOpen && (
                <aside className="absolute inset-y-0 right-0 z-30 flex w-[min(92vw,340px)] flex-col border-l border-outline-variant/60 bg-surface-container-low shadow-2xl">
                  <div className="flex items-center justify-between border-b border-outline-variant/40 px-4 py-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-on-surface">
                      Shared Media, Voice & Files
                    </h3>
                    <button
                      type="button"
                      onClick={() => setMediaDrawerOpen(false)}
                      className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container-high"
                      aria-label="Close shared media drawer"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-1 border-b border-outline-variant/40 bg-surface-container p-1.5">
                    {(
                      [
                        {
                          id: "photos",
                          label: `Photos (${mediaDrawerBuckets.photos.length})`,
                        },
                        {
                          id: "voice",
                          label: `Voice (${mediaDrawerBuckets.voice.length})`,
                        },
                        {
                          id: "files",
                          label: `Files (${mediaDrawerBuckets.files.length})`,
                        },
                      ] as Array<{ id: typeof mediaDrawerTab; label: string }>
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setMediaDrawerTab(t.id)}
                        className={`rounded-lg py-1.5 text-[11px] font-semibold transition ${
                          mediaDrawerTab === t.id
                            ? "bg-stitch-primary text-on-primary"
                            : "text-on-surface-variant hover:text-on-surface"
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex-1 overflow-y-auto p-3">
                    {loadingMediaDrawer ? (
                      <div className="flex justify-center py-10 text-on-surface-variant">
                        <Loader2 className="h-5 w-5 animate-spin" />
                      </div>
                    ) : mediaDrawerTab === "photos" ? (
                      mediaDrawerBuckets.photos.length === 0 ? (
                        <p className="py-10 text-center text-xs text-on-surface-variant">
                          No shared photos yet.
                        </p>
                      ) : (
                        <div className="grid grid-cols-3 gap-1.5">
                          {mediaDrawerBuckets.photos.map((item, idx) => {
                            const gallery = mediaDrawerBuckets.photos.map((p) => ({
                              title: p.att.originalFilename || "Photo",
                              url: p.proxyUrl,
                              fallbackUrl: p.att.url,
                              originalFilename: p.att.originalFilename,
                              resourceType: p.att.resourceType,
                            }));
                            return (
                              <button
                                key={`${item.msg.id}-${idx}`}
                                type="button"
                                onClick={() =>
                                  handleOpenPreview(gallery[idx], gallery)
                                }
                                className="aspect-square overflow-hidden rounded-xl bg-surface-container"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={item.proxyUrl}
                                  alt={item.att.originalFilename || "Shared photo"}
                                  className="h-full w-full object-cover object-center"
                                />
                              </button>
                            );
                          })}
                        </div>
                      )
                    ) : mediaDrawerTab === "voice" ? (
                      mediaDrawerBuckets.voice.length === 0 ? (
                        <p className="py-10 text-center text-xs text-on-surface-variant">
                          No shared voice notes yet.
                        </p>
                      ) : (
                        <div className="space-y-2.5">
                          {mediaDrawerBuckets.voice.map((item, idx) => (
                            <div
                              key={`${item.msg.id}-${idx}`}
                              className="rounded-2xl border border-outline-variant/40 bg-surface-container p-2.5"
                            >
                              <div className="mb-1.5 flex items-center justify-between text-[11px] text-on-surface-variant">
                                <span className="font-semibold text-on-surface">
                                  {item.msg.senderName}
                                </span>
                                <span suppressHydrationWarning>
                                  {formatDayLabel(item.msg.createdAt)}
                                </span>
                              </div>
                              <VoiceNotePlayer
                                src={item.proxyUrl}
                                isMine={false}
                                filename={item.att.originalFilename}
                              />
                            </div>
                          ))}
                        </div>
                      )
                    ) : mediaDrawerBuckets.files.length === 0 ? (
                      <p className="py-10 text-center text-xs text-on-surface-variant">
                        No shared files yet.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {mediaDrawerBuckets.files.map((item, idx) => (
                          <button
                            key={`${item.msg.id}-${idx}`}
                            type="button"
                            onClick={() =>
                              handleOpenPreview({
                                title: item.att.originalFilename || "Attachment",
                                url: item.proxyUrl,
                                fallbackUrl: item.att.url,
                                originalFilename: item.att.originalFilename,
                                resourceType: item.att.resourceType,
                              })
                            }
                            className="flex w-full items-center gap-2.5 rounded-2xl border border-outline-variant/40 bg-surface-container p-2.5 text-left text-xs hover:bg-surface-container-high"
                          >
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary-container/60 text-on-primary-container">
                              <FileText className="h-4 w-4" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-semibold text-on-surface">
                                {item.att.originalFilename || "Document"}
                              </p>
                              <p
                                suppressHydrationWarning
                                className="text-[10px] text-on-surface-variant"
                              >
                                {item.msg.senderName} ·{" "}
                                {formatDayLabel(item.msg.createdAt)}
                              </p>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </aside>
              )}

              {/* Pinned Messages Slide-Over Drawer */}
              {pinnedDrawerOpen && (
                <aside className="absolute inset-y-0 right-0 z-30 flex w-[min(92vw,340px)] flex-col border-l border-outline-variant/60 bg-surface-container-low shadow-2xl">
                  <div className="flex items-center justify-between border-b border-outline-variant/40 px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Pin className="h-4 w-4 text-stitch-primary" />
                      <h3 className="text-xs font-bold uppercase tracking-wider text-on-surface">
                        Pinned Messages ({pinnedMessages.length})
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPinnedDrawerOpen(false)}
                      className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container-high"
                      aria-label="Close pinned messages drawer"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto p-3">
                    {pinnedMessages.length === 0 ? (
                      <p className="py-10 text-center text-xs text-on-surface-variant">
                        No pinned messages in this conversation.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {pinnedMessages.map((pm) => {
                          const previewText =
                            pm.content ||
                            pm.attachments[0]?.originalFilename ||
                            "Attachment";
                          return (
                            <div
                              key={pm.id}
                              className="rounded-2xl border border-outline-variant/40 bg-surface-container p-3 text-xs"
                            >
                              <div className="mb-1 flex items-center justify-between gap-2">
                                <span className="truncate font-semibold text-stitch-primary">
                                  {pm.senderName}
                                </span>
                                <span
                                  suppressHydrationWarning
                                  className="shrink-0 text-[10px] text-on-surface-variant"
                                >
                                  {formatDayLabel(pm.createdAt)} ·{" "}
                                  {formatMessageTime(pm.createdAt)}
                                </span>
                              </div>
                              <p className="line-clamp-3 whitespace-pre-wrap break-words text-on-surface">
                                {previewText}
                              </p>
                              <div className="mt-2.5 flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    scrollToMessageId(pm.id);
                                    if (typeof window !== "undefined" && window.innerWidth < 768) {
                                      setPinnedDrawerOpen(false);
                                    }
                                  }}
                                  className="rounded-xl bg-stitch-primary px-2.5 py-1 text-[11px] font-semibold text-on-primary transition hover:opacity-90"
                                >
                                  Jump
                                </button>
                                {canPinMessages && (
                                  <button
                                    type="button"
                                    onClick={() => void handleTogglePinMessage(pm)}
                                    className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container-high px-2.5 py-1 text-[11px] font-medium text-on-surface hover:bg-surface-container-highest"
                                  >
                                    <PinOff className="h-3 w-3" />
                                    <span>Unpin</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </aside>
              )}
            </div>

            {/* Reply / Edit Strip */}
            {(replyTarget || editingMessage) && (
              <div className="flex items-center justify-between gap-2 border-t border-outline-variant/40 bg-surface-container px-4 py-2 text-xs">
                <div className="min-w-0">
                  <p className="font-semibold text-stitch-primary">
                    {editingMessage
                      ? "Editing message"
                      : `Replying to ${replyTarget?.senderName}`}
                  </p>
                  <p
                    translate="no"
                    className="notranslate truncate text-on-surface-variant"
                  >
                    {editingMessage?.content || replyTarget?.content || "Attachment"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setReplyTarget(null);
                    setEditingMessage(null);
                    if (editingMessage) setDraft("");
                  }}
                  className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container-high"
                  aria-label="Cancel reply or edit"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {/* Attachment Upload Tray */}
            {showAttachmentBox && (
              <div className="border-t border-outline-variant/40 bg-surface-container-low px-4 py-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-on-surface">
                    Attach photos, videos or documents (or paste screenshot with Ctrl+V)
                  </span>
                  <div className="flex items-center gap-2">
                    {attachments.some((a) => isImageAsset(a) || isVideoAsset(a)) && (
                      <button
                        type="button"
                        onClick={() => setViewOnceDraft((v) => !v)}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
                          viewOnceDraft
                            ? "border-stitch-primary bg-primary-container text-on-primary-container"
                            : "border-outline-variant/60 bg-surface-container text-on-surface-variant hover:text-on-surface"
                        }`}
                        title="Recipient can open this photo or video only once"
                      >
                        <span>1-Time View</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        attachments.forEach((a) => discardUploadFromCloudinary(a));
                        setShowAttachmentBox(false);
                        setAttachments([]);
                        setViewOnceDraft(false);
                      }}
                      className="text-xs text-on-surface-variant hover:text-on-surface"
                    >
                      Hide
                    </button>
                  </div>
                </div>
                <AttachmentUpload
                  attachments={attachments}
                  onChange={setAttachments}
                  multiple={true}
                  folder="manageo/chat"
                />
              </div>
            )}

            {/* Pasted / Queued Photos & Videos Strip */}
            {!showAttachmentBox && attachments.length > 0 && (
              <div className="space-y-1.5 border-t border-outline-variant/40 bg-surface-container-low px-4 py-2">
                {viewOnceDraft &&
                  attachments.some((a) => isImageAsset(a) || isVideoAsset(a)) && (
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-stitch-primary">
                      <Eye className="h-3.5 w-3.5 shrink-0" />
                      <span>One-time view enabled — recipient can open this only once</span>
                    </div>
                  )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {attachments.map((att, idx) => (
                      <div
                        key={`${att.publicId}-${idx}`}
                        className="relative flex items-center gap-2 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1.5 text-xs"
                      >
                        <span className="max-w-[140px] truncate font-medium">
                          {att.originalFilename || "Media"}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveStagedAttachment(idx)}
                          className="rounded-full p-0.5 text-on-surface-variant hover:bg-surface-container-highest"
                          aria-label="Remove attachment"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Composer or Blocked/Request/Group-Permission Gate */}
            {isBlocked ? (
              <div className="flex items-center justify-between gap-3 border-t border-outline-variant/40 bg-surface-container-low px-4 py-3 text-xs text-on-surface-variant">
                <span>
                  {selectedConversation.isBlockedByMe
                    ? `You blocked ${selectedConversation.name}. Unblock to send messages or call.`
                    : `You cannot reply to this conversation right now.`}
                </span>
                {selectedConversation.isBlockedByMe && directPeer && (
                  <button
                    type="button"
                    onClick={() =>
                      void handleBlockOrUnblockPeer(directPeer.userId, false)
                    }
                    className="shrink-0 rounded-xl bg-stitch-primary px-3 py-1.5 font-semibold text-on-primary"
                  >
                    Unblock
                  </button>
                )}
              </div>
            ) : isIncomingRequest ? (
              <div className="border-t border-outline-variant/40 bg-surface-container-low px-4 py-3 text-center text-xs text-on-surface-variant">
                Accept the message request above to send a reply or start a call.
              </div>
            ) : isOutgoingLimitReached ? (
              <div className="border-t border-outline-variant/40 bg-surface-container-low px-4 py-3 text-center text-xs text-amber-500">
                Request message sent. You can send more messages and call once{" "}
                {selectedConversation.name} accepts.
              </div>
            ) : sendRestrictedByGroup ? (
              <div className="flex items-center justify-center gap-2 border-t border-outline-variant/40 bg-surface-container-low px-4 py-3 text-xs font-medium text-on-surface-variant">
                <Shield className="h-4 w-4 text-stitch-primary" />
                <span>You don&apos;t have permission to send messages in this group</span>
              </div>
            ) : isRecordingVoice ? (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-outline-variant/40 bg-surface-container-low px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5 text-xs">
                  <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-error" />
                  <span className="truncate font-semibold text-on-surface">
                    Recording voice note…
                  </span>
                  <span className="font-mono font-bold text-error tabular-nums">
                    {formatCompactDuration(voiceRecordingSeconds)}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCancelVoiceRecording}
                    className="inline-flex items-center gap-1 rounded-2xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-error" />
                    <span>Cancel</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSendVoiceRecording}
                    className="inline-flex items-center gap-1.5 rounded-2xl bg-stitch-primary px-4 py-2 text-xs font-semibold text-on-primary hover:opacity-90"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>Send <span className="hidden sm:inline">Voice Note</span></span>
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSubmitComposer}
                className="manageo-chat-composer flex shrink-0 items-end gap-2 border-t border-outline-variant/40 bg-surface-container-low px-2.5 sm:px-4 pt-2 pb-[calc(0.5rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] md:py-3"
              >
                <div className="relative flex min-h-[44px] min-w-0 flex-1 items-end gap-1 rounded-[22px] border border-outline-variant/60 bg-surface-container px-1.5 py-[3px] focus-within:border-stitch-primary focus-within:ring-2 focus-within:ring-stitch-primary/20 transition">
                  {composerEmojiOpen && (
                    <EmojiPickerPopover
                      position="top"
                      align="left"
                      anchorRef={composerEmojiBtnRef}
                      onSelect={handleInsertEmojiIntoComposer}
                      onClose={() => setComposerEmojiOpen(false)}
                    />
                  )}
                  {(() => {
                    const collapseMobileTools =
                      draft.trim().length > 0 &&
                      !composerToolsExpanded &&
                      !composerEmojiOpen &&
                      !showAttachmentBox &&
                      attachments.length === 0 &&
                      !editingMessage;
                    return (
                      <>
                        {collapseMobileTools && (
                          <button
                            type="button"
                            onPointerDown={(e) => e.preventDefault()}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setComposerToolsExpanded(true)}
                            className="flex sm:hidden h-9 w-9 shrink-0 items-center justify-center rounded-full text-on-surface-variant transition hover:bg-surface-container-high hover:text-on-surface"
                            title="Show emoji and attachments"
                            aria-label="Show emoji and attachments"
                          >
                            <ChevronRight className="h-4 w-4" />
                          </button>
                        )}
                        <div
                          className={
                            collapseMobileTools
                              ? "hidden sm:flex shrink-0 items-center gap-0.5"
                              : "flex shrink-0 items-center gap-0.5"
                          }
                        >
                          <button
                            ref={composerEmojiBtnRef}
                            type="button"
                            onPointerDown={(e) => e.preventDefault()}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setComposerEmojiOpen((v) => !v)}
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition ${
                              composerEmojiOpen
                                ? "bg-primary-container/70 text-stitch-primary"
                                : "text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
                            }`}
                            title="Insert emoji"
                            aria-label="Choose emoji"
                          >
                            <Smile className="h-4 w-4" />
                          </button>
                          {!editingMessage && (
                            <button
                              type="button"
                              onPointerDown={(e) => e.preventDefault()}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => setShowAttachmentBox((v) => !v)}
                              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition ${
                                showAttachmentBox || attachments.length > 0
                                  ? "bg-primary-container/70 text-stitch-primary"
                                  : "text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
                              }`}
                              title="Attach photos, videos or files"
                              aria-label="Attach files"
                            >
                              {pastingImage ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Paperclip className="h-4 w-4" />
                              )}
                            </button>
                          )}
                        </div>
                      </>
                    );
                  })()}

                  <textarea
                    ref={composerTextareaRef}
                    translate="no"
                    enterKeyHint="send"
                    rows={1}
                    value={draft}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setDraft(nextVal);
                      if (nextVal.trim().length > 0) {
                        setComposerToolsExpanded(false);
                        emitTypingStatus(true);
                      }
                    }}
                    onFocus={() => pinScrollToLatestForKeyboard()}
                    onPaste={(e) => void handleComposerPaste(e)}
                    onBlur={() => emitTypingStatus(false)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleSubmitComposer();
                      }
                    }}
                    placeholder={
                      editingMessage
                        ? "Edit message..."
                        : isDirectPending
                          ? "Write intro message..."
                          : "Write a message..."
                    }
                    className="notranslate block m-0 box-border min-h-[36px] max-h-[132px] min-w-0 flex-1 resize-none bg-transparent px-1.5 py-[7px] text-[16px] sm:text-sm leading-[22px] text-on-surface placeholder:text-on-surface-variant focus:outline-none"
                  />

                  {!editingMessage &&
                    attachments.some((a) => isImageAsset(a) || isVideoAsset(a)) && (
                      <button
                        type="button"
                        aria-pressed={viewOnceDraft}
                        aria-label="Toggle one-time view"
                        onClick={() => setViewOnceDraft((v) => !v)}
                        title={
                          viewOnceDraft
                            ? "View once ON — Recipient can view only 1 time"
                            : "Send as View-Once (recipient can view only 1 time)"
                        }
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition ${
                          viewOnceDraft
                            ? "bg-stitch-primary text-on-primary ring-2 ring-stitch-primary/30"
                            : "text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
                        }`}
                      >
                        <span className="flex h-5 w-5 items-center justify-center rounded-full border-2 border-current text-[11px] font-bold leading-none">
                          1
                        </span>
                      </button>
                    )}
                </div>

                <div
                  className={`shrink-0 items-center gap-1.5 ${
                    !editingMessage && !draft.trim() && attachments.length === 0 ? "flex" : "hidden"
                  }`}
                >
                  <button
                    type="button"
                    disabled={uploadingVoiceNote}
                    onPointerDown={(e) => e.preventDefault()}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleStartVoiceRecording()}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-outline-variant/60 bg-surface-container text-on-surface transition hover:bg-surface-container-high disabled:opacity-40"
                    title="Record Voice Note"
                    aria-label="Record Voice Note"
                  >
                    {uploadingVoiceNote ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Mic className="h-4 w-4" />
                    )}
                  </button>
                  {quickEmojiAnchor === "composer" && (
                    <EmojiPickerPopover
                      position="top"
                      align="right"
                      anchorRef={quickEmojiBtnRef}
                      onSelect={(emoji) => void handleSaveQuickEmojiOnly(emoji)}
                      onClose={() => setQuickEmojiAnchor(null)}
                    />
                  )}
                  <button
                    ref={quickEmojiBtnRef}
                    type="button"
                    translate="no"
                    disabled={uploadingVoiceNote}
                    onPointerDown={(e) => e.preventDefault()}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      void handleSendQuickEmoji(activeThemeSpec.quickEmoji)
                    }
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setQuickEmojiAnchor((cur) =>
                        cur === "composer" ? null : "composer"
                      );
                    }}
                    className="notranslate flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-outline-variant/60 bg-surface-container text-lg leading-none transition hover:scale-105 hover:bg-surface-container-high disabled:opacity-40"
                    title={`Send quick ${activeThemeSpec.quickEmoji} · Right-click to change`}
                    aria-label={`Send quick ${activeThemeSpec.quickEmoji}`}
                  >
                    {activeThemeSpec.quickEmoji}
                  </button>
                </div>
                <button
                  type="button"
                  tabIndex={-1}
                  onPointerDown={(e) => e.preventDefault()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleSubmitComposer()}
                  disabled={
                    pastingImage ||
                    uploadingVoiceNote ||
                    (!draft.trim() && attachments.length === 0)
                  }
                  className={`h-11 w-11 shrink-0 items-center justify-center rounded-full bg-stitch-primary text-on-primary shadow-sm transition hover:opacity-90 disabled:opacity-40 ${
                    editingMessage || draft.trim() || attachments.length > 0 ? "flex" : "hidden"
                  }`}
                  aria-label={editingMessage ? "Save message edit" : "Send message"}
                >
                  {sending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                </button>
              </form>
            )}
          </>
        )}
      </section>

      {/* DIALOG 1: NEW DIRECT CHAT / MESSAGE REQUEST */}
      <dialog
        ref={dmDialogRef}
        aria-label="Send Message Request"
        onCancel={(e) => {
          e.preventDefault();
          setDmModalOpen(false);
        }}
        className="m-auto w-[min(92vw,450px)] max-h-[90dvh] overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-0 text-on-surface shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm overscroll-contain"
      >
        <div className="p-5">
          <div className="flex items-center justify-between pb-3">
            <h3 className="text-base font-bold text-on-surface">
              Find People & Send Request
            </h3>
            <button
              type="button"
              onClick={() => setDmModalOpen(false)}
              className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container-highest"
              aria-label="Close dialog"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <input
            type="search"
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            placeholder="Search by name or email..."
            className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-[16px] sm:text-sm text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
          />

          <div className="mt-3 max-h-72 space-y-1.5 overflow-y-auto">
            {loadingUsers ? (
              <div className="flex justify-center py-8 text-on-surface-variant">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            ) : userSearch.trim().length < 1 ? (
              <p className="py-6 text-center text-xs text-on-surface-variant">
                Type a name or email (even 1+ letters, typo-tolerant) to find people.
              </p>
            ) : userDirectory.length === 0 ? (
              <p className="py-6 text-center text-xs text-on-surface-variant">
                No users matched your search.
              </p>
            ) : (
              userDirectory.map((u) => {
                const online = isUserOnline(u.id, u.online);
                const statusBadge =
                  u.connectionStatus === "accepted"
                    ? { label: "Connected", cls: "bg-emerald-500/15 text-emerald-500" }
                    : u.connectionStatus === "pending_sent"
                      ? { label: "Request Sent", cls: "bg-amber-500/15 text-amber-500" }
                      : u.connectionStatus === "pending_received"
                        ? { label: "Respond", cls: "bg-stitch-primary/15 text-stitch-primary" }
                        : u.connectionStatus === "declined"
                          ? { label: "Rejected", cls: "bg-surface-container-highest text-on-surface-variant" }
                          : u.connectionStatus === "blocked"
                            ? { label: "Blocked", cls: "bg-error-container text-on-error-container" }
                            : { label: "Send Request", cls: "bg-primary-container/60 text-on-primary-container" };

                return (
                  <button
                    key={u.id}
                    type="button"
                    disabled={creatingChat || u.connectionStatus === "blocked"}
                    onClick={() => void handleStartDirectChat(u.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-2xl border border-outline-variant/40 bg-surface-container px-3 py-2.5 text-left transition hover:bg-surface-container-highest disabled:opacity-50"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <CommAvatar
                        name={u.name}
                        userId={u.id}
                        avatarUrl={u.avatarUrl}
                        online={online}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-on-surface">
                          {u.name}
                        </p>
                        <p className="truncate text-xs text-on-surface-variant">
                          {u.email}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${statusBadge.cls}`}
                    >
                      {statusBadge.label}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </dialog>

      {/* DIALOG 2: NEW GROUP CHAT */}
      <dialog
        ref={groupDialogRef}
        aria-label="Create Group Chat"
        onCancel={(e) => {
          e.preventDefault();
          setGroupModalOpen(false);
        }}
        className="m-auto w-[min(92vw,460px)] max-h-[90dvh] overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-0 text-on-surface shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm overscroll-contain"
      >
        <form onSubmit={handleCreateGroup} className="space-y-3 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-on-surface">Create Group Chat</h3>
            <button
              type="button"
              onClick={() => setGroupModalOpen(false)}
              className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container-highest"
              aria-label="Close dialog"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <input
            type="text"
            required
            value={newGroupName}
            onChange={(e) => setNewGroupName(e.target.value)}
            placeholder="Group name (e.g. Product Launch)"
            className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-sm text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
          />

          <input
            type="text"
            value={newGroupDesc}
            onChange={(e) => setNewGroupDesc(e.target.value)}
            placeholder="Topic or description (optional)"
            className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
          />

          <div>
            <p className="mb-1.5 text-xs font-semibold text-on-surface-variant">
              Select members ({selectedMemberIds.length} selected)
            </p>
            <input
              type="search"
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              placeholder="Search people..."
              className="mb-2 w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 text-xs text-on-surface"
            />
            <div className="max-h-52 space-y-1 overflow-y-auto">
              {userSearch.trim().length < 1 ? (
                <p className="py-4 text-center text-xs text-on-surface-variant">
                  Type a name or email to search people to add.
                </p>
              ) : loadingUsers ? (
                <div className="flex justify-center py-4 text-on-surface-variant">
                  <Loader2 className="h-4 w-4 animate-spin" />
                </div>
              ) : userDirectory.filter((u) => u.connectionStatus !== "blocked").length === 0 ? (
                <p className="py-4 text-center text-xs text-on-surface-variant">
                  No matching people found.
                </p>
              ) : (
                userDirectory
                  .filter((u) => u.connectionStatus !== "blocked")
                  .map((u) => {
                    const checked = selectedMemberIds.includes(u.id);
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() =>
                          setSelectedMemberIds((prev) =>
                            checked ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                          )
                        }
                        className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs transition ${
                          checked
                            ? "bg-primary-container/60 text-on-surface"
                            : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <CommAvatar
                            name={u.name}
                            userId={u.id}
                            avatarUrl={u.avatarUrl}
                            size="xs"
                          />
                          <span className="truncate font-medium">
                            {u.name} ({u.email})
                          </span>
                        </div>
                        {checked && <Check className="h-4 w-4 shrink-0 text-stitch-primary" />}
                      </button>
                    );
                  })
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setGroupModalOpen(false)}
              className="rounded-xl border border-outline-variant/60 px-4 py-2 text-xs font-semibold text-on-surface"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingChat || !newGroupName.trim() || selectedMemberIds.length === 0}
              className="rounded-xl bg-stitch-primary px-4 py-2 text-xs font-semibold text-on-primary disabled:opacity-50"
            >
              {creatingChat ? "Creating..." : "Create Group"}
            </button>
          </div>
        </form>
      </dialog>

      {/* DIALOG 3: GROUP INFO, PERMISSIONS & MEMBER ROLES */}
      <dialog
        ref={groupInfoDialogRef}
        aria-label="Group Information & Permissions"
        onCancel={(e) => {
          e.preventDefault();
          setGroupInfoOpen(false);
        }}
        className="m-auto w-[min(94vw,500px)] max-h-[90dvh] overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-0 text-on-surface shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm overscroll-contain"
      >
        {selectedConversation && (
          <div className="max-h-[86dvh] space-y-4 overflow-y-auto p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-on-surface">
                  Group Info & Permissions
                </h3>
                {selectedConversation.isWorkspaceChannel && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-primary-container px-2 py-0.5 text-[10px] font-bold text-on-primary-container">
                    <Building2 className="h-3 w-3" />
                    <span>Team Channel</span>
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setGroupInfoOpen(false)}
                className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container-highest"
                aria-label="Close group info"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {canEditGroupInfo && (
              <div className="space-y-2 rounded-2xl border border-outline-variant/50 bg-surface-container p-3">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={editGroupName}
                    onChange={(e) => setEditGroupName(e.target.value)}
                    placeholder="Group name"
                    className="min-w-0 flex-1 rounded-xl border border-outline-variant/60 bg-surface-container-low px-3 py-2 text-sm text-on-surface focus:border-stitch-primary focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={savingGroup || !editGroupName.trim()}
                    onClick={() =>
                      void handleGroupUpdate({
                        name: editGroupName.trim(),
                        description: editGroupDesc.trim(),
                      })
                    }
                    className="rounded-xl bg-stitch-primary px-3 py-2 text-xs font-semibold text-on-primary disabled:opacity-50"
                  >
                    Save
                  </button>
                </div>
                <input
                  type="text"
                  value={editGroupDesc}
                  onChange={(e) => setEditGroupDesc(e.target.value)}
                  placeholder="Group description (optional)"
                  className="w-full rounded-xl border border-outline-variant/60 bg-surface-container-low px-3 py-1.5 text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                />
              </div>
            )}

            {/* Group Permissions Section */}
            <div className="space-y-2.5 rounded-2xl border border-outline-variant/50 bg-surface-container p-3.5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                  Group Permissions
                </p>
                {!isGroupAdmin && (
                  <span className="text-[10px] text-on-surface-variant">
                    Managed by admins
                  </span>
                )}
              </div>

              {(
                [
                  { key: "sendMessages", label: "Send messages" },
                  { key: "editGroupInfo", label: "Edit group info" },
                  { key: "addMembers", label: "Add members" },
                  { key: "startCalls", label: "Start calls" },
                  { key: "pinMessages", label: "Pin messages" },
                ] as Array<{ key: GroupPermissionKey; label: string }>
              ).map((perm) => {
                const currentVal = groupPerms[perm.key];
                const allowKey = PERMISSION_ALLOWLIST_MAP[perm.key];
                const allowedIds = groupPerms[allowKey] || [];
                const nonAdminMembers = selectedConversation.participants.filter(
                  (p) => p.role !== "admin"
                );
                const selectedNonAdminCount = nonAdminMembers.filter((m) =>
                  allowedIds.includes(m.userId)
                ).length;
                const memberFilter = (permMemberSearch[perm.key] || "").trim().toLowerCase();
                const visibleNonAdmins = memberFilter
                  ? nonAdminMembers.filter(
                      (m) =>
                        m.name.toLowerCase().includes(memberFilter) ||
                        m.email.toLowerCase().includes(memberFilter)
                    )
                  : nonAdminMembers;

                const scopeLabel =
                  currentVal === "admins_only"
                    ? "Admins Only"
                    : currentVal === "selected_members"
                      ? "Specific Members"
                      : "Everyone";

                return (
                  <div key={perm.key} className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-on-surface">{perm.label}</span>
                      {isGroupAdmin ? (
                        <select
                          disabled={savingGroup}
                          value={currentVal}
                          onChange={(e) =>
                            void handleGroupUpdate({
                              groupPermissions: {
                                [perm.key]: e.target.value as GroupPermissionScope,
                              },
                            })
                          }
                          aria-label={perm.label}
                          className="rounded-xl border border-outline-variant/60 bg-surface-container-low px-2.5 py-1 text-xs font-medium text-on-surface"
                        >
                          <option value="everyone">Everyone</option>
                          <option value="admins_only">Admins Only</option>
                          <option value="selected_members">Specific Members</option>
                        </select>
                      ) : (
                        <span className="rounded-full bg-surface-container-high px-2.5 py-0.5 text-[11px] font-medium text-on-surface-variant">
                          {scopeLabel}
                        </span>
                      )}
                    </div>

                    {currentVal === "selected_members" && (
                      <div className="rounded-xl border border-outline-variant/50 bg-surface-container-low p-2.5 text-xs">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-on-surface-variant">
                            Allowed Members
                          </span>
                          <span className="rounded-full bg-primary-container/70 px-2 py-0.5 text-[10px] font-bold text-on-primary-container">
                            {selectedNonAdminCount} selected + Admins
                          </span>
                        </div>

                        {nonAdminMembers.length > 0 && (
                          <div className="relative mb-2">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-on-surface-variant" />
                            <input
                              type="search"
                              value={permMemberSearch[perm.key] || ""}
                              onChange={(e) =>
                                setPermMemberSearch((prev) => ({
                                  ...prev,
                                  [perm.key]: e.target.value,
                                }))
                              }
                              placeholder="Filter members..."
                              className="w-full rounded-lg border border-outline-variant/60 bg-surface-container py-1 pl-7 pr-2 text-[11px] text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                            />
                          </div>
                        )}

                        {nonAdminMembers.length === 0 ? (
                          <p className="py-1 text-[11px] text-on-surface-variant">
                            All members are admins (admins always retain access).
                          </p>
                        ) : visibleNonAdmins.length === 0 ? (
                          <p className="py-1 text-[11px] text-on-surface-variant">
                            No members match your filter.
                          </p>
                        ) : (
                          <div className="max-h-36 space-y-1 overflow-y-auto">
                            {visibleNonAdmins.map((m) => {
                              const isAllowed = allowedIds.includes(m.userId);
                              return (
                                <label
                                  key={m.userId}
                                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition ${
                                    isAllowed
                                      ? "bg-primary-container/40 text-on-surface"
                                      : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
                                  } ${!isGroupAdmin ? "cursor-default opacity-80" : ""}`}
                                >
                                  <div className="flex min-w-0 items-center gap-2">
                                    <CommAvatar
                                      name={m.name}
                                      userId={m.userId}
                                      avatarUrl={m.avatarUrl}
                                      size="xs"
                                    />
                                    <div className="min-w-0">
                                      <p className="truncate text-[11px] font-semibold">
                                        {m.name}
                                      </p>
                                      <p className="truncate text-[10px] text-on-surface-variant">
                                        {m.email}
                                      </p>
                                    </div>
                                  </div>
                                  <input
                                    type="checkbox"
                                    disabled={!isGroupAdmin || savingGroup}
                                    checked={isAllowed}
                                    onChange={() => togglePermissionMember(perm.key, m.userId)}
                                    className="h-3.5 w-3.5 shrink-0 accent-stitch-primary"
                                  />
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div>
              <p className="mb-2 text-xs font-semibold text-on-surface-variant">
                Members ({selectedConversation.participants.length})
              </p>
              <div className="max-h-48 space-y-1.5 overflow-y-auto">
                {selectedConversation.participants.map((p) => (
                  <div
                    key={p.userId}
                    className="flex items-center justify-between gap-2 rounded-xl bg-surface-container px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <CommAvatar
                        name={p.name}
                        userId={p.userId}
                        avatarUrl={p.avatarUrl}
                        online={isUserOnline(p.userId, p.online)}
                        size="xs"
                      />
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-on-surface">
                          {p.name} {p.userId === currentUser.id ? "(You)" : ""}
                        </p>
                        <p className="text-[11px] text-on-surface-variant">
                          <span
                            className={
                              p.role === "admin"
                                ? "font-semibold text-stitch-primary"
                                : ""
                            }
                          >
                            {p.role === "admin" ? "Admin" : "Member"}
                          </span>{" "}
                          · {isUserOnline(p.userId, p.online) ? "Online" : "Offline"}
                        </p>
                      </div>
                    </div>

                    {isGroupAdmin && p.userId !== currentUser.id && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={savingGroup}
                          onClick={() =>
                            void handleGroupUpdate({
                              updateMemberRole: {
                                userId: p.userId,
                                role: p.role === "admin" ? "member" : "admin",
                              },
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-outline-variant/60 bg-surface-container-low px-2 py-1 text-[10px] font-semibold text-on-surface hover:bg-surface-container-highest disabled:opacity-50"
                          title={
                            p.role === "admin" ? "Demote to Member" : "Make Admin"
                          }
                        >
                          <ShieldCheck className="h-3 w-3 text-stitch-primary" />
                          <span>
                            {p.role === "admin" ? "Demote" : "Make Admin"}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={savingGroup}
                          onClick={() =>
                            void handleGroupUpdate({ removeMemberId: p.userId })
                          }
                          className="rounded-lg p-1.5 text-error hover:bg-surface-container-highest disabled:opacity-50"
                          title="Remove member"
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {canAddGroupMembers && (
              <div>
                <p className="mb-1.5 text-xs font-semibold text-on-surface-variant">
                  Add Member
                </p>
                <div className="relative mb-2">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-on-surface-variant" />
                  <input
                    type="search"
                    value={addMemberSearch}
                    onChange={(e) => setAddMemberSearch(e.target.value)}
                    placeholder="Search by name or email to add member..."
                    className="w-full rounded-xl border border-outline-variant/60 bg-surface-container py-1.5 pl-8 pr-3 text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                  />
                </div>
                <div className="max-h-32 space-y-1 overflow-y-auto">
                  {addMemberSearch.trim().length < 1 ? (
                    <p className="py-3 text-center text-[11px] text-on-surface-variant">
                      Type a name or email to search users to add.
                    </p>
                  ) : loadingUsers ? (
                    <div className="flex justify-center py-3 text-on-surface-variant">
                      <Loader2 className="h-4 w-4 animate-spin" />
                    </div>
                  ) : userDirectory.filter(
                      (u) =>
                        u.connectionStatus !== "blocked" &&
                        !selectedConversation.participants.some((p) => p.userId === u.id)
                    ).length === 0 ? (
                    <p className="py-3 text-center text-[11px] text-on-surface-variant">
                      No matching users available to add.
                    </p>
                  ) : (
                    userDirectory
                      .filter(
                        (u) =>
                          u.connectionStatus !== "blocked" &&
                          !selectedConversation.participants.some((p) => p.userId === u.id)
                      )
                      .map((u) => (
                        <button
                          key={u.id}
                          type="button"
                          disabled={savingGroup}
                          onClick={() =>
                            void handleGroupUpdate({ addMemberIds: [u.id] })
                          }
                          className="flex w-full items-center justify-between rounded-xl bg-surface-container px-3 py-1.5 text-xs hover:bg-surface-container-highest disabled:opacity-50"
                        >
                          <div className="min-w-0 text-left">
                            <p className="truncate font-medium text-on-surface">{u.name}</p>
                            <p className="truncate text-[10px] text-on-surface-variant">{u.email}</p>
                          </div>
                          <UserPlus className="h-3.5 w-3.5 shrink-0 text-stitch-primary" />
                        </button>
                      ))
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-between gap-2 border-t border-outline-variant/40 pt-3">
              <button
                type="button"
                disabled={savingGroup}
                onClick={() => void handleGroupUpdate({ leaveGroup: true })}
                className="rounded-xl border border-error/50 px-3 py-2 text-xs font-semibold text-error hover:bg-error-container"
              >
                Leave Group
              </button>

              {isGroupAdmin && !selectedConversation.isWorkspaceChannel && (
                <button
                  type="button"
                  disabled={savingGroup}
                  onClick={() => void handleDeleteGroup()}
                  className="rounded-xl bg-error px-3 py-2 text-xs font-semibold text-on-error"
                >
                  Delete Group
                </button>
              )}
            </div>
          </div>
        )}
      </dialog>

      {/* DIALOG 3B: CONTACT INFO (FOR DMs) */}
      <dialog
        ref={contactInfoDialogRef}
        aria-label="Contact Information"
        onCancel={(e) => {
          e.preventDefault();
          setContactInfoOpen(false);
        }}
        className="m-auto w-[min(92vw,420px)] max-h-[90dvh] overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-0 text-on-surface shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm overscroll-contain"
      >
        {selectedConversation && directPeer && (
          <div className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-on-surface">Contact Info</h3>
              <button
                type="button"
                onClick={() => setContactInfoOpen(false)}
                className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container-highest"
                aria-label="Close contact info"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-col items-center rounded-2xl border border-outline-variant/40 bg-surface-container p-4 text-center">
              <CommAvatar
                name={directPeer.name}
                userId={directPeer.userId}
                avatarUrl={directPeer.avatarUrl}
                online={directPeerOnline}
                size="lg"
              />
              <h4 className="mt-3 text-base font-bold text-on-surface">
                {directPeer.name}
              </h4>
              <p className="text-xs text-on-surface-variant">{directPeer.email}</p>
              <span
                className={`mt-2 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  directPeerOnline
                    ? "bg-emerald-500/15 text-emerald-500"
                    : "bg-surface-container-high text-on-surface-variant"
                }`}
              >
                {directPeerOnline ? "Online" : "Offline"}
              </span>
            </div>

            {/* E2EE Safety & Verification Card */}
            <div className="rounded-2xl border border-outline-variant/40 bg-surface-container p-3.5 text-xs space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-semibold text-on-surface">
                  <Lock
                    className={`h-3.5 w-3.5 ${
                      selectedConversation.isEncrypted
                        ? "text-emerald-500"
                        : "text-on-surface-variant"
                    }`}
                  />
                  <span>End-to-End Secret Chat</span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void handleUpdateConversationPrivacy(selectedConversation.id, {
                      isEncrypted: !selectedConversation.isEncrypted,
                    })
                  }
                  className={`rounded-xl px-2.5 py-1 text-[11px] font-semibold transition ${
                    selectedConversation.isEncrypted
                      ? "bg-emerald-600 text-white"
                      : "border border-outline-variant/60 bg-surface-container-high text-on-surface"
                  }`}
                >
                  {selectedConversation.isEncrypted ? "Enabled" : "Enable"}
                </button>
              </div>
              {e2eeFingerprint ? (
                <div className="rounded-xl bg-surface-container-high px-3 py-2">
                  <p className="flex items-center gap-1 text-[10px] font-semibold text-emerald-500">
                    <CheckCircle2 className="h-3 w-3" />
                    <span>Safety Number (Verify with {directPeer.name})</span>
                  </p>
                  <p className="mt-1 font-mono text-[11px] tracking-wider text-on-surface">
                    {e2eeFingerprint}
                  </p>
                </div>
              ) : (
                <p className="text-[11px] text-on-surface-variant">
                  Peer will register their E2EE key automatically when they next open Messages.
                </p>
              )}
            </div>

            <div className="space-y-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  setContactInfoOpen(false);
                  openThemeCustomizer(selectedConversation);
                }}
                className="flex w-full items-center justify-between rounded-2xl border border-outline-variant/40 bg-surface-container px-4 py-2.5 font-medium text-on-surface hover:bg-surface-container-highest"
              >
                <span>Chat Theme & Wallpaper</span>
                <Palette className="h-4 w-4 text-stitch-primary" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setContactInfoOpen(false);
                  setMediaDrawerOpen(true);
                }}
                className="flex w-full items-center justify-between rounded-2xl border border-outline-variant/40 bg-surface-container px-4 py-2.5 font-medium text-on-surface hover:bg-surface-container-highest"
              >
                <span>Shared Media, Voice & Files</span>
                <FolderOpen className="h-4 w-4 text-on-surface-variant" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setContactInfoOpen(false);
                  setClearChatOpen(true);
                }}
                className="flex w-full items-center justify-between rounded-2xl border border-outline-variant/40 bg-surface-container px-4 py-2.5 font-medium text-on-surface hover:bg-surface-container-highest"
              >
                <span>Clear Chat for Me</span>
                <Eraser className="h-4 w-4 text-on-surface-variant" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setContactInfoOpen(false);
                  void handleBlockOrUnblockPeer(
                    directPeer.userId,
                    !selectedConversation.isBlockedByMe
                  );
                }}
                className={`flex w-full items-center justify-between rounded-2xl border px-4 py-2.5 font-semibold ${
                  selectedConversation.isBlockedByMe
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-500"
                    : "border-error/40 bg-error-container/50 text-error"
                }`}
              >
                <span>
                  {selectedConversation.isBlockedByMe ? "Unblock User" : "Block User"}
                </span>
                {selectedConversation.isBlockedByMe ? (
                  <ShieldOff className="h-4 w-4" />
                ) : (
                  <Ban className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        )}
      </dialog>

      {/* DIALOG 3C: CLEAR CHAT FOR ME CONFIRMATION */}
      <dialog
        ref={clearChatDialogRef}
        aria-label="Clear Chat for Me"
        onCancel={(e) => {
          e.preventDefault();
          setClearChatOpen(false);
        }}
        className="m-auto w-[min(90vw,390px)] max-h-[90dvh] overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-0 text-on-surface shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm overscroll-contain"
      >
        <div className="space-y-4 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-on-surface">Clear chat for me?</h3>
            <button
              type="button"
              onClick={() => setClearChatOpen(false)}
              className="rounded-full p-1 text-on-surface-variant hover:bg-surface-container-highest"
              aria-label="Close dialog"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="text-xs text-on-surface-variant">
            All messages in this conversation will be hidden for your account only. Other participants will keep their chat history untouched.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={clearingChat}
              onClick={() => setClearChatOpen(false)}
              className="rounded-xl border border-outline-variant/60 bg-surface-container px-4 py-2 text-xs font-semibold text-on-surface"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={clearingChat}
              onClick={() => void handleClearChatForMe()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-error px-4 py-2 text-xs font-semibold text-on-error hover:opacity-90 disabled:opacity-50"
            >
              {clearingChat && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Clear for Me</span>
            </button>
          </div>
        </div>
      </dialog>

      {/* DIALOG 4: DELETE MESSAGE (FOR ME VS FOR EVERYONE) */}
      <dialog
        ref={deleteDialogRef}
        aria-label="Delete Message"
        onCancel={(e) => {
          e.preventDefault();
          setDeleteDialogMsg(null);
        }}
        className="m-auto w-[min(90vw,380px)] max-h-[90dvh] overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-0 text-on-surface shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm overscroll-contain"
      >
        {deleteDialogMsg && (
          <div className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-on-surface">Delete message?</h3>
              <button
                type="button"
                onClick={() => setDeleteDialogMsg(null)}
                className="rounded-full p-1 text-on-surface-variant hover:bg-surface-container-highest"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-on-surface-variant">
              Choose whether to hide this message only for your account or delete it permanently for everyone.
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void handleConfirmDeleteMessage("me")}
                className="w-full rounded-2xl border border-outline-variant/60 bg-surface-container px-4 py-2.5 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
              >
                Delete for me
              </button>
              {(deleteDialogMsg.senderId === currentUser.id || isGroupAdmin) && (
                <button
                  type="button"
                  onClick={() => void handleConfirmDeleteMessage("everyone")}
                  className="w-full rounded-2xl bg-error px-4 py-2.5 text-xs font-semibold text-on-error hover:opacity-90"
                >
                  Delete for everyone
                </button>
              )}
              <button
                type="button"
                onClick={() => setDeleteDialogMsg(null)}
                className="w-full rounded-2xl py-2 text-xs font-medium text-on-surface-variant hover:text-on-surface"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </dialog>

      {/* DIALOG 5: RINGTONE (WITH CUSTOM UPLOAD), SOUND & BLOCKED USERS SETTINGS */}
      <dialog
        ref={settingsDialogRef}
        aria-label="Call Ringtone & Privacy Settings"
        onCancel={(e) => {
          e.preventDefault();
          setSettingsModalOpen(false);
        }}
        className="m-auto w-[min(92vw,480px)] max-h-[90dvh] overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-0 text-on-surface shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm overscroll-contain"
      >
        <div className="max-h-[86dvh] space-y-4 overflow-y-auto p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-on-surface">
              Ringtone & Privacy Settings
            </h3>
            <button
              type="button"
              onClick={() => setSettingsModalOpen(false)}
              className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container-highest"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Floating Quick Chat Settings */}
          <div className="space-y-2.5 rounded-2xl border border-outline-variant/40 bg-surface-container p-3 text-xs">
            <p className="font-bold text-on-surface">Floating Chat Window</p>
            <label className="flex items-center justify-between gap-2 font-medium text-on-surface">
              <span>Show Floating Chat Bubble</span>
              <input
                type="checkbox"
                checked={floatingChatEnabled}
                onChange={(e) => setFloatingChatEnabled(e.target.checked)}
                className="h-4 w-4 accent-stitch-primary"
              />
            </label>
            <label className="flex items-center justify-between gap-2 font-medium text-on-surface">
              <span>Hide Floating Chat on Mobile</span>
              <input
                type="checkbox"
                checked={floatingChatHideOnMobile}
                disabled={!floatingChatEnabled}
                onChange={(e) => setFloatingChatHideOnMobile(e.target.checked)}
                className="h-4 w-4 accent-stitch-primary disabled:opacity-40"
              />
            </label>
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-on-surface">Window Corner</span>
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-outline-variant/60 bg-surface-container-high p-0.5 text-[11px] font-semibold">
                <button
                  type="button"
                  disabled={!floatingChatEnabled}
                  onClick={() => setFloatingChatPosition("left")}
                  className={`rounded-lg px-2.5 py-1 transition disabled:opacity-40 ${
                    floatingChatPosition === "left"
                      ? "bg-stitch-primary text-on-primary"
                      : "text-on-surface-variant"
                  }`}
                >
                  Left
                </button>
                <button
                  type="button"
                  disabled={!floatingChatEnabled}
                  onClick={() => setFloatingChatPosition("right")}
                  className={`rounded-lg px-2.5 py-1 transition disabled:opacity-40 ${
                    floatingChatPosition === "right"
                      ? "bg-stitch-primary text-on-primary"
                      : "text-on-surface-variant"
                  }`}
                >
                  Right
                </button>
              </div>
            </div>
          </div>

          {/* Profile Photo Management (Remove custom photo cleanly) */}
          <div className="rounded-2xl border border-outline-variant/40 bg-surface-container p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <CommAvatar
                  name={currentUser.name}
                  userId={currentUser.id}
                  avatarUrl={
                    avatarRemovedOverride ? undefined : currentUser.avatarUrl
                  }
                  size="md"
                />
                <div className="min-w-0">
                  <p className="truncate text-xs font-bold text-on-surface">
                    {currentUser.name}
                  </p>
                  <p className="truncate text-[11px] text-on-surface-variant">
                    Displayed in chats, groups & calls
                  </p>
                </div>
              </div>
              {!avatarRemovedOverride &&
                currentUser.avatarUrl &&
                !currentUser.avatarUrl.startsWith("preset:") && (
                  <button
                    type="button"
                    disabled={removingAvatar}
                    onClick={() => void handleRemoveProfileAvatar()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-error/40 bg-error-container/50 px-2.5 py-1.5 text-[11px] font-semibold text-on-error-container hover:opacity-90 disabled:opacity-50"
                  >
                    {removingAvatar ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Trash2 className="h-3 w-3" />
                    )}
                    <span>Remove Photo</span>
                  </button>
                )}
            </div>
            {avatarNotice && (
              <p className="mt-2 rounded-xl bg-surface-container-high px-2.5 py-1 text-[11px] text-on-surface">
                {avatarNotice}
              </p>
            )}
          </div>

          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                Incoming Call Ringtone
              </p>
              <input
                ref={ringtoneFileInputRef}
                type="file"
                accept="audio/*,.mp3,.wav,.ogg,.m4a,.webm"
                className="hidden"
                onChange={(e) => void handleUploadCustomRingtone(e)}
              />
              <button
                type="button"
                disabled={uploadingRingtone}
                onClick={() => ringtoneFileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-stitch-primary/50 bg-primary-container/50 px-2.5 py-1 text-[11px] font-semibold text-on-primary-container hover:opacity-90 disabled:opacity-50"
              >
                {uploadingRingtone ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Upload className="h-3 w-3" />
                )}
                <span>
                  {uploadingRingtone
                    ? "Uploading..."
                    : "Upload Custom Ringtone (Max 3 MB)"}
                </span>
              </button>
            </div>

            {ringtoneNotice && (
              <p className="mb-2 rounded-xl bg-surface-container px-3 py-1.5 text-[11px] font-medium text-on-surface">
                {ringtoneNotice}
              </p>
            )}

            <div className="space-y-1.5">
              {commSettings.customRingtoneUrl && (
                <div
                  className={`flex items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-xs transition ${
                    commSettings.ringtone === "custom"
                      ? "border-stitch-primary bg-primary-container/50"
                      : "border-outline-variant/40 bg-surface-container"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void updateCommSettings({ ringtone: "custom" })}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="truncate font-semibold text-on-surface">
                      Custom Tone: {commSettings.customRingtoneName || "Uploaded Audio"}
                    </p>
                    <p className="text-[11px] text-on-surface-variant">
                      Your custom uploaded audio ringtone
                    </p>
                  </button>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        commRingtone.previewRingtone("custom", commSettings.ringtoneVolume)
                      }
                      className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container-high px-2.5 py-1 text-[11px] font-semibold text-on-surface hover:bg-surface-container-highest"
                    >
                      <Play className="h-3 w-3" />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      disabled={removingRingtone}
                      onClick={() => void handleRemoveCustomRingtone()}
                      className="inline-flex items-center gap-1 rounded-xl border border-error/40 bg-error-container/60 px-2 py-1 text-[11px] font-semibold text-on-error-container hover:opacity-90 disabled:opacity-50"
                      title="Remove custom ringtone"
                    >
                      {removingRingtone ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 className="h-3 w-3" />
                      )}
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              )}

              {RINGTONE_PRESETS.map((preset) => {
                const selected = commSettings.ringtone === preset.id;
                return (
                  <div
                    key={preset.id}
                    className={`flex items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-xs transition ${
                      selected
                        ? "border-stitch-primary bg-primary-container/50"
                        : "border-outline-variant/40 bg-surface-container"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        void updateCommSettings({
                          ringtone: preset.id as CommRingtonePreset,
                        })
                      }
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="font-semibold text-on-surface">{preset.label}</p>
                      <p className="text-[11px] text-on-surface-variant">
                        {preset.description}
                      </p>
                    </button>
                    {preset.id !== "silent" && (
                      <button
                        type="button"
                        onClick={() =>
                          commRingtone.previewRingtone(
                            preset.id,
                            commSettings.ringtoneVolume
                          )
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container-high px-2.5 py-1 text-[11px] font-semibold text-on-surface hover:bg-surface-container-highest"
                      >
                        <Play className="h-3 w-3" />
                        <span>Preview</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="space-y-2 rounded-2xl border border-outline-variant/40 bg-surface-container p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-on-surface">
                Ringtone Volume ({Math.round(commSettings.ringtoneVolume * 100)}%)
              </span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(commSettings.ringtoneVolume * 100)}
                onChange={(e) =>
                  void updateCommSettings({
                    ringtoneVolume: Number(e.target.value) / 100,
                  })
                }
                className="w-32 accent-stitch-primary"
              />
            </div>
            <label className="flex items-center justify-between">
              <span className="font-medium text-on-surface">
                Mute background message chime
              </span>
              <input
                type="checkbox"
                checked={commSettings.muteMessageChime}
                onChange={(e) =>
                  void updateCommSettings({ muteMessageChime: e.target.checked })
                }
                className="h-4 w-4 accent-stitch-primary"
              />
            </label>
          </div>

          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-wider text-on-surface-variant">
              Blocked Users ({blockedUsers.length})
            </p>
            <div className="relative mb-2">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-on-surface-variant" />
              <input
                type="search"
                value={blockedSearchQuery}
                onChange={(e) => setBlockedSearchQuery(e.target.value)}
                placeholder="Search blocked users by name or email..."
                className="w-full rounded-xl border border-outline-variant/60 bg-surface-container py-1.5 pl-8 pr-3 text-[16px] sm:text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
              />
            </div>
            {blockedUsers.length === 0 ? (
              <p className="rounded-2xl border border-outline-variant/40 bg-surface-container px-3 py-2.5 text-xs text-on-surface-variant">
                No blocked users.
              </p>
            ) : (() => {
              const q = blockedSearchQuery.trim().toLowerCase();
              const filteredBlocked = q
                ? blockedUsers.filter(
                    (bu) =>
                      bu.name.toLowerCase().includes(q) ||
                      bu.email.toLowerCase().includes(q)
                  )
                : blockedUsers;

              if (filteredBlocked.length === 0) {
                return (
                  <p className="rounded-2xl border border-outline-variant/40 bg-surface-container px-3 py-2.5 text-xs text-on-surface-variant">
                    No blocked users match your search
                  </p>
                );
              }

              return (
                <div className="max-h-36 space-y-1.5 overflow-y-auto">
                  {filteredBlocked.map((bu) => (
                    <div
                      key={bu.id}
                      className="flex items-center justify-between rounded-2xl bg-surface-container px-3 py-2 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <CommAvatar
                          name={bu.name}
                          userId={bu.id}
                          avatarUrl={bu.avatarUrl}
                          size="xs"
                        />
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-on-surface">
                            {bu.name}
                          </p>
                          <p className="truncate text-[10px] text-on-surface-variant">
                            {bu.email}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleBlockOrUnblockPeer(bu.id, false)}
                        className="shrink-0 rounded-xl bg-stitch-primary px-2.5 py-1 text-[11px] font-semibold text-on-primary"
                      >
                        Unblock
                      </button>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>
      </dialog>

      {/* DIALOG 6: DIRECT VS PROFESSIONAL MEET LAUNCHER & LINK GENERATOR */}
      <dialog
        ref={meetDialogRef}
        aria-label="Start or Share Meeting"
        onCancel={(e) => {
          e.preventDefault();
          setMeetModalOpen(false);
        }}
        className="m-auto w-[min(92vw,460px)] max-h-[90dvh] overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-0 text-on-surface shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm overscroll-contain"
      >
        <div className="space-y-4 p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-stitch-primary/30 bg-primary-container/60 text-on-primary-container">
                <Video className="h-4 w-4" />
              </div>
              <h3 className="text-base font-bold text-on-surface">
                {meetCategory === "professional"
                  ? "Professional Meeting"
                  : "Direct Quick Call"}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setMeetModalOpen(false)}
              className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container-highest"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Segmented Toggle: Direct Quick Call vs Professional Meeting */}
          <div className="grid grid-cols-2 gap-1 rounded-2xl bg-surface-container p-1 text-xs">
            <button
              type="button"
              onClick={() => setMeetCategory("direct")}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-2 font-semibold transition ${
                meetCategory === "direct"
                  ? "bg-stitch-primary text-on-primary shadow-sm"
                  : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              <Phone className="h-3.5 w-3.5" />
              <span>Direct Quick Call</span>
            </button>
            <button
              type="button"
              onClick={() => setMeetCategory("professional")}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-2 font-semibold transition ${
                meetCategory === "professional"
                  ? "bg-stitch-primary text-on-primary shadow-sm"
                  : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              <Briefcase className="h-3.5 w-3.5" />
              <span>Professional Meeting</span>
            </button>
          </div>

          {meetTargetConvId && (
            <div className="flex items-center justify-between rounded-xl border border-stitch-primary/30 bg-primary-container/40 px-3 py-1.5 text-xs">
              <span className="truncate font-medium text-on-surface">
                Target chat:{" "}
                <strong>
                  {conversations.find((c) => c.id === meetTargetConvId)?.name ||
                    "Current chat"}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => setMeetTargetConvId(null)}
                className="text-[11px] font-semibold text-stitch-primary hover:underline"
              >
                Unlink
              </button>
            </div>
          )}

          <input
            type="text"
            value={meetTitleInput}
            onChange={(e) => setMeetTitleInput(e.target.value)}
            placeholder={`Meeting title (default: ${currentUser.name}'s Meet)`}
            className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs text-on-surface placeholder:text-on-surface-variant"
          />

          <input
            type="text"
            value={meetAgendaInput}
            onChange={(e) => setMeetAgendaInput(e.target.value)}
            placeholder="Agenda / Topic (optional, e.g. Q4 Sprint Review)"
            className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs text-on-surface placeholder:text-on-surface-variant"
          />

          <label className="flex items-center justify-between rounded-xl bg-surface-container px-3 py-2 text-xs">
            <span className="flex items-center gap-1.5 font-medium text-on-surface">
              <Lock className="h-3.5 w-3.5 text-amber-500" />
              <span>Lock room to invited participants only</span>
            </span>
            <input
              type="checkbox"
              checked={meetLockInput}
              onChange={(e) => setMeetLockInput(e.target.checked)}
              className="h-4 w-4 accent-stitch-primary"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={isJoiningCall}
              onClick={() => void handleStartMeetNow("video")}
              className="flex items-center justify-center gap-1.5 rounded-2xl bg-stitch-primary py-2.5 text-xs font-semibold text-on-primary hover:opacity-90 disabled:opacity-50"
            >
              {isJoiningCall ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Video className="h-4 w-4" />
              )}
              <span>{isJoiningCall ? "Starting..." : "Start Video Meet"}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleGenerateShareLink()}
              className="flex items-center justify-center gap-1.5 rounded-2xl border border-outline-variant/60 bg-surface-container py-2.5 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
            >
              <Link2 className="h-4 w-4" />
              <span>Create Link Only</span>
            </button>
          </div>

          {generatedMeetUrl && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs">
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-on-surface">
                {generatedMeetUrl}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (typeof navigator !== "undefined" && navigator.clipboard) {
                    void navigator.clipboard.writeText(generatedMeetUrl).then(() => {
                      setCopiedGeneratedMeet(true);
                      window.setTimeout(() => setCopiedGeneratedMeet(false), 1800);
                    });
                  }
                }}
                className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
              >
                {copiedGeneratedMeet ? "Copied" : "Copy"}
              </button>
            </div>
          )}

          <form
            onSubmit={handleJoinByCode}
            className="flex items-center gap-2 border-t border-outline-variant/40 pt-3"
          >
            <input
              type="text"
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(e.target.value)}
              placeholder="Or enter Meet room code..."
              className="min-w-0 flex-1 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs text-on-surface"
            />
            <button
              type="submit"
              disabled={!joinCodeInput.trim() || isJoiningCall}
              className="inline-flex items-center gap-1 rounded-xl bg-surface-container-highest px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50"
            >
              {isJoiningCall ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              <span>{isJoiningCall ? "Joining..." : "Join"}</span>
            </button>
          </form>
        </div>
      </dialog>

      {/* DIALOG 7: CHAT THEME & WALLPAPER CUSTOMIZER */}
      <dialog
        ref={themeDialogRef}
        aria-label="Chat Theme and Wallpaper"
        onCancel={(e) => {
          e.preventDefault();
          closeThemeModal();
        }}
        className="m-auto w-[min(94vw,490px)] max-h-[90dvh] overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-0 text-on-surface shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm overscroll-contain"
      >
        {(() => {
          const presetSpec =
            draftThemePreset !== "custom"
              ? CHAT_THEME_PRESETS[draftThemePreset]
              : null;
          const previewAccent =
            draftThemePreset === "default"
              ? undefined
              : draftThemeAccent || presetSpec?.accentColor || undefined;
          const customGrad = draftThemeUseTint
            ? `linear-gradient(160deg, ${draftThemeBgTint}28 0%, ${draftThemeAccent}18 100%)`
            : "";
          const previewGradient =
            draftThemePreset === "default"
              ? undefined
              : draftThemePreset === "custom"
                ? customGrad || undefined
                : draftThemeUseTint
                  ? presetSpec?.bgGradient || customGrad || undefined
                  : undefined;
          const previewBgSrc =
            draftThemeBgImagePublicId || draftThemeBgImageUrl
              ? buildAssetProxyUrl(draftThemeBgImagePublicId, draftThemeBgImageUrl, {
                  resourceType: "image",
                })
              : "";

          return (
            <div className="space-y-4 p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Palette className="h-4 w-4 text-stitch-primary" />
                  <h3 className="text-base font-bold text-on-surface">
                    Chat Theme & Wallpaper
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={closeThemeModal}
                  className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container-highest"
                  aria-label="Close theme customizer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {themeNotice && (
                <div
                  role="alert"
                  className="rounded-2xl border border-error/40 bg-error-container/60 px-3 py-2 text-xs font-medium text-on-error-container"
                >
                  {themeNotice}
                </div>
              )}

              {/* Live Chat Preview */}
              <div className="overflow-hidden rounded-2xl border border-outline-variant/60 bg-surface-container-low">
                <div className="flex items-center justify-between border-b border-outline-variant/40 bg-surface-container px-3 py-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                    Live Preview
                  </span>
                  <span className="text-[11px] font-semibold text-on-surface-variant">
                    Quick: {draftThemeQuickEmoji}
                  </span>
                </div>
                <div
                  style={
                    previewGradient ? { backgroundImage: previewGradient } : undefined
                  }
                  className="relative flex flex-col gap-2 overflow-hidden p-3.5"
                >
                  {previewBgSrc && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 overflow-hidden"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={previewBgSrc}
                        alt="Theme wallpaper preview"
                        style={{
                          opacity: draftThemeBgOpacity,
                          filter:
                            draftThemeBgBlur > 0
                              ? `blur(${draftThemeBgBlur}px)`
                              : undefined,
                          transform:
                            draftThemeBgBlur > 0 ? "scale(1.06)" : undefined,
                        }}
                        className={`h-full w-full ${
                          draftThemeBgFit === "contain" ? "object-contain" : "object-cover"
                        } ${
                          draftThemeBgPosition === "top"
                            ? "object-top"
                            : draftThemeBgPosition === "bottom"
                              ? "object-bottom"
                              : "object-center"
                        }`}
                      />
                      <div className="absolute inset-0 bg-surface/35" />
                    </div>
                  )}
                  {draftThemePattern !== "none" && (
                    <svg
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 h-full w-full text-on-surface opacity-[0.06]"
                    >
                      <defs>
                        {draftThemePattern === "grid" ? (
                          <pattern
                            id="theme-preview-grid"
                            width="24"
                            height="24"
                            patternUnits="userSpaceOnUse"
                          >
                            <path
                              d="M 24 0 L 0 0 0 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1"
                            />
                          </pattern>
                        ) : (
                          <pattern
                            id="theme-preview-dots"
                            width="24"
                            height="24"
                            patternUnits="userSpaceOnUse"
                          >
                            <circle cx="6" cy="6" r="1.4" fill="currentColor" />
                            <circle cx="18" cy="18" r="1.4" fill="currentColor" />
                          </pattern>
                        )}
                      </defs>
                      <rect
                        width="100%"
                        height="100%"
                        fill={
                          draftThemePattern === "grid"
                            ? "url(#theme-preview-grid)"
                            : "url(#theme-preview-dots)"
                        }
                      />
                    </svg>
                  )}

                  <div className="relative z-10 max-w-[78%] self-start rounded-2xl rounded-bl-sm border border-outline-variant/40 bg-surface-container-high px-3 py-2 text-xs text-on-surface shadow-xs">
                    Hey! How does this wallpaper look?
                  </div>
                  <div
                    style={
                      previewAccent
                        ? { backgroundColor: previewAccent, color: "#ffffff" }
                        : undefined
                    }
                    className={`relative z-10 max-w-[78%] self-end rounded-2xl rounded-br-sm px-3 py-2 text-xs shadow-xs ${
                      previewAccent ? "" : "bg-stitch-primary text-on-primary"
                    }`}
                  >
                    Clean, crisp &amp; easy to read! {draftThemeQuickEmoji}
                  </div>
                </div>
              </div>

              <div>
                <p className="mb-2 text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                  Curated Presets
                </p>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  {(
                    Object.entries(CHAT_THEME_PRESETS) as Array<
                      [
                        Exclude<CommConversationTheme["preset"], "custom">,
                        (typeof CHAT_THEME_PRESETS)["default"],
                      ]
                    >
                  ).map(([presetId, preset]) => {
                    const selected = draftThemePreset === presetId;
                    return (
                      <button
                        key={presetId}
                        type="button"
                        onClick={() => {
                          setDraftThemePreset(presetId);
                          setDraftThemeAccent(preset.accentColor || "#2563eb");
                          setDraftThemeUseTint(Boolean(preset.bgGradient));
                          setDraftThemePattern(preset.bgPattern);
                        }}
                        className={`flex items-center gap-2.5 rounded-2xl border px-3 py-2 text-left transition ${
                          selected
                            ? "border-stitch-primary bg-primary-container/50"
                            : "border-outline-variant/40 bg-surface-container hover:bg-surface-container-highest"
                        }`}
                      >
                        <span
                          className="h-5 w-5 shrink-0 rounded-full border border-outline-variant/60"
                          style={{
                            backgroundColor:
                              preset.accentColor || "var(--color-primary, #38bdf8)",
                          }}
                        />
                        <span className="truncate font-semibold text-on-surface">
                          {preset.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Custom Wallpaper Photo */}
              <div className="space-y-3 rounded-2xl border border-outline-variant/40 bg-surface-container p-3 text-xs">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-semibold text-on-surface">
                      Custom Background Photo
                    </p>
                    <p className="text-[11px] text-on-surface-variant">
                      Upload a wallpaper image visible to participants in this chat
                    </p>
                  </div>
                  <input
                    ref={themeBgInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(ev) => {
                      const file = ev.target.files?.[0];
                      ev.target.value = "";
                      if (!file) return;
                      if (!file.type.startsWith("image/")) {
                        setThemeNotice("Please choose an image file (JPG, PNG, WebP).");
                        return;
                      }
                      if (file.size > 15 * 1024 * 1024) {
                        setThemeNotice("Background photo must be under 15 MB.");
                        return;
                      }
                      setThemeNotice(null);
                      const objectUrl = URL.createObjectURL(file);
                      setPendingCropSource({
                        src: objectUrl,
                        fileName: file.name || `wallpaper-${Date.now()}.png`,
                        isObjectUrl: true,
                      });
                    }}
                  />
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {previewBgSrc && (
                      <>
                        <button
                          type="button"
                          disabled={uploadingThemeBg || savingTheme}
                          onClick={() =>
                            setPendingCropSource({
                              src: previewBgSrc,
                              fileName: "chat-wallpaper.webp",
                              isObjectUrl: false,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 px-2.5 py-1.5 text-[11px] font-semibold text-on-surface hover:bg-surface-container-highest disabled:opacity-50"
                        >
                          <Crop className="h-3 w-3 text-stitch-primary" />
                          <span>Crop</span>
                        </button>
                        <button
                          type="button"
                          disabled={uploadingThemeBg || savingTheme}
                          onClick={() => {
                            if (
                              draftUnsavedBgPublicIdRef.current &&
                              draftUnsavedBgPublicIdRef.current ===
                                draftThemeBgImagePublicId
                            ) {
                              discardDraftWallpaper(draftUnsavedBgPublicIdRef.current);
                              draftUnsavedBgPublicIdRef.current = null;
                            }
                            setDraftThemeBgImageUrl("");
                            setDraftThemeBgImagePublicId("");
                          }}
                          className="rounded-xl border border-error/40 px-2.5 py-1.5 text-[11px] font-semibold text-error hover:bg-error-container/40 disabled:opacity-50"
                        >
                          Remove
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={uploadingThemeBg || savingTheme}
                      onClick={() => themeBgInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container-high px-3 py-1.5 font-semibold text-on-surface hover:bg-surface-container-highest disabled:opacity-50"
                    >
                      {uploadingThemeBg ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ImageIcon className="h-3.5 w-3.5 text-stitch-primary" />
                      )}
                      <span>{previewBgSrc ? "Change Photo" : "Upload Photo"}</span>
                    </button>
                  </div>
                </div>

                {previewBgSrc && (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-semibold text-on-surface">
                          <span>Photo Visibility</span>
                          <span>{Math.round(draftThemeBgOpacity * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={15}
                          max={100}
                          value={Math.round(draftThemeBgOpacity * 100)}
                          onChange={(e) =>
                            setDraftThemeBgOpacity(Number(e.target.value) / 100)
                          }
                          className="w-full accent-stitch-primary"
                        />
                      </label>
                      <label className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-semibold text-on-surface">
                          <span>Background Blur</span>
                          <span>{draftThemeBgBlur}px</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={16}
                          value={draftThemeBgBlur}
                          onChange={(e) => setDraftThemeBgBlur(Number(e.target.value))}
                          className="w-full accent-stitch-primary"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="space-y-1">
                        <span className="block text-[11px] font-semibold text-on-surface-variant">
                          Photo Sizing
                        </span>
                        <div className="flex gap-1.5">
                          {(
                            [
                              { id: "cover", label: "Fill Frame" },
                              { id: "contain", label: "Fit Whole" },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setDraftThemeBgFit(opt.id)}
                              className={`flex-1 rounded-xl border px-2 py-1.5 text-[11px] font-semibold transition ${
                                draftThemeBgFit === opt.id
                                  ? "border-stitch-primary bg-primary-container text-on-primary-container"
                                  : "border-outline-variant/60 bg-surface-container-low text-on-surface"
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <span className="block text-[11px] font-semibold text-on-surface-variant">
                          Focus Position
                        </span>
                        <div className="flex gap-1.5">
                          {(["top", "center", "bottom"] as const).map((pos) => (
                            <button
                              key={pos}
                              type="button"
                              onClick={() => setDraftThemeBgPosition(pos)}
                              className={`flex-1 rounded-xl border px-2 py-1.5 text-[11px] font-semibold capitalize transition ${
                                draftThemeBgPosition === pos
                                  ? "border-stitch-primary bg-primary-container text-on-primary-container"
                                  : "border-outline-variant/60 bg-surface-container-low text-on-surface"
                              }`}
                            >
                              {pos}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-3 rounded-2xl border border-outline-variant/40 bg-surface-container p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-on-surface">
                    Custom Bubble Accent
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      aria-label="Pick custom accent color"
                      value={draftThemeAccent}
                      onChange={(e) => {
                        setDraftThemePreset("custom");
                        setDraftThemeAccent(e.target.value);
                      }}
                      className="h-7 w-10 cursor-pointer rounded border border-outline-variant/60 bg-transparent"
                    />
                    <span className="font-mono text-[11px] text-on-surface-variant">
                      {draftThemeAccent}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 font-semibold text-on-surface">
                    <input
                      type="checkbox"
                      checked={draftThemeUseTint}
                      onChange={(e) => {
                        setDraftThemePreset("custom");
                        setDraftThemeUseTint(e.target.checked);
                      }}
                      className="h-4 w-4 accent-stitch-primary"
                    />
                    <span>Soft Backdrop Tint</span>
                  </label>
                  {draftThemeUseTint && (
                    <input
                      type="color"
                      aria-label="Pick custom backdrop tint"
                      value={draftThemeBgTint}
                      onChange={(e) => {
                        setDraftThemePreset("custom");
                        setDraftThemeBgTint(e.target.value);
                      }}
                      className="h-7 w-10 cursor-pointer rounded border border-outline-variant/60 bg-transparent"
                    />
                  )}
                </div>

                <div>
                  <p className="mb-1.5 font-semibold text-on-surface">
                    Wallpaper Pattern
                  </p>
                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-surface-container-low p-1 text-[11px] font-semibold">
                    {(["dots", "grid", "none"] as const).map((pat) => (
                      <button
                        key={pat}
                        type="button"
                        onClick={() => setDraftThemePattern(pat)}
                        className={`rounded-lg py-1 capitalize transition ${
                          draftThemePattern === pat
                            ? "bg-stitch-primary text-on-primary"
                            : "text-on-surface-variant hover:text-on-surface"
                        }`}
                      >
                        {pat}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 font-semibold text-on-surface">
                    Quick Chat Emoji
                  </p>
                  <div className="relative flex flex-wrap items-center gap-1.5">
                    {(QUICK_EMOJI_OPTIONS.includes(draftThemeQuickEmoji)
                      ? QUICK_EMOJI_OPTIONS
                      : [draftThemeQuickEmoji, ...QUICK_EMOJI_OPTIONS]
                    ).map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        translate="no"
                        onClick={() => setDraftThemeQuickEmoji(emoji)}
                        className={`notranslate flex h-8 w-8 items-center justify-center rounded-xl border text-base transition ${
                          draftThemeQuickEmoji === emoji
                            ? "border-stitch-primary bg-primary-container/60 scale-105"
                            : "border-outline-variant/50 bg-surface-container-low hover:bg-surface-container-highest"
                        }`}
                        aria-label={`Set quick emoji ${emoji}`}
                      >
                        {emoji}
                      </button>
                    ))}
                    <button
                      ref={themeCustomEmojiBtnRef}
                      type="button"
                      onClick={() => setThemeCustomEmojiOpen((v) => !v)}
                      className={`flex h-8 w-8 items-center justify-center rounded-xl border transition ${
                        themeCustomEmojiOpen
                          ? "border-stitch-primary bg-stitch-primary text-on-primary"
                          : "border-outline-variant/50 bg-surface-container-low text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
                      }`}
                      title="Choose any emoji"
                      aria-label="Choose custom quick emoji"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                    {themeCustomEmojiOpen && (
                      <EmojiPickerPopover
                        position="top"
                        align="right"
                        anchorRef={themeCustomEmojiBtnRef}
                        onSelect={(emoji) => {
                          setDraftThemeQuickEmoji(emoji);
                          setThemeCustomEmojiOpen(false);
                        }}
                        onClose={() => setThemeCustomEmojiOpen(false)}
                      />
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={savingTheme || uploadingThemeBg}
                  onClick={() =>
                    void handleSaveTheme({
                      preset: "default",
                      accentColor: "",
                      bgGradient: "",
                      bgPattern: "dots",
                      bgImageUrl: "",
                      bgImagePublicId: "",
                      bgOpacity: 0.45,
                      bgBlur: 0,
                      bgFit: "cover",
                      bgPosition: "center",
                      quickEmoji: "👍",
                    })
                  }
                  className="rounded-xl border border-outline-variant/60 px-3 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container disabled:opacity-50"
                >
                  Reset Default
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={closeThemeModal}
                    className="rounded-xl border border-outline-variant/60 px-3 py-2 text-xs font-semibold text-on-surface"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savingTheme || uploadingThemeBg}
                    onClick={() => {
                      void handleSaveTheme({
                        preset: draftThemePreset,
                        accentColor:
                          draftThemePreset === "default"
                            ? ""
                            : draftThemeAccent || presetSpec?.accentColor || "",
                        bgGradient:
                          draftThemePreset === "default"
                            ? ""
                            : draftThemePreset === "custom"
                              ? customGrad
                              : draftThemeUseTint
                                ? presetSpec?.bgGradient || customGrad
                                : "",
                        bgPattern: draftThemePattern,
                        bgImageUrl: draftThemeBgImageUrl,
                        bgImagePublicId: draftThemeBgImagePublicId,
                        bgOpacity: draftThemeBgOpacity,
                        bgBlur: draftThemeBgBlur,
                        bgFit: draftThemeBgFit,
                        bgPosition: draftThemeBgPosition,
                        quickEmoji: draftThemeQuickEmoji || "👍",
                      });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-stitch-primary px-4 py-2 text-xs font-semibold text-on-primary disabled:opacity-50"
                  >
                    {savingTheme && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Apply Theme</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      </dialog>

      {/* Mobile Bottom Action Sheet for Message Long-Press */}
      {sheetMsg && !sheetMsg.isDeleted && (
        <div
          className="md:hidden fixed inset-0 z-[80] flex flex-col justify-end bg-black/55 backdrop-blur-xs"
          onPointerDown={(ev) => ev.stopPropagation()}
          onClick={() => {
            if (Date.now() - bubbleSheetOpenedAtRef.current < 350) return;
            setActiveBubbleMenuId(null);
          }}
        >
          <div
            onPointerDown={(ev) => ev.stopPropagation()}
            onClick={(ev) => ev.stopPropagation()}
            className="w-full rounded-t-3xl border-t border-outline-variant/60 bg-surface-container-low p-4 pb-[calc(1rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] shadow-2xl"
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-outline-variant/60" />
            <div className="mb-3 flex items-center justify-between gap-1 rounded-2xl bg-surface-container p-1.5">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => {
                    void handleToggleReaction(sheetMsg.id, emoji);
                    setActiveBubbleMenuId(null);
                  }}
                  className="flex h-11 w-11 items-center justify-center rounded-xl text-xl transition active:scale-110 hover:bg-surface-container-high"
                >
                  {emoji}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setActiveBubbleMenuId(null);
                  setOpenReactionMsgId(sheetMsg.id);
                }}
                aria-label="More reactions"
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-surface-container-high text-on-surface"
              >
                <Plus className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-1 text-sm font-medium">
              <button
                type="button"
                onClick={() => handleReplyMsg(sheetMsg)}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-on-surface hover:bg-surface-container"
              >
                <Reply className="h-4 w-4 text-stitch-primary" />
                <span>Reply</span>
              </button>
              {sheetText && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(sheetText).catch(() => {});
                    setActiveBubbleMenuId(null);
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-on-surface hover:bg-surface-container"
                >
                  <Copy className="h-4 w-4 text-on-surface-variant" />
                  <span>Copy Text</span>
                </button>
              )}
              {canPinMessages && (
                <button
                  type="button"
                  onClick={() => {
                    void handleTogglePinMessage(sheetMsg);
                    setActiveBubbleMenuId(null);
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-on-surface hover:bg-surface-container"
                >
                  {sheetMsg.pinnedAt ? (
                    <PinOff className="h-4 w-4 text-stitch-primary" />
                  ) : (
                    <Pin className="h-4 w-4 text-on-surface-variant" />
                  )}
                  <span>{sheetMsg.pinnedAt ? "Unpin Message" : "Pin Message"}</span>
                </button>
              )}
              {sheetIsMine && sheetMsg.type !== "call" && sheetText && (
                <button
                  type="button"
                  onClick={() => handleEditMsg(sheetMsg)}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-on-surface hover:bg-surface-container"
                >
                  <Edit3 className="h-4 w-4 text-on-surface-variant" />
                  <span>Edit Message</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => handleDeleteMsg(sheetMsg)}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-error hover:bg-error/10"
              >
                <Trash2 className="h-4 w-4" />
                <span>Delete Message</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Action Sheet for Conversation Row Long-Press */}
      {rowMenuConv && (
        <div
          data-row-menu-sheet="true"
          className="md:hidden fixed inset-0 z-[80] flex flex-col justify-end bg-black/55 backdrop-blur-xs"
          onPointerDown={(ev) => ev.stopPropagation()}
          onClick={() => {
            if (Date.now() - rowMenuOpenedAtRef.current < 350) return;
            setRowMenuConvId(null);
          }}
        >
          <div
            data-row-menu-sheet="true"
            onPointerDown={(ev) => ev.stopPropagation()}
            onClick={(ev) => ev.stopPropagation()}
            className="w-full rounded-t-3xl border-t border-outline-variant/60 bg-surface-container-low p-4 pb-[calc(1rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] shadow-2xl"
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-outline-variant/60" />
            <div className="mb-3 flex items-center gap-3 px-2">
              <CommAvatar
                name={rowMenuConv.name}
                userId={rowMenuPeer?.userId || rowMenuConv.id}
                avatarUrl={rowMenuPeer?.avatarUrl}
                isGroup={rowMenuConv.type === "group"}
                size="sm"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-on-surface">
                  {rowMenuConv.name}
                </p>
                <p className="truncate text-xs text-on-surface-variant">
                  {rowMenuConv.type === "group"
                    ? `${rowMenuConv.participants.length} members`
                    : rowMenuPeer?.email || "Direct message"}
                </p>
              </div>
            </div>
            <div className="space-y-1 text-sm font-medium">
              <button
                type="button"
                onClick={() => {
                  setRowMenuConvId(null);
                  void handleTogglePinOrMute(rowMenuConv, {
                    pinned: !rowMenuMyEntry?.pinned,
                  });
                }}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-on-surface hover:bg-surface-container"
              >
                {rowMenuMyEntry?.pinned ? (
                  <PinOff className="h-4 w-4 text-stitch-primary" />
                ) : (
                  <Pin className="h-4 w-4 text-on-surface-variant" />
                )}
                <span>{rowMenuMyEntry?.pinned ? "Unpin Chat" : "Pin Chat"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setRowMenuConvId(null);
                  void handleTogglePinOrMute(rowMenuConv, {
                    muted: !rowMenuMyEntry?.muted,
                  });
                }}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-on-surface hover:bg-surface-container"
              >
                {rowMenuMyEntry?.muted ? (
                  <Bell className="h-4 w-4 text-stitch-primary" />
                ) : (
                  <BellOff className="h-4 w-4 text-on-surface-variant" />
                )}
                <span>{rowMenuMyEntry?.muted ? "Unmute Notifications" : "Mute Notifications"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setRowMenuConvId(null);
                  void handleTogglePinOrMute(rowMenuConv, {
                    archived: !rowMenuConv.isArchived,
                  });
                }}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-on-surface hover:bg-surface-container"
              >
                {rowMenuConv.isArchived ? (
                  <ArchiveRestore className="h-4 w-4 text-stitch-primary" />
                ) : (
                  <Archive className="h-4 w-4 text-on-surface-variant" />
                )}
                <span>{rowMenuConv.isArchived ? "Unarchive Chat" : "Archive Chat"}</span>
              </button>
              {rowMenuConv.unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setRowMenuConvId(null);
                    void markConversationRead(rowMenuConv.id);
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-on-surface hover:bg-surface-container"
                >
                  <CheckCheck className="h-4 w-4 text-stitch-primary" />
                  <span>Mark as Read</span>
                </button>
              )}
              {rowMenuConv.type === "direct" && rowMenuPeer && (
                <button
                  type="button"
                  onClick={() => {
                    setRowMenuConvId(null);
                    void handleBlockOrUnblockPeer(
                      rowMenuPeer.userId,
                      !rowMenuConv.isBlockedByMe
                    );
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-error hover:bg-error/10"
                >
                  <Ban className="h-4 w-4" />
                  <span>{rowMenuConv.isBlockedByMe ? "Unblock User" : "Block User"}</span>
                </button>
              )}
              {rowMenuCanLeaveGroup && (
                <button
                  type="button"
                  onClick={() => {
                    setRowMenuConvId(null);
                    void handleLeaveGroupRow(rowMenuConv);
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-error hover:bg-error/10"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Leave Group</span>
                </button>
              )}
              {rowMenuCanDelete && (
                <button
                  type="button"
                  onClick={() => {
                    setRowMenuConvId(null);
                    void handleDeleteConversationRow(rowMenuConv);
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3.5 text-left text-error hover:bg-error/10"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>Delete Chat</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Root-level Archive Notice & Action Error Toasts (always visible on mobile & desktop) */}
      {(archiveNotice || actionError) && (
        <div className="fixed bottom-[calc(4.5rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] md:bottom-5 left-1/2 z-[75] flex w-[min(94vw,420px)] -translate-x-1/2 flex-col gap-2">
          {archiveNotice && (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-outline-variant/60 bg-surface-container-high px-4 py-2.5 text-xs text-on-surface shadow-2xl">
              <span className="flex items-center gap-2 truncate">
                <Archive className="h-3.5 w-3.5 shrink-0 text-stitch-primary" />
                <span className="truncate">
                  {archiveNotice.archived
                    ? `"${archiveNotice.conv.name}" moved to Archived.`
                    : `"${archiveNotice.conv.name}" restored to Chats.`}
                </span>
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = archiveNotice;
                    setArchiveNotice(null);
                    void handleTogglePinOrMute(target.conv, {
                      archived: !target.archived,
                    });
                  }}
                  className="rounded-lg bg-primary-container px-2.5 py-1 font-semibold text-on-primary-container hover:opacity-90"
                >
                  Undo
                </button>
                <button
                  type="button"
                  onClick={() => setArchiveNotice(null)}
                  className="rounded p-0.5 text-on-surface-variant hover:bg-surface-container-highest"
                  aria-label="Dismiss notice"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          {actionError && (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-error/40 bg-error-container px-4 py-2.5 text-xs text-on-error-container shadow-2xl">
              <span className="truncate">{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="rounded p-0.5 hover:bg-surface-container-highest"
                aria-label="Dismiss error"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Wallpaper Interactive Crop & Fit Modal */}
      {pendingCropSource && (
        <WallpaperCropModal
          open={Boolean(pendingCropSource)}
          imageSrc={pendingCropSource.src}
          fileName={pendingCropSource.fileName}
          initialFitMode={draftThemeBgFit}
          onCancel={() => {
            if (pendingCropSource.isObjectUrl) {
              URL.revokeObjectURL(pendingCropSource.src);
            }
            setPendingCropSource(null);
          }}
          onConfirm={async (croppedFile, fitMode) => {
            setDraftThemeBgFit(fitMode);
            await handleUploadThemeBackground(croppedFile);
            if (pendingCropSource.isObjectUrl) {
              URL.revokeObjectURL(pendingCropSource.src);
            }
            setPendingCropSource(null);
          }}
        />
      )}

      {/* File Preview Modal */}
      <FilePreviewModal
        isOpen={Boolean(previewFile)}
        onClose={() => {
          setPreviewFile(null);
          setPreviewGallery(undefined);
          setPreviewDisableDownload(false);
        }}
        file={previewFile}
        files={previewGallery}
        disableDownload={previewDisableDownload}
      />
    </div>
  );
}

export function MessengerWorkspace({
  initialConversations,
}: {
  initialConversations: CommConversationDTO[];
}) {
  return (
    <CommErrorBoundary contextLabel="Messages & Meet">
      <MessengerWorkspaceInner initialConversations={initialConversations} />
    </CommErrorBoundary>
  );
}
