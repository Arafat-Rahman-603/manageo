"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  ChevronRight,
  Copy,
  FileText,
  Loader2,
  Maximize2,
  MessageCircle,
  Mic,
  MoreVertical,
  Paperclip,
  Phone,
  PictureInPicture2,
  Pin,
  PinOff,
  Reply,
  RotateCcw,
  Search,
  Send,
  Smile,
  Square,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { useComm } from "@/context/CommContext";
import { CommAvatar } from "@/components/comm/CommAvatar";
import { EmojiPickerPopover } from "@/components/comm/EmojiPickerPopover";
import { VoiceNotePlayer } from "@/components/comm/VoiceNotePlayer";
import { buildAssetProxyUrl } from "@/lib/media-utils";
import { isNativeManageoApp } from "@/lib/notifications/dispatch-client-notification";
import { openFloatingChatPopout } from "@/lib/comm/popout";
import { subscribeToCommEvents } from "@/lib/notifications/notification-events";
import type {
  CommConversationDTO,
  CommMessageDTO,
  CommRealtimeEvent,
} from "@/lib/comm/types";

function formatShortTime(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function MiniMessengerWidget() {
  const pathname = usePathname();
  const {
    currentUser,
    activeCall,
    isMinimized,
    isJoiningCall,
    presenceOverrides,
    unreadMessagesCount,
    chatHeadPeer,
    dismissChatHead,
    autoPopChatHeadEnabled,
    setAutoPopChatHeadEnabled,
    floatingChatEnabled,
    floatingChatPosition,
    floatingChatHideOnMobile,
    miniChatOpen,
    miniChatConversationId,
    openMiniChat,
    closeMiniChat,
    setActiveConversationId,
    startConversationCall,
    refreshUnreadCount,
  } = useComm();

  const [conversations, setConversations] = useState<CommConversationDTO[]>([]);
  const [loadingConvs, setLoadingConvs] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const selectedId = miniChatConversationId;
  const [messages, setMessages] = useState<CommMessageDTO[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [msgLoadError, setMsgLoadError] = useState(false);
  const [draft, setDraft] = useState("");
  const [composerToolsExpanded, setComposerToolsExpanded] = useState(false);
  const [swipeMsgState, setSwipeMsgState] = useState<{ id: string; offset: number } | null>(null);
  const [sending, setSending] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [recordSecs, setRecordSecs] = useState(0);
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [replyTarget, setReplyTarget] = useState<CommMessageDTO | null>(null);
  const [activeMsgActionId, setActiveMsgActionId] = useState<string | null>(null);
  const [miniRowMenuId, setMiniRowMenuId] = useState<string | null>(null);
  const [showMiniArchived, setShowMiniArchived] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [typingNames, setTypingNames] = useState<Record<string, string>>({});
  const nativeApp = isNativeManageoApp();

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const threadListRef = useRef<HTMLDivElement | null>(null);
  const threadBottomRef = useRef<HTMLDivElement | null>(null);
  const pendingInitialScrollRef = useRef(true);
  const isNearBottomRef = useRef(true);
  const prevMiniListHeightRef = useRef<number>(0);
  const miniKeyboardPinUntilRef = useRef<number>(0);
  const miniKeyboardTimersRef = useRef<number[]>([]);
  const miniSwipeAxisRef = useRef<"pending" | "horizontal" | "vertical">("pending");
  const miniSwipeTriggeredRef = useRef(false);
  const miniSwipeMsgIdRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const emojiBtnRef = useRef<HTMLButtonElement | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const lastTypingAtRef = useRef(0);
  const sendingRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const miniMsgLongPressTimerRef = useRef<number | null>(null);
  const miniMsgLongPressTriggeredRef = useRef(false);
  const miniMsgOriginRef = useRef<{ x: number; y: number } | null>(null);
  const miniRowLongPressTimerRef = useRef<number | null>(null);
  const miniRowLongPressTriggeredRef = useRef(false);
  const miniRowOriginRef = useRef<{ x: number; y: number } | null>(null);

  const isOnMessagesPage = Boolean(pathname?.startsWith("/dashboard/messages"));

  const loadConversations = useCallback(async () => {
    try {
      const res = await fetch("/api/comm/conversations", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { conversations?: CommConversationDTO[] };
      if (data.conversations) {
        setConversations(data.conversations);
      }
    } catch {
      // Ignore transient errors
    }
  }, []);

  useEffect(() => {
    if (!miniChatOpen || isOnMessagesPage) return;
    let cancelled = false;
    const timer = window.setTimeout(() => setLoadingConvs(true), 0);
    void fetch("/api/comm/conversations", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { conversations?: CommConversationDTO[] } | null) => {
        if (!cancelled && data?.conversations) {
          setConversations(data.conversations);
        }
      })
      .catch(() => {})
      .finally(() => {
        window.clearTimeout(timer);
        if (!cancelled) setLoadingConvs(false);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [miniChatOpen, isOnMessagesPage]);

  useEffect(() => {
    if (!miniChatOpen) return;
    window.dispatchEvent(
      new CustomEvent("manageo-panel-opened", { detail: { panel: "mini_chat" } })
    );
  }, [miniChatOpen]);

  useEffect(() => {
    const onPanelOpened = (ev: Event) => {
      const customEv = ev as CustomEvent<{ panel?: string }>;
      if (customEv.detail?.panel && customEv.detail.panel !== "mini_chat") {
        closeMiniChat();
      }
    };
    const onHardwareBack = (ev: Event) => {
      if (!miniChatOpen) return;
      ev.preventDefault();
      if (activeMsgActionId) {
        setActiveMsgActionId(null);
      } else if (miniRowMenuId) {
        setMiniRowMenuId(null);
      } else if (emojiPickerOpen) {
        setEmojiPickerOpen(false);
      } else if (selectedId) {
        openMiniChat(null);
      } else {
        closeMiniChat();
      }
    };
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Element | null;
      if (target?.closest('[data-mini-row-menu="true"]')) return;
      setMiniRowMenuId(null);
    };
    window.addEventListener("manageo-panel-opened", onPanelOpened);
    window.addEventListener("manageo-hardware-back", onHardwareBack);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("manageo-panel-opened", onPanelOpened);
      window.removeEventListener("manageo-hardware-back", onHardwareBack);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [activeMsgActionId, closeMiniChat, emojiPickerOpen, miniChatOpen, miniRowMenuId, openMiniChat, selectedId]);

  const fetchThreadMessages = useCallback(
    async (convId: string, isCancelled?: () => boolean) => {
      setLoadingMsgs(true);
      setMsgLoadError(false);
      try {
        const res = await fetch(
          `/api/comm/conversations/${encodeURIComponent(convId)}/messages?limit=30`,
          { cache: "no-store" }
        );
        if (!res.ok) {
          if (!isCancelled?.()) setMsgLoadError(true);
          return;
        }
        const data = (await res.json()) as { messages?: CommMessageDTO[] };
        if (!isCancelled?.() && data?.messages) {
          setMessages(data.messages);
        }
        await fetch(`/api/comm/conversations/${encodeURIComponent(convId)}/read`, {
          method: "POST",
        })
          .then(() => refreshUnreadCount())
          .catch(() => {});
      } catch {
        if (!isCancelled?.()) setMsgLoadError(true);
      } finally {
        if (!isCancelled?.()) setLoadingMsgs(false);
      }
    },
    [refreshUnreadCount]
  );

  useEffect(() => {
    if (activeCall && !isMinimized && miniChatOpen) {
      const t = window.setTimeout(() => closeMiniChat(), 0);
      return () => window.clearTimeout(t);
    }
  }, [activeCall, isMinimized, miniChatOpen, closeMiniChat]);

  useEffect(() => {
    if (!miniChatOpen || isOnMessagesPage || !selectedId) {
      if (!isOnMessagesPage) {
        setActiveConversationId(null);
      }
      return;
    }
    let cancelled = false;
    pendingInitialScrollRef.current = true;
    isNearBottomRef.current = true;
    setActiveConversationId(selectedId);
    const resetTimer = window.setTimeout(() => {
      if (cancelled) return;
      setMessages([]);
      setReplyTarget(null);
      setComposerToolsExpanded(false);
      setActiveMsgActionId(null);
      void fetchThreadMessages(selectedId, () => cancelled);
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(resetTimer);
      if (!isOnMessagesPage) {
        setActiveConversationId(null);
      }
    };
  }, [miniChatOpen, isOnMessagesPage, selectedId, fetchThreadMessages, setActiveConversationId]);

  useEffect(() => {
    if (!miniChatOpen || isOnMessagesPage) return;
    const unsubscribe = subscribeToCommEvents((ev: CommRealtimeEvent) => {
      if (ev.type === "chat:message") {
        void loadConversations();
        if (ev.conversationId === selectedId) {
          setMessages((prev) =>
            prev.some((m) => m.id === ev.message.id) ? prev : [...prev, ev.message]
          );
          if (ev.message.senderId !== currentUser.id) {
            void fetch(
              `/api/comm/conversations/${encodeURIComponent(ev.conversationId)}/read`,
              { method: "POST" }
            ).catch(() => {});
          }
        }
      } else if (ev.type === "chat:message_updated" && ev.conversationId === selectedId) {
        setMessages((prev) =>
          prev.map((m) => (m.id === ev.message.id ? ev.message : m))
        );
      } else if (ev.type === "chat:message_deleted" && ev.conversationId === selectedId) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === ev.messageId
              ? { ...m, isDeleted: true, content: "", attachments: [], reactions: [] }
              : m
          )
        );
      } else if (
        ev.type === "chat:typing" &&
        ev.conversationId === selectedId &&
        ev.userId !== currentUser.id
      ) {
        setTypingNames((prev) => {
          const next = { ...prev };
          if (ev.isTyping) {
            next[ev.userId] = ev.userName;
          } else {
            delete next[ev.userId];
          }
          return next;
        });
        if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
        if (ev.isTyping) {
          typingTimerRef.current = window.setTimeout(() => {
            setTypingNames((prev) => {
              const next = { ...prev };
              delete next[ev.userId];
              return next;
            });
          }, 3500);
        }
      } else if (ev.type === "chat:read" && ev.conversationId === selectedId) {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === ev.conversationId && ev.userId === currentUser.id
              ? { ...c, unreadCount: 0 }
              : c
          )
        );
        setMessages((prev) =>
          prev.map((m) =>
            m.readBy.some((r) => r.userId === ev.userId)
              ? m
              : {
                  ...m,
                  readBy: [...m.readBy, { userId: ev.userId, readAt: ev.readAt }],
                }
          )
        );
      }
    });
    return () => {
      unsubscribe();
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
    };
  }, [miniChatOpen, isOnMessagesPage, selectedId, currentUser.id, loadConversations]);

  // Smoothly resize the mini composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (!draft) {
      el.style.height = "32px";
      el.style.overflowY = "hidden";
      return;
    }
    el.style.height = "0px";
    const maxHeight = 104;
    const nextHeight = Math.min(el.scrollHeight, maxHeight);
    el.style.height = `${Math.max(nextHeight, 32)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [draft, selectedId, composerToolsExpanded]);

  useEffect(() => {
    if (!miniChatOpen || !selectedId || loadingMsgs) return;
    const listEl = threadListRef.current;
    if (!listEl) return;

    if (pendingInitialScrollRef.current) {
      pendingInitialScrollRef.current = false;
      listEl.scrollTop = listEl.scrollHeight;
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        if (threadListRef.current) {
          threadListRef.current.scrollTop = threadListRef.current.scrollHeight;
        }
        raf2 = window.requestAnimationFrame(() => {
          if (threadListRef.current) {
            threadListRef.current.scrollTop = threadListRef.current.scrollHeight;
          }
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }

    const lastMsg = messages[messages.length - 1];
    if (isNearBottomRef.current || lastMsg?.senderId === currentUser.id) {
      listEl.scrollTo({ top: listEl.scrollHeight, behavior: "smooth" });
    }
  }, [loadingMsgs, messages, miniChatOpen, selectedId, currentUser.id]);

  const clearMiniKeyboardTimers = useCallback(() => {
    for (const tid of miniKeyboardTimersRef.current) {
      window.clearTimeout(tid);
    }
    miniKeyboardTimersRef.current = [];
  }, []);

  const pinMiniToLatestForKeyboard = useCallback(() => {
    const listEl = threadListRef.current;
    if (!listEl) return;
    const distFromBottom =
      listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
    if (!isNearBottomRef.current && distFromBottom >= 220) return;

    miniKeyboardPinUntilRef.current = Date.now() + 850;
    isNearBottomRef.current = true;
    clearMiniKeyboardTimers();

    const snap = () => {
      const el = threadListRef.current;
      if (!el || Date.now() > miniKeyboardPinUntilRef.current) return;
      el.scrollTop = el.scrollHeight;
      isNearBottomRef.current = true;
    };

    snap();
    window.requestAnimationFrame(snap);
    for (const delay of [100, 260, 450]) {
      const tid = window.setTimeout(snap, delay);
      miniKeyboardTimersRef.current.push(tid);
    }
  }, [clearMiniKeyboardTimers]);

  useEffect(() => {
    if (!miniChatOpen || !selectedId || loadingMsgs) return;
    const listEl = threadListRef.current;
    if (!listEl) return;

    prevMiniListHeightRef.current = listEl.clientHeight;

    const keepBottomIfNeeded = () => {
      const el = threadListRef.current;
      if (!el) return;
      const nextHeight = el.clientHeight;
      const prevHeight = prevMiniListHeightRef.current;
      const prevDistFromBottom =
        prevHeight > 0
          ? el.scrollHeight - el.scrollTop - prevHeight
          : el.scrollHeight - el.scrollTop - nextHeight;
      const withinPinWindow = Date.now() <= miniKeyboardPinUntilRef.current;
      const shrankNearBottom =
        prevHeight > 0 && nextHeight < prevHeight && prevDistFromBottom < 180;

      if (withinPinWindow || shrankNearBottom) {
        el.scrollTop = el.scrollHeight;
        isNearBottomRef.current = true;
      }
      prevMiniListHeightRef.current = nextHeight;
    };

    const cancelPinOnManualScroll = () => {
      miniKeyboardPinUntilRef.current = 0;
      clearMiniKeyboardTimers();
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        keepBottomIfNeeded();
      });
      ro.observe(listEl);
    }

    const vv = window.visualViewport;
    vv?.addEventListener("resize", keepBottomIfNeeded);
    window.addEventListener("resize", keepBottomIfNeeded);
    listEl.addEventListener("touchstart", cancelPinOnManualScroll, { passive: true });
    listEl.addEventListener("wheel", cancelPinOnManualScroll, { passive: true });

    return () => {
      ro?.disconnect();
      vv?.removeEventListener("resize", keepBottomIfNeeded);
      window.removeEventListener("resize", keepBottomIfNeeded);
      listEl.removeEventListener("touchstart", cancelPinOnManualScroll);
      listEl.removeEventListener("wheel", cancelPinOnManualScroll);
      clearMiniKeyboardTimers();
    };
  }, [clearMiniKeyboardTimers, loadingMsgs, miniChatOpen, selectedId]);

  useEffect(() => {
    if (!miniChatOpen || !selectedId || isOnMessagesPage) return;
    const raf = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [miniChatOpen, selectedId, isOnMessagesPage]);

  const stopVoiceRecording = useCallback(() => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.stop();
    } else {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
      }
      setRecordingVoice(false);
    }
  }, []);

  const startVoiceRecording = useCallback(async () => {
    if (!selectedId || recordingVoice || uploadingVoice) return;
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      voiceChunksRef.current = [];
      const mimeType =
        ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find(
          (m) => typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(m)
        ) || "";
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = rec;
      setRecordSecs(0);
      setRecordingVoice(true);
      recordTimerRef.current = window.setInterval(() => {
        setRecordSecs((s) => s + 1);
      }, 1000);

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) voiceChunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        const chunks = voiceChunksRef.current.splice(0);
        mediaRecorderRef.current = null;
        if (mediaStreamRef.current) {
          mediaStreamRef.current.getTracks().forEach((t) => t.stop());
          mediaStreamRef.current = null;
        }
        if (recordTimerRef.current) {
          window.clearInterval(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        setRecordingVoice(false);
        if (chunks.length === 0) return;

        setUploadingVoice(true);
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
          const fd = new FormData();
          fd.append("file", blob, `voice-note-${Date.now()}.webm`);
          const up = await fetch("/api/comm/upload", { method: "POST", body: fd });
          if (!up.ok) return;
          const upData = (await up.json()) as {
            url?: string;
            publicId?: string;
            resourceType?: string;
            originalFilename?: string;
          };
          if (!upData.url || !upData.publicId) return;
          const res = await fetch(
            `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                content: "",
                attachments: [
                  {
                    url: upData.url,
                    publicId: upData.publicId,
                    resourceType: upData.resourceType || "video",
                    originalFilename: upData.originalFilename || `voice-note-${Date.now()}.webm`,
                  },
                ],
              }),
            }
          );
          if (res.ok) {
            const data = (await res.json()) as { message?: CommMessageDTO };
            if (data.message) {
              setMessages((prev) =>
                prev.some((m) => m.id === data.message!.id)
                  ? prev
                  : [...prev, data.message!]
              );
            }
            void loadConversations();
          }
        } finally {
          setUploadingVoice(false);
        }
      };
      rec.start(250);
    } catch {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).ReactNativeWebView?.postMessage(
          JSON.stringify({ type: "manageo_request_media_permissions" })
        );
      } catch {
        // ignore
      }
      setRecordingVoice(false);
    }
  }, [loadConversations, recordingVoice, selectedId, uploadingVoice]);

  if (isOnMessagesPage) {
    return null;
  }

  const lastSeenOutgoingMsgId = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (
        m.senderId === currentUser.id &&
        !m.isDeleted &&
        m.readBy.some((r) => r.userId !== currentUser.id)
      ) {
        return m.id;
      }
    }
    return null;
  })();

  const selectedConversation =
    conversations.find((c) => c.id === selectedId) || null;
  const miniTheme = (() => {
    const t = selectedConversation?.theme;
    const presetDefaults: Record<
      string,
      { accentColor: string; bgGradient: string }
    > = {
      ocean: {
        accentColor: "#0284c7",
        bgGradient:
          "linear-gradient(160deg, rgba(14,165,233,0.14) 0%, rgba(30,58,138,0.08) 100%)",
      },
      sunset: {
        accentColor: "#ea580c",
        bgGradient:
          "linear-gradient(160deg, rgba(249,115,22,0.14) 0%, rgba(225,29,72,0.08) 100%)",
      },
      forest: {
        accentColor: "#059669",
        bgGradient:
          "linear-gradient(160deg, rgba(16,185,129,0.14) 0%, rgba(6,78,59,0.08) 100%)",
      },
      violet: {
        accentColor: "#7c3aed",
        bgGradient:
          "linear-gradient(160deg, rgba(139,92,246,0.14) 0%, rgba(67,56,202,0.08) 100%)",
      },
      rose: {
        accentColor: "#e11d48",
        bgGradient:
          "linear-gradient(160deg, rgba(244,63,94,0.14) 0%, rgba(159,18,57,0.08) 100%)",
      },
    };
    const p = t?.preset && presetDefaults[t.preset] ? presetDefaults[t.preset] : null;
    return {
      accentColor:
        t?.preset === "default" ? undefined : t?.accentColor || p?.accentColor,
      bgGradient:
        t?.preset === "default" ? undefined : t?.bgGradient || p?.bgGradient,
      bgImageUrl: t?.bgImageUrl || undefined,
      bgImagePublicId: t?.bgImagePublicId || undefined,
      bgOpacity: typeof t?.bgOpacity === "number" ? t.bgOpacity : 0.45,
      bgBlur: typeof t?.bgBlur === "number" ? t.bgBlur : 0,
      bgFit: t?.bgFit === "contain" ? ("contain" as const) : ("cover" as const),
      bgPosition:
        t?.bgPosition === "top" || t?.bgPosition === "bottom"
          ? t.bgPosition
          : ("center" as const),
    };
  })();
  const peer =
    selectedConversation && selectedConversation.type === "direct"
      ? selectedConversation.participants.find((p) => p.userId !== currentUser.id)
      : null;
  const peerOnline = peer
    ? presenceOverrides[peer.userId] !== undefined
      ? presenceOverrides[peer.userId]
      : peer.online
    : false;

  const archivedMiniConvs = conversations.filter((c) => {
    if (!c.isArchived || c.requestStatus === "declined") return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    if (c.type === "direct" && (c.isBlockedByMe || c.isBlockedByPeer)) {
      return false;
    }
    return (
      c.name.toLowerCase().includes(q) ||
      c.participants.some((p) => p.name.toLowerCase().includes(q))
    );
  });

  const filteredConvs = conversations.filter((c) => {
    if (c.isArchived || c.requestStatus === "declined") return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    if (c.type === "direct" && (c.isBlockedByMe || c.isBlockedByPeer)) {
      return false;
    }
    return (
      c.name.toLowerCase().includes(q) ||
      c.participants.some((p) => p.name.toLowerCase().includes(q))
    );
  });

  const handleMiniToggleConv = async (
    conv: CommConversationDTO,
    patch: { pinned?: boolean; muted?: boolean; archived?: boolean }
  ) => {
    setMiniRowMenuId(null);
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
    if (patch.archived && selectedId === conv.id) {
      openMiniChat(null);
    }
    try {
      await fetch(`/api/comm/conversations/${encodeURIComponent(conv.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
    } finally {
      void loadConversations();
    }
  };

  const emitTyping = (convId: string, isTyping: boolean) => {
    const now = Date.now();
    if (isTyping && now - lastTypingAtRef.current < 1800) return;
    lastTypingAtRef.current = now;
    void fetch(`/api/comm/conversations/${encodeURIComponent(convId)}/typing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isTyping }),
    }).catch(() => {});
  };

  const handleSendText = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const content = draft.trim();
    if (!selectedId || !content || sendingRef.current) return;
    const currentReply = replyTarget;
    sendingRef.current = true;

    // Synchronously clear & refocus inside user gesture so Android/iOS keyboard NEVER dismisses
    setDraft("");
    setComposerToolsExpanded(false);
    setReplyTarget(null);
    setEmojiPickerOpen(false);
    textareaRef.current?.focus({ preventScroll: true });
    setSending(true);
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content,
            ...(currentReply ? { replyToMessageId: currentReply.id } : {}),
          }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as { message?: CommMessageDTO };
        emitTyping(selectedId, false);
        if (data.message) {
          setMessages((prev) =>
            prev.some((m) => m.id === data.message!.id)
              ? prev
              : [...prev, data.message!]
          );
        }
        void loadConversations();
      } else {
        setDraft(content);
        if (currentReply) setReplyTarget(currentReply);
      }
    } catch {
      setDraft(content);
      if (currentReply) setReplyTarget(currentReply);
    } finally {
      sendingRef.current = false;
      setSending(false);
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus({ preventScroll: true });
      });
    }
  };

  const handleMiniDeleteMsg = async (msgId: string) => {
    if (!selectedId) return;
    setActiveMsgActionId(null);
    const res = await fetch(
      `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages/${encodeURIComponent(msgId)}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: "me" }),
      }
    );
    if (res.ok) {
      setMessages((prev) => prev.filter((m) => m.id !== msgId));
    }
  };

  const handleInsertEmoji = (emoji: string) => {
    const textarea = textareaRef.current;
    if (!textarea) {
      setDraft((prev) => prev + emoji);
      return;
    }
    const start = textarea.selectionStart ?? draft.length;
    const end = textarea.selectionEnd ?? draft.length;
    setDraft((prev) => prev.slice(0, start) + emoji + prev.slice(end));
    if (selectedId) emitTyping(selectedId, true);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      const nextPos = start + emoji.length;
      el.focus();
      el.setSelectionRange(nextPos, nextPos);
    });
  };

  const handleUploadImageFile = async (file: File) => {
    if (!selectedId || uploadingImage) return;
    setUploadingImage(true);
    try {
      const fd = new FormData();
      fd.append("file", file, file.name || `image-${Date.now()}.png`);
      const up = await fetch("/api/comm/upload", { method: "POST", body: fd });
      if (!up.ok) return;
      const upData = (await up.json()) as {
        url?: string;
        publicId?: string;
        resourceType?: string;
        originalFilename?: string;
      };
      if (!upData.url || !upData.publicId) return;
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content: draft.trim(),
            attachments: [
              {
                url: upData.url,
                publicId: upData.publicId,
                resourceType: upData.resourceType || "image",
                originalFilename: upData.originalFilename || file.name,
              },
            ],
          }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as { message?: CommMessageDTO };
        setDraft("");
        if (data.message) {
          setMessages((prev) =>
            prev.some((m) => m.id === data.message!.id)
              ? prev
              : [...prev, data.message!]
          );
        }
      }
    } finally {
      setUploadingImage(false);
    }
  };

  const activeTypingList = Object.values(typingNames);

  if (!floatingChatEnabled || isOnMessagesPage) {
    return null;
  }

  const anchorSideClass =
    floatingChatPosition === "left"
      ? "left-4 md:left-[17.5rem]"
      : "right-[104px] md:right-[128px]";
  const windowSideClass =
    floatingChatPosition === "left"
      ? "md:left-[17.5rem] md:right-auto"
      : "md:right-6 md:left-auto";
  const mobileVisClass = floatingChatHideOnMobile ? "hidden md:flex" : "flex";

  return (
    <>
      {/* Floating Messenger Chat-Head (aligned cleanly with AI Assistant baseline) */}
      {!miniChatOpen && chatHeadPeer ? (
        <div
          data-manageo-floating-pill="true"
          className={`fixed bottom-[calc(4.75rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] md:bottom-6 ${anchorSideClass} ${mobileVisClass} z-[55] items-center gap-1.5 max-w-[calc(100vw-120px)] md:max-w-[310px] ${
            floatingChatPosition === "left" ? "flex-row-reverse" : "flex-row"
          }`}
        >
          <button
            type="button"
            onClick={() => openMiniChat(chatHeadPeer.conversationId)}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-2xl border border-stitch-primary/40 bg-surface-container-high/95 px-3 py-1.5 text-left shadow-xl backdrop-blur-md transition hover:bg-surface-container-highest active:scale-95"
          >
            <div translate="no" className="notranslate min-w-0 flex-1">
              <p className="truncate text-[11px] font-bold text-stitch-primary">
                {chatHeadPeer.senderName}
              </p>
              <p className="truncate text-[11px] text-on-surface">
                {chatHeadPeer.preview}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => openMiniChat(chatHeadPeer.conversationId)}
            aria-label={`Open chat with ${chatHeadPeer.senderName}`}
            className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 border-stitch-primary bg-surface-container-high shadow-[0_10px_28px_rgba(0,0,0,0.34)] transition-transform hover:scale-105 active:scale-95"
          >
            <CommAvatar
              name={chatHeadPeer.senderName}
              userId={chatHeadPeer.senderId}
              avatarUrl={chatHeadPeer.senderAvatarUrl}
              online={presenceOverrides[chatHeadPeer.senderId] ?? true}
              size="sm"
            />
            {unreadMessagesCount > 0 && (
              <span className="absolute -bottom-1 -right-1 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full border-2 border-stitch-surface bg-stitch-primary px-1 text-[10px] font-bold text-on-primary">
                {unreadMessagesCount > 99 ? "99+" : unreadMessagesCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              dismissChatHead();
            }}
            aria-label="Dismiss chat head"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-outline-variant/60 bg-surface-container-highest text-on-surface shadow-sm hover:bg-error hover:text-on-error"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          data-manageo-floating-pill="true"
          onClick={() => {
            if (miniChatOpen) {
              closeMiniChat();
            } else {
              openMiniChat(selectedId);
            }
          }}
          aria-label="Toggle Quick Messenger"
          title="Quick Messenger"
          className={`fixed bottom-[calc(4.75rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] md:bottom-6 ${anchorSideClass} z-[55] h-11 items-center justify-center gap-2 rounded-full border border-outline-variant/60 bg-surface-container-high px-3.5 sm:px-4 text-on-surface font-bold leading-none shadow-[0_8px_24px_rgba(0,0,0,0.28)] ring-1 ring-outline-variant/40 hover:bg-surface-container-highest active:scale-95 transition-all ${
            miniChatOpen
              ? "hidden md:flex"
              : floatingChatHideOnMobile
                ? "hidden md:flex"
                : "flex"
          }`}
        >
          {miniChatOpen ? (
            <X className="h-4 w-4 shrink-0" />
          ) : (
            <MessageCircle className="h-4 w-4 shrink-0 text-stitch-primary" />
          )}
          <span className="text-xs font-bold leading-none tracking-wide">
            {miniChatOpen ? "Close" : "Chat"}
          </span>
          {unreadMessagesCount > 0 && !miniChatOpen && (
            <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-stitch-primary px-1 text-[10px] font-bold text-on-primary">
              {unreadMessagesCount > 99 ? "99+" : unreadMessagesCount}
            </span>
          )}
        </button>
      )}

      {miniChatOpen && (
        <aside
          aria-label="Quick Messenger Window"
          className={`fixed inset-x-2 top-[calc(0.5rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] bottom-auto h-[calc(var(--manageo-vvh,100dvh)-1rem-var(--safe-area-top,env(safe-area-inset-top,0px))-var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] md:inset-auto md:top-auto md:bottom-20 ${windowSideClass} z-[70] flex md:h-[min(560px,calc(100dvh-6.5rem))] md:min-h-[220px] w-auto md:w-[min(360px,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-outline-variant/60 bg-surface-container-low text-on-surface shadow-2xl animate-manageo-page-enter`}
        >
          {/* Window Header */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-outline-variant/40 bg-surface-container px-3 py-2.5">
            {selectedId ? (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openMiniChat(null)}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-on-surface hover:bg-surface-container-highest"
                    aria-label="Back to mini chat list"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <CommAvatar
                    name={
                      selectedConversation?.name ||
                      (chatHeadPeer?.conversationId === selectedId
                        ? chatHeadPeer.senderName
                        : "Chat")
                    }
                    userId={
                      peer?.userId ||
                      selectedConversation?.id ||
                      (chatHeadPeer?.conversationId === selectedId
                        ? chatHeadPeer.senderId
                        : selectedId)
                    }
                    avatarUrl={
                      peer?.avatarUrl ||
                      (chatHeadPeer?.conversationId === selectedId
                        ? chatHeadPeer.senderAvatarUrl
                        : undefined)
                    }
                    isGroup={selectedConversation?.type === "group"}
                    online={peerOnline}
                    size="sm"
                  />
                  <div className="min-w-0">
                    <p
                      translate="no"
                      className="notranslate truncate text-xs font-bold text-on-surface"
                    >
                      {selectedConversation?.name ||
                        (chatHeadPeer?.conversationId === selectedId
                          ? chatHeadPeer.senderName
                          : "Conversation")}
                    </p>
                    <p className="truncate text-[10px] text-on-surface-variant">
                      {activeTypingList.length > 0
                        ? "typing…"
                        : selectedConversation?.type === "group"
                          ? `${selectedConversation.participants.length} members`
                          : selectedConversation
                            ? peerOnline
                              ? "Online"
                              : "Offline"
                            : "Loading thread…"}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={Boolean(activeCall) || isJoiningCall || !selectedConversation}
                    onClick={() =>
                      selectedConversation &&
                      void startConversationCall(selectedConversation.id, "audio", {
                        callCategory: selectedConversation.isWorkspaceChannel
                          ? "professional"
                          : "direct",
                        workspaceId: selectedConversation.workspaceId,
                      })
                    }
                    className="flex h-8 w-8 items-center justify-center rounded-xl text-on-surface hover:bg-surface-container-highest disabled:opacity-40"
                    title="Start audio call"
                    aria-label="Start audio call"
                  >
                    <Phone className="h-3.5 w-3.5 text-stitch-primary" />
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(activeCall) || isJoiningCall || !selectedConversation}
                    onClick={() =>
                      selectedConversation &&
                      void startConversationCall(selectedConversation.id, "video", {
                        callCategory: selectedConversation.isWorkspaceChannel
                          ? "professional"
                          : "direct",
                        workspaceId: selectedConversation.workspaceId,
                      })
                    }
                    className="flex h-8 w-8 items-center justify-center rounded-xl text-on-surface hover:bg-surface-container-highest disabled:opacity-40"
                    title="Start video call"
                    aria-label="Start video call"
                  >
                    <Video className="h-3.5 w-3.5 text-stitch-primary" />
                  </button>
                  {!nativeApp && (
                    <button
                      type="button"
                      onClick={() => {
                        void openFloatingChatPopout(selectedConversation?.id || selectedId);
                      }}
                      className="hidden sm:flex h-8 w-8 items-center justify-center rounded-xl text-on-surface-variant hover:bg-surface-container-highest hover:text-stitch-primary"
                      title="Pop out Always-on-Top Floating Window"
                      aria-label="Pop out Always-on-Top Floating Window"
                    >
                      <PictureInPicture2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <Link
                    href={`/dashboard/messages?chat=${encodeURIComponent(selectedId)}`}
                    onClick={() => closeMiniChat()}
                    className="flex h-8 w-8 items-center justify-center rounded-xl text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
                    title="Open full Messenger"
                    aria-label="Open full Messenger"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </Link>
                  <button
                    type="button"
                    onClick={() => closeMiniChat()}
                    className="flex h-8 w-8 items-center justify-center rounded-xl text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
                    aria-label="Close mini messenger"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-primary-container text-on-primary-container">
                    <MessageCircle className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="text-xs font-bold text-on-surface">
                      Quick Messenger
                    </h3>
                    <p className="text-[10px] text-on-surface-variant">
                      {unreadMessagesCount > 0
                        ? `${unreadMessagesCount} unread`
                        : "Real-time sync"}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setAutoPopChatHeadEnabled(!autoPopChatHeadEnabled)}
                    className={`flex h-8 w-8 items-center justify-center rounded-xl transition hover:bg-surface-container-highest ${
                      autoPopChatHeadEnabled
                        ? "text-stitch-primary"
                        : "text-on-surface-variant"
                    }`}
                    title={
                      autoPopChatHeadEnabled
                        ? "Auto-pop Chat Head ON (tap to pause)"
                        : "Auto-pop Chat Head OFF (tap to enable)"
                    }
                    aria-label="Toggle auto-pop chat head"
                  >
                    {autoPopChatHeadEnabled ? (
                      <Bell className="h-3.5 w-3.5" />
                    ) : (
                      <BellOff className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {!nativeApp && (
                    <button
                      type="button"
                      onClick={() => {
                        void openFloatingChatPopout(selectedId);
                      }}
                      className="hidden sm:flex h-8 w-8 items-center justify-center rounded-xl text-on-surface-variant hover:bg-surface-container-highest hover:text-stitch-primary"
                      title="Pop out Always-on-Top Floating Window"
                      aria-label="Pop out Always-on-Top Floating Window"
                    >
                      <PictureInPicture2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <Link
                    href="/dashboard/messages"
                    onClick={() => closeMiniChat()}
                    className="flex h-8 w-8 items-center justify-center rounded-xl text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
                    title="Open full Messenger"
                    aria-label="Open full Messenger"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </Link>
                  <button
                    type="button"
                    onClick={() => closeMiniChat()}
                    className="flex h-8 w-8 items-center justify-center rounded-xl text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
                    aria-label="Close mini messenger"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Body: Inbox or Compact Thread */}
          {!selectedId ? (
            <div className="flex flex-1 flex-col overflow-hidden">
              <div className="border-b border-outline-variant/30 p-2.5">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-on-surface-variant" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search chats..."
                    className="w-full rounded-xl border border-outline-variant/50 bg-surface-container py-1.5 pl-8 pr-3 text-[16px] sm:text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-1.5">
                {loadingConvs && conversations.length === 0 ? (
                  <div className="flex h-full items-center justify-center">
                    <Loader2 className="h-5 w-5 animate-spin text-stitch-primary" />
                  </div>
                ) : filteredConvs.length === 0 && archivedMiniConvs.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center px-4 text-center text-xs text-on-surface-variant">
                    <MessageCircle className="mb-2 h-7 w-7 opacity-50" />
                    <p>No conversations yet.</p>
                    <Link
                      href="/dashboard/messages"
                      onClick={() => closeMiniChat()}
                      className="mt-2 font-semibold text-stitch-primary hover:underline"
                    >
                      Open full Messages &amp; Meet
                    </Link>
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {archivedMiniConvs.length > 0 && (
                      <div className="mb-1.5 rounded-xl border border-outline-variant/40 bg-surface-container/60 p-1">
                        <button
                          type="button"
                          onClick={() => setShowMiniArchived((v) => !v)}
                          className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[11px] font-semibold text-on-surface hover:bg-surface-container"
                        >
                          <span className="flex items-center gap-1.5">
                            <Archive className="h-3 w-3 text-stitch-primary" />
                            <span>Archived ({archivedMiniConvs.length})</span>
                          </span>
                          <span className="text-[10px] text-stitch-primary">
                            {showMiniArchived ? "Hide" : "Open"}
                          </span>
                        </button>
                        {showMiniArchived && (
                          <div className="mt-1 space-y-1 border-t border-outline-variant/30 pt-1">
                            {archivedMiniConvs.map((aconv) => {
                              const aPeer =
                                aconv.type === "direct"
                                  ? aconv.participants.find((p) => p.userId !== currentUser.id)
                                  : null;
                              return (
                                <div
                                  key={aconv.id}
                                  className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-container"
                                >
                                  <button
                                    type="button"
                                    onClick={() => openMiniChat(aconv.id)}
                                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                  >
                                    <CommAvatar
                                      name={aconv.name}
                                      userId={aPeer?.userId || aconv.id}
                                      avatarUrl={aPeer?.avatarUrl}
                                      isGroup={aconv.type === "group"}
                                      size="sm"
                                    />
                                    <span className="truncate text-xs font-semibold text-on-surface">
                                      {aconv.name}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleMiniToggleConv(aconv, { archived: false })
                                    }
                                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-outline-variant/50 bg-surface-container-high px-2 py-1 text-[10px] font-semibold text-on-surface"
                                  >
                                    <ArchiveRestore className="h-3 w-3" />
                                    <span>Restore</span>
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {filteredConvs.map((conv) => {
                      const cMyEntry = conv.participants.find(
                        (p) => p.userId === currentUser.id
                      );
                      const cPeer =
                        conv.type === "direct"
                          ? conv.participants.find((p) => p.userId !== currentUser.id)
                          : null;
                      const online = cPeer
                        ? presenceOverrides[cPeer.userId] !== undefined
                          ? presenceOverrides[cPeer.userId]
                          : cPeer.online
                        : false;
                      const rowActionsOpen = miniRowMenuId === conv.id;
                      return (
                        <div key={conv.id} className="space-y-1">
                          <div
                            role="button"
                            tabIndex={0}
                            style={{ WebkitTouchCallout: "none" }}
                            onContextMenu={(ev) => {
                              ev.preventDefault();
                              ev.stopPropagation();
                              if (miniRowLongPressTimerRef.current !== null) {
                                window.clearTimeout(miniRowLongPressTimerRef.current);
                                miniRowLongPressTimerRef.current = null;
                              }
                              miniRowLongPressTriggeredRef.current = true;
                              if (typeof navigator !== "undefined" && navigator.vibrate) {
                                navigator.vibrate(15);
                              }
                              setMiniRowMenuId(conv.id);
                            }}
                            onClickCapture={(ev) => {
                              if (miniRowLongPressTriggeredRef.current) {
                                ev.preventDefault();
                                ev.stopPropagation();
                                miniRowLongPressTriggeredRef.current = false;
                              }
                            }}
                            onTouchStart={(ev) => {
                              if (miniRowLongPressTimerRef.current !== null) {
                                window.clearTimeout(miniRowLongPressTimerRef.current);
                              }
                              miniRowLongPressTriggeredRef.current = false;
                              const t = ev.touches[0];
                              miniRowOriginRef.current = t ? { x: t.clientX, y: t.clientY } : null;
                              miniRowLongPressTimerRef.current = window.setTimeout(() => {
                                miniRowLongPressTriggeredRef.current = true;
                                if (typeof navigator !== "undefined" && navigator.vibrate) {
                                  navigator.vibrate(15);
                                }
                                setMiniRowMenuId(conv.id);
                              }, 360);
                            }}
                            onTouchMove={(ev) => {
                              const o = miniRowOriginRef.current;
                              const t = ev.touches[0];
                              if (o && t && Math.hypot(t.clientX - o.x, t.clientY - o.y) < 12) {
                                return;
                              }
                              if (miniRowLongPressTimerRef.current !== null) {
                                window.clearTimeout(miniRowLongPressTimerRef.current);
                                miniRowLongPressTimerRef.current = null;
                              }
                            }}
                            onTouchEnd={() => {
                              if (miniRowLongPressTimerRef.current !== null) {
                                window.clearTimeout(miniRowLongPressTimerRef.current);
                                miniRowLongPressTimerRef.current = null;
                              }
                              miniRowOriginRef.current = null;
                            }}
                            onTouchCancel={() => {
                              if (miniRowLongPressTimerRef.current !== null) {
                                window.clearTimeout(miniRowLongPressTimerRef.current);
                                miniRowLongPressTimerRef.current = null;
                              }
                              miniRowLongPressTriggeredRef.current = false;
                              miniRowOriginRef.current = null;
                            }}
                            onClick={() => {
                              if (miniRowLongPressTriggeredRef.current) {
                                miniRowLongPressTriggeredRef.current = false;
                                return;
                              }
                              setMiniRowMenuId(null);
                              openMiniChat(conv.id);
                            }}
                            onKeyDown={(ev) => {
                              if (ev.key === "Enter" || ev.key === " ") {
                                ev.preventDefault();
                                openMiniChat(conv.id);
                              }
                            }}
                            className="group flex w-full cursor-pointer select-none items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-surface-container"
                          >
                            <CommAvatar
                              name={conv.name}
                              userId={cPeer?.userId || conv.id}
                              avatarUrl={cPeer?.avatarUrl}
                              isGroup={conv.type === "group"}
                              online={online}
                              size="sm"
                            />
                            <div translate="no" className="notranslate min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-xs font-semibold text-on-surface">
                                  {conv.name}
                                </span>
                                <span className="shrink-0 text-[10px] text-on-surface-variant">
                                  {formatShortTime(conv.lastMessageAt)}
                                </span>
                              </div>
                              <div className="mt-0.5 flex items-center justify-between gap-2">
                                <p className="truncate text-[11px] text-on-surface-variant">
                                  {conv.lastMessage?.text || "No messages yet"}
                                </p>
                                <div className="flex shrink-0 items-center gap-1">
                                  {conv.unreadCount > 0 && (
                                    <span className="inline-flex h-4 min-w-[16px] shrink-0 items-center justify-center rounded-full bg-stitch-primary px-1 text-[10px] font-bold text-on-primary">
                                      {conv.unreadCount}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    data-mini-row-menu="true"
                                    onPointerDown={(ev) => ev.stopPropagation()}
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      setMiniRowMenuId((cur) =>
                                        cur === conv.id ? null : conv.id
                                      );
                                    }}
                                    aria-label="Conversation actions"
                                    className="flex h-6 w-6 items-center justify-center rounded-full text-on-surface-variant opacity-75 hover:bg-surface-container-highest"
                                  >
                                    <MoreVertical className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                          {rowActionsOpen && (
                            <div
                              data-mini-row-menu="true"
                              onPointerDown={(ev) => ev.stopPropagation()}
                              className="mx-1 flex items-center gap-1 rounded-xl border border-outline-variant/50 bg-surface-container-high p-1 text-[11px] font-semibold text-on-surface shadow-sm"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  void handleMiniToggleConv(conv, {
                                    pinned: !cMyEntry?.pinned,
                                  })
                                }
                                className="flex flex-1 items-center justify-center gap-1 rounded-lg py-1.5 hover:bg-surface-container-highest"
                              >
                                {cMyEntry?.pinned ? (
                                  <PinOff className="h-3 w-3 text-stitch-primary" />
                                ) : (
                                  <Pin className="h-3 w-3" />
                                )}
                                <span>{cMyEntry?.pinned ? "Unpin" : "Pin"}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleMiniToggleConv(conv, {
                                    muted: !cMyEntry?.muted,
                                  })
                                }
                                className="flex flex-1 items-center justify-center gap-1 rounded-lg py-1.5 hover:bg-surface-container-highest"
                              >
                                {cMyEntry?.muted ? (
                                  <Bell className="h-3 w-3 text-stitch-primary" />
                                ) : (
                                  <BellOff className="h-3 w-3" />
                                )}
                                <span>{cMyEntry?.muted ? "Unmute" : "Mute"}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleMiniToggleConv(conv, {
                                    archived: !conv.isArchived,
                                  })
                                }
                                className="flex flex-1 items-center justify-center gap-1 rounded-lg py-1.5 hover:bg-surface-container-highest"
                              >
                                <Archive className="h-3 w-3" />
                                <span>{conv.isArchived ? "Unarchive" : "Archive"}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              <div
                style={
                  miniTheme.bgGradient
                    ? { backgroundImage: miniTheme.bgGradient }
                    : undefined
                }
                className="relative flex-1 overflow-hidden"
              >
                {(miniTheme.bgImagePublicId || miniTheme.bgImageUrl) && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 overflow-hidden"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={buildAssetProxyUrl(
                        miniTheme.bgImagePublicId,
                        miniTheme.bgImageUrl,
                        { resourceType: "image" }
                      )}
                      alt=""
                      style={{
                        opacity: miniTheme.bgOpacity,
                        filter:
                          miniTheme.bgBlur > 0
                            ? `blur(${miniTheme.bgBlur}px)`
                            : undefined,
                        transform:
                          miniTheme.bgBlur > 0 ? "scale(1.06)" : undefined,
                      }}
                      className={`h-full w-full ${
                        miniTheme.bgFit === "contain" ? "object-contain" : "object-cover"
                      } ${
                        miniTheme.bgPosition === "top"
                          ? "object-top"
                          : miniTheme.bgPosition === "bottom"
                            ? "object-bottom"
                            : "object-center"
                      }`}
                    />
                    <div className="absolute inset-0 bg-surface/35" />
                  </div>
                )}
                <div
                  ref={threadListRef}
                  translate="no"
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    if (Date.now() <= miniKeyboardPinUntilRef.current) {
                      el.scrollTop = el.scrollHeight;
                      isNearBottomRef.current = true;
                      return;
                    }
                    isNearBottomRef.current =
                      el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                  }}
                  className="notranslate relative z-10 h-full space-y-2 overflow-x-hidden overflow-y-auto px-3 py-2.5"
                >
                {loadingMsgs && messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center">
                    <Loader2 className="h-5 w-5 animate-spin text-stitch-primary" />
                  </div>
                ) : msgLoadError && messages.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-on-surface-variant">
                    <p>Could not load messages.</p>
                    <button
                      type="button"
                      onClick={() => selectedId && void fetchThreadMessages(selectedId)}
                      className="inline-flex items-center gap-1 rounded-xl bg-stitch-primary px-3 py-1.5 text-xs font-bold text-on-primary"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Retry
                    </button>
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-center text-xs text-on-surface-variant">
                    Say hello to start chatting!
                  </div>
                ) : (
                  messages.map((msg) => {
                    const isMine = msg.senderId === currentUser.id;
                    const isSeenByOther = msg.readBy.some(
                      (r) => r.userId !== currentUser.id
                    );
                    const isLatestSeen = isMine && lastSeenOutgoingMsgId === msg.id;
                    const actionsOpen = activeMsgActionId === msg.id;
                    const swipeOffset =
                      swipeMsgState && swipeMsgState.id === msg.id ? swipeMsgState.offset : 0;
                    return (
                      <div
                        key={msg.id}
                        style={
                          swipeOffset > 0
                            ? {
                                transform: `translateX(${swipeOffset}px)`,
                                transition: "none",
                              }
                            : { transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)" }
                        }
                        className={`group relative flex touch-pan-y flex-col ${isMine ? "items-end" : "items-start"}`}
                      >
                        {swipeOffset > 4 && (
                          <div
                            aria-hidden="true"
                            style={{
                              opacity: Math.min(1, swipeOffset / 44),
                              transform: `translateY(-50%) scale(${
                                swipeOffset >= 48
                                  ? 1.1
                                  : 0.65 + 0.35 * Math.min(1, swipeOffset / 48)
                              })`,
                            }}
                            className={`pointer-events-none absolute -left-8 top-1/2 flex h-6 w-6 items-center justify-center rounded-full shadow-xs ${
                              swipeOffset >= 48
                                ? "bg-stitch-primary text-on-primary"
                                : "bg-surface-container-high text-stitch-primary"
                            }`}
                          >
                            <Reply className="h-3 w-3" />
                          </div>
                        )}
                        {!isMine && selectedConversation?.type === "group" && (
                          <span className="mb-0.5 px-1 text-[10px] font-semibold text-on-surface-variant">
                            {msg.senderName}
                          </span>
                        )}
                        <div
                          onContextMenu={(ev) => {
                            if (msg.isDeleted) return;
                            ev.preventDefault();
                            ev.stopPropagation();
                            if (miniMsgLongPressTimerRef.current !== null) {
                              window.clearTimeout(miniMsgLongPressTimerRef.current);
                              miniMsgLongPressTimerRef.current = null;
                            }
                            miniMsgLongPressTriggeredRef.current = true;
                            if (typeof navigator !== "undefined" && navigator.vibrate) {
                              navigator.vibrate(15);
                            }
                            setActiveMsgActionId(msg.id);
                          }}
                          onClickCapture={(ev) => {
                            if (miniMsgLongPressTriggeredRef.current) {
                              ev.preventDefault();
                              ev.stopPropagation();
                              miniMsgLongPressTriggeredRef.current = false;
                            }
                          }}
                          onTouchStart={(ev) => {
                            if (msg.isDeleted) return;
                            if (miniMsgLongPressTimerRef.current !== null) {
                              window.clearTimeout(miniMsgLongPressTimerRef.current);
                            }
                            miniMsgLongPressTriggeredRef.current = false;
                            miniSwipeAxisRef.current = "pending";
                            miniSwipeTriggeredRef.current = false;
                            miniSwipeMsgIdRef.current = msg.id;
                            const t = ev.touches[0];
                            miniMsgOriginRef.current = t ? { x: t.clientX, y: t.clientY } : null;
                            miniMsgLongPressTimerRef.current = window.setTimeout(() => {
                              miniMsgLongPressTriggeredRef.current = true;
                              if (typeof navigator !== "undefined" && navigator.vibrate) {
                                navigator.vibrate(15);
                              }
                              setActiveMsgActionId(msg.id);
                            }, 360);
                          }}
                          onTouchMove={(ev) => {
                            const o = miniMsgOriginRef.current;
                            const t = ev.touches[0];
                            if (!o || !t) {
                              if (miniMsgLongPressTimerRef.current !== null) {
                                window.clearTimeout(miniMsgLongPressTimerRef.current);
                                miniMsgLongPressTimerRef.current = null;
                              }
                              return;
                            }
                            const dx = t.clientX - o.x;
                            const dy = t.clientY - o.y;
                            if (Math.hypot(dx, dy) > 10 && miniMsgLongPressTimerRef.current !== null) {
                              window.clearTimeout(miniMsgLongPressTimerRef.current);
                              miniMsgLongPressTimerRef.current = null;
                            }
                            if (miniSwipeAxisRef.current === "pending" && Math.hypot(dx, dy) >= 10) {
                              miniSwipeAxisRef.current =
                                dx > 8 && dx > Math.abs(dy) * 1.25 ? "horizontal" : "vertical";
                            }
                            if (
                              miniSwipeAxisRef.current === "horizontal" &&
                              miniSwipeMsgIdRef.current === msg.id &&
                              !msg.isDeleted
                            ) {
                              const raw = Math.max(0, dx);
                              const damped = raw <= 48 ? raw : 48 + (raw - 48) * 0.35;
                              const clamped = Math.min(64, Math.round(damped));
                              setSwipeMsgState({ id: msg.id, offset: clamped });
                              if (clamped >= 48 && !miniSwipeTriggeredRef.current) {
                                miniSwipeTriggeredRef.current = true;
                                if (typeof navigator !== "undefined" && navigator.vibrate) {
                                  navigator.vibrate(15);
                                }
                              } else if (clamped < 36 && miniSwipeTriggeredRef.current) {
                                miniSwipeTriggeredRef.current = false;
                              }
                            }
                          }}
                          onTouchEnd={() => {
                            if (miniMsgLongPressTimerRef.current !== null) {
                              window.clearTimeout(miniMsgLongPressTimerRef.current);
                              miniMsgLongPressTimerRef.current = null;
                            }
                            if (
                              miniSwipeTriggeredRef.current &&
                              miniSwipeMsgIdRef.current === msg.id &&
                              !msg.isDeleted
                            ) {
                              setReplyTarget(msg);
                              setActiveMsgActionId(null);
                              textareaRef.current?.focus({ preventScroll: true });
                            }
                            miniSwipeAxisRef.current = "pending";
                            miniSwipeTriggeredRef.current = false;
                            miniSwipeMsgIdRef.current = null;
                            miniMsgOriginRef.current = null;
                            setSwipeMsgState(null);
                          }}
                          onTouchCancel={() => {
                            if (miniMsgLongPressTimerRef.current !== null) {
                              window.clearTimeout(miniMsgLongPressTimerRef.current);
                              miniMsgLongPressTimerRef.current = null;
                            }
                            miniMsgLongPressTriggeredRef.current = false;
                            miniSwipeAxisRef.current = "pending";
                            miniSwipeTriggeredRef.current = false;
                            miniSwipeMsgIdRef.current = null;
                            miniMsgOriginRef.current = null;
                            setSwipeMsgState(null);
                          }}
                          onClick={() => {
                            if (miniMsgLongPressTriggeredRef.current) {
                              miniMsgLongPressTriggeredRef.current = false;
                              return;
                            }
                            if (!msg.isDeleted) {
                              setActiveMsgActionId((cur) => (cur === msg.id ? null : msg.id));
                            }
                          }}
                          style={
                            isMine && miniTheme.accentColor
                              ? {
                                  backgroundColor: miniTheme.accentColor,
                                  color: "#ffffff",
                                  WebkitTouchCallout: "none",
                                }
                              : { WebkitTouchCallout: "none" }
                          }
                          className={`max-w-[85%] cursor-pointer select-none rounded-2xl px-3 py-1.5 text-[14px] sm:text-xs shadow-xs ${
                            isMine
                              ? miniTheme.accentColor
                                ? "rounded-br-sm"
                                : "rounded-br-sm bg-stitch-primary text-on-primary"
                              : "rounded-bl-sm bg-surface-container-high text-on-surface"
                          }`}
                        >
                          {msg.isDeleted ? (
                            <span className="italic opacity-75">Deleted</span>
                          ) : (
                            <>
                              {msg.replyTo && (
                                <div className="mb-1 rounded-lg border-l-2 border-current/60 bg-black/10 px-2 py-1 text-[10px] opacity-90">
                                  <p className="font-bold truncate">{msg.replyTo.senderName}</p>
                                  <p className="truncate">{msg.replyTo.preview}</p>
                                </div>
                              )}
                              {msg.attachments?.map((att, idx) => {
                                const assetUrl = buildAssetProxyUrl(att.publicId, att.url, {
                                  resourceType: att.resourceType,
                                });
                                const nameLower = (att.originalFilename || "").toLowerCase();
                                const isVoice =
                                  nameLower.includes("voice-note") ||
                                  nameLower.endsWith(".webm") ||
                                  nameLower.endsWith(".ogg") ||
                                  att.resourceType === "audio";
                                const isImg =
                                  att.resourceType === "image" ||
                                  /\.(png|jpe?g|gif|webp)$/i.test(nameLower);
                                if (msg.viewOnce) {
                                  return (
                                    <Link
                                      key={`${msg.id}-att-${idx}`}
                                      href={`/dashboard/messages?chat=${encodeURIComponent(selectedId)}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        closeMiniChat();
                                      }}
                                      className="mb-1 block text-[11px] font-semibold underline"
                                    >
                                      1-Time View Media (open in Messenger)
                                    </Link>
                                  );
                                }
                                if (isVoice) {
                                  return (
                                    <div
                                      key={`${msg.id}-att-${idx}`}
                                      className="my-1"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <VoiceNotePlayer
                                        src={assetUrl}
                                        filename={att.originalFilename}
                                        isMine={isMine}
                                      />
                                    </div>
                                  );
                                }
                                if (isImg) {
                                  return (
                                    <a
                                      key={`${msg.id}-att-${idx}`}
                                      href={assetUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      className="mb-1 block overflow-hidden rounded-xl"
                                    >
                                      {/* eslint-disable-next-line @next/next/no-img-element */}
                                      <img
                                        src={assetUrl}
                                        alt={att.originalFilename || "Attachment"}
                                        className="max-h-40 w-full rounded-xl object-cover"
                                      />
                                    </a>
                                  );
                                }
                                return (
                                  <a
                                    key={`${msg.id}-att-${idx}`}
                                    href={assetUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="mb-1 inline-flex items-center gap-1 rounded-lg bg-black/15 px-2 py-1 text-[11px] font-medium underline"
                                  >
                                    <FileText className="h-3 w-3 shrink-0" />
                                    <span className="truncate max-w-[160px]">
                                      {att.originalFilename || "Attachment"}
                                    </span>
                                  </a>
                                );
                              })}
                              {msg.content && (
                                <p className="whitespace-pre-wrap break-words leading-relaxed">
                                  {msg.content}
                                </p>
                              )}
                            </>
                          )}
                          <div className="mt-0.5 flex items-center justify-end gap-1 text-[9px] opacity-75">
                            <span>{formatShortTime(msg.createdAt)}</span>
                            {isMine && !msg.isDeleted && (
                              isSeenByOther ? (
                                <CheckCheck
                                  className={`h-3 w-3 ${
                                    miniTheme.accentColor
                                      ? "text-white"
                                      : "text-on-primary"
                                  }`}
                                />
                              ) : (
                                <Check className="h-3 w-3 opacity-80" />
                              )
                            )}
                          </div>
                        </div>
                        {!msg.isDeleted && actionsOpen && (
                          <div className="mt-1 flex items-center gap-1 rounded-xl border border-outline-variant/50 bg-surface-container-high px-1.5 py-1 shadow-md">
                            <button
                              type="button"
                              onClick={() => {
                                setReplyTarget(msg);
                                setActiveMsgActionId(null);
                                textareaRef.current?.focus({ preventScroll: true });
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-semibold text-on-surface hover:bg-surface-container-highest"
                            >
                              <Reply className="h-3 w-3 text-stitch-primary" />
                              Reply
                            </button>
                            {msg.content && (
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(msg.content).catch(() => {});
                                  setActiveMsgActionId(null);
                                }}
                                className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-semibold text-on-surface hover:bg-surface-container-highest"
                              >
                                <Copy className="h-3 w-3" />
                                Copy
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleMiniDeleteMsg(msg.id)}
                              className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-semibold text-error hover:bg-error/10"
                            >
                              <Trash2 className="h-3 w-3" />
                              Delete
                            </button>
                          </div>
                        )}
                        {isLatestSeen && peer && (
                          <div className="mt-0.5 pr-0.5" title={`Seen by ${peer.name}`}>
                            <CommAvatar
                              name={peer.name}
                              userId={peer.userId}
                              avatarUrl={peer.avatarUrl}
                              size="2xs"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                <div ref={threadBottomRef} />
                </div>
              </div>

              {replyTarget && (
                <div className="flex items-center justify-between gap-2 border-t border-outline-variant/40 bg-surface-container px-3 py-1.5 text-xs">
                  <div className="min-w-0 flex-1 border-l-2 border-stitch-primary pl-2">
                    <p className="truncate text-[10px] font-bold text-stitch-primary">
                      Replying to {replyTarget.senderName}
                    </p>
                    <p className="truncate text-[11px] text-on-surface-variant">
                      {replyTarget.content || "Attachment"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyTarget(null)}
                    aria-label="Cancel reply"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-on-surface-variant hover:bg-surface-container-highest"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Compact Polished Pill Composer */}
              <form
                onSubmit={(e) => void handleSendText(e)}
                className="flex shrink-0 items-end gap-1.5 border-t border-outline-variant/40 bg-surface-container p-2"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,video/*,.pdf,audio/*"
                  className="hidden"
                  onChange={(ev) => {
                    const file = ev.target.files?.[0];
                    ev.target.value = "";
                    if (file) void handleUploadImageFile(file);
                  }}
                />
                {recordingVoice ? (
                  <div className="flex min-h-[40px] flex-1 items-center justify-between gap-2 rounded-[22px] border border-error/50 bg-error/10 px-3 py-1">
                    <div className="flex items-center gap-2 text-xs font-semibold text-error">
                      <span className="h-2 w-2 rounded-full bg-error animate-pulse" />
                      Recording voice… {recordSecs}s
                    </div>
                    <button
                      type="button"
                      onClick={stopVoiceRecording}
                      className="inline-flex h-8 items-center gap-1 rounded-full bg-stitch-primary px-3 text-xs font-bold text-on-primary"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      Send
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="relative flex min-h-[40px] min-w-0 flex-1 items-end gap-1 rounded-[20px] border border-outline-variant/60 bg-surface-container-high px-1.5 py-[3px] focus-within:border-stitch-primary focus-within:ring-2 focus-within:ring-stitch-primary/20">
                      {emojiPickerOpen && (
                        <EmojiPickerPopover
                          position="top"
                          align="left"
                          anchorRef={emojiBtnRef}
                          onSelect={handleInsertEmoji}
                          onClose={() => setEmojiPickerOpen(false)}
                        />
                      )}
                      {(() => {
                        const collapseMiniTools =
                          draft.trim().length > 0 &&
                          !composerToolsExpanded &&
                          !emojiPickerOpen;
                        return (
                          <>
                            {collapseMiniTools && (
                              <button
                                type="button"
                                onPointerDown={(e) => e.preventDefault()}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => setComposerToolsExpanded(true)}
                                className="flex sm:hidden h-8 w-8 shrink-0 items-center justify-center rounded-full text-on-surface-variant transition hover:bg-surface-container-highest hover:text-on-surface"
                                title="Show emoji and attachments"
                                aria-label="Show emoji and attachments"
                              >
                                <ChevronRight className="h-4 w-4" />
                              </button>
                            )}
                            <div
                              className={
                                collapseMiniTools
                                  ? "hidden sm:flex shrink-0 items-center gap-0.5"
                                  : "flex shrink-0 items-center gap-0.5"
                              }
                            >
                              <button
                                ref={emojiBtnRef}
                                type="button"
                                onPointerDown={(e) => e.preventDefault()}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => setEmojiPickerOpen((v) => !v)}
                                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition ${
                                  emojiPickerOpen
                                    ? "bg-primary-container/70 text-stitch-primary"
                                    : "text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
                                }`}
                                title="Insert emoji"
                                aria-label="Choose emoji"
                              >
                                <Smile className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                disabled={uploadingImage || uploadingVoice}
                                onPointerDown={(e) => e.preventDefault()}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => fileInputRef.current?.click()}
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface disabled:opacity-40"
                                title="Attach file"
                                aria-label="Attach file"
                              >
                                {uploadingImage ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                  <Paperclip className="h-4 w-4" />
                                )}
                              </button>
                            </div>
                          </>
                        );
                      })()}
                      <textarea
                        ref={textareaRef}
                        translate="no"
                        enterKeyHint="send"
                        rows={1}
                        value={draft}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setDraft(nextVal);
                          if (nextVal.trim().length > 0) {
                            setComposerToolsExpanded(false);
                            if (selectedId) {
                              emitTyping(selectedId, true);
                            }
                          }
                        }}
                        onFocus={() => pinMiniToLatestForKeyboard()}
                        onPaste={(e) => {
                          const items = Array.from(e.clipboardData?.items || []);
                          const img = items.find((i) => i.type.startsWith("image/"));
                          const file = img?.getAsFile();
                          if (file) {
                            e.preventDefault();
                            void handleUploadImageFile(file);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            void handleSendText();
                          }
                        }}
                        placeholder="Write a message..."
                        className="notranslate block m-0 box-border min-h-[32px] max-h-[104px] min-w-0 flex-1 resize-none bg-transparent px-1.5 py-[6px] text-[16px] sm:text-xs leading-[20px] text-on-surface placeholder:text-on-surface-variant focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={uploadingVoice}
                      onPointerDown={(e) => e.preventDefault()}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void startVoiceRecording()}
                      className={`h-10 w-10 shrink-0 items-center justify-center rounded-full border border-outline-variant/60 bg-surface-container-high text-on-surface transition hover:bg-surface-container-highest disabled:opacity-40 ${
                        !draft.trim() ? "flex" : "hidden"
                      }`}
                      title="Record Voice Note"
                      aria-label="Record Voice Note"
                    >
                      {uploadingVoice ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Mic className="h-4 w-4 text-stitch-primary" />
                      )}
                    </button>
                    <button
                      type="button"
                      tabIndex={-1}
                      onPointerDown={(e) => e.preventDefault()}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void handleSendText()}
                      disabled={uploadingImage || uploadingVoice}
                      className={`h-10 w-10 shrink-0 items-center justify-center rounded-full bg-stitch-primary text-on-primary transition hover:opacity-90 disabled:opacity-40 ${
                        draft.trim() ? "flex" : "hidden"
                      }`}
                      aria-label="Send message"
                    >
                      {sending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </>
                )}
              </form>
            </>
          )}
        </aside>
      )}
    </>
  );
}
