"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowLeft,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Loader2,
  Maximize2,
  MessageCircle,
  Paperclip,
  Phone,
  PictureInPicture2,
  Search,
  Send,
  Smile,
  Video,
  X,
} from "lucide-react";
import { useComm } from "@/context/CommContext";
import { CommAvatar } from "@/components/comm/CommAvatar";
import { EmojiPickerPopover } from "@/components/comm/EmojiPickerPopover";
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
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [typingNames, setTypingNames] = useState<Record<string, string>>({});
  const nativeApp = isNativeManageoApp();

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const threadBottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const emojiBtnRef = useRef<HTMLButtonElement | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const lastTypingAtRef = useRef(0);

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
    if (!miniChatOpen || isOnMessagesPage || !selectedId) {
      if (!isOnMessagesPage) {
        setActiveConversationId(null);
      }
      return;
    }
    let cancelled = false;
    setActiveConversationId(selectedId);
    const timer = window.setTimeout(() => setLoadingMsgs(true), 0);
    void fetch(
      `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages?limit=30`,
      { cache: "no-store" }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { messages?: CommMessageDTO[] } | null) => {
        if (!cancelled && data?.messages) {
          setMessages(data.messages);
        }
        return fetch(
          `/api/comm/conversations/${encodeURIComponent(selectedId)}/read`,
          { method: "POST" }
        )
          .then(() => refreshUnreadCount())
          .catch(() => {});
      })
      .catch(() => {})
      .finally(() => {
        window.clearTimeout(timer);
        if (!cancelled) setLoadingMsgs(false);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (!isOnMessagesPage) {
        setActiveConversationId(null);
      }
    };
  }, [miniChatOpen, isOnMessagesPage, selectedId, refreshUnreadCount, setActiveConversationId]);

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
    el.style.height = "auto";
    const maxHeight = 104;
    const nextHeight = Math.min(el.scrollHeight, maxHeight);
    el.style.height = `${Math.max(nextHeight, 36)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [draft, selectedId]);

  useEffect(() => {
    if (!miniChatOpen || !selectedId) return;
    threadBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, miniChatOpen, selectedId]);

  useEffect(() => {
    if (!miniChatOpen || !selectedId || isOnMessagesPage) return;
    const raf = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [miniChatOpen, selectedId, isOnMessagesPage]);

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

  const filteredConvs = conversations.filter((c) => {
    if (c.isArchived || c.requestStatus === "declined") return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.participants.some((p) => p.name.toLowerCase().includes(q))
    );
  });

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
    if (!selectedId || !content || sending) return;
    textareaRef.current?.focus({ preventScroll: true });
    setSending(true);
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(selectedId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as { message?: CommMessageDTO };
        setDraft("");
        setEmojiPickerOpen(false);
        emitTyping(selectedId, false);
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
      setSending(false);
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus({ preventScroll: true });
      });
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
          className={`fixed bottom-[calc(4.75rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] md:bottom-6 ${anchorSideClass} ${mobileVisClass} z-40 items-center gap-2 max-w-[min(70vw,310px)] ${
            floatingChatPosition === "left" ? "flex-row-reverse" : "flex-row"
          }`}
        >
          <button
            type="button"
            onClick={() => openMiniChat(chatHeadPeer.conversationId)}
            className="flex min-w-0 items-center gap-2 rounded-2xl border border-stitch-primary/40 bg-surface-container-high/95 px-3 py-1.5 text-left shadow-xl backdrop-blur-md transition hover:bg-surface-container-highest active:scale-95"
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

          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => openMiniChat(chatHeadPeer.conversationId)}
              aria-label={`Open chat with ${chatHeadPeer.senderName}`}
              className="relative flex h-11 w-11 items-center justify-center rounded-full border-2 border-stitch-primary bg-surface-container-high shadow-[0_10px_28px_rgba(0,0,0,0.34)] transition-transform hover:scale-105 active:scale-95"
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
              className="absolute -left-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-outline-variant/60 bg-surface-container-highest text-on-surface shadow-sm hover:bg-error hover:text-on-error"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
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
          className={`fixed bottom-[calc(4.75rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] md:bottom-6 ${anchorSideClass} z-40 h-11 items-center justify-center gap-2 rounded-full border border-outline-variant/60 bg-surface-container-high px-3.5 sm:px-4 text-on-surface font-bold leading-none shadow-[0_8px_24px_rgba(0,0,0,0.28)] ring-1 ring-outline-variant/40 hover:bg-surface-container-highest active:scale-95 transition-all ${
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
          className={`fixed inset-x-2 top-[calc(0.5rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] bottom-auto h-[calc(var(--manageo-vvh,100dvh)-1rem-var(--safe-area-top,env(safe-area-inset-top,0px)))] md:inset-auto md:top-auto md:bottom-20 ${windowSideClass} z-[60] flex md:h-[min(560px,calc(100dvh-6.5rem))] md:min-h-[220px] w-auto md:w-[min(360px,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-outline-variant/60 bg-surface-container-low text-on-surface shadow-2xl animate-manageo-page-enter`}
        >
          {/* Window Header */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-outline-variant/40 bg-surface-container px-3 py-2.5">
            {selectedId && selectedConversation ? (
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
                    name={selectedConversation.name}
                    userId={peer?.userId || selectedConversation.id}
                    avatarUrl={peer?.avatarUrl}
                    isGroup={selectedConversation.type === "group"}
                    online={peerOnline}
                    size="sm"
                  />
                  <div className="min-w-0">
                    <p
                      translate="no"
                      className="notranslate truncate text-xs font-bold text-on-surface"
                    >
                      {selectedConversation.name}
                    </p>
                    <p className="truncate text-[10px] text-on-surface-variant">
                      {activeTypingList.length > 0
                        ? "typing…"
                        : selectedConversation.type === "group"
                          ? `${selectedConversation.participants.length} members`
                          : peerOnline
                            ? "Online"
                            : "Offline"}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={Boolean(activeCall) || isJoiningCall}
                    onClick={() =>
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
                    disabled={Boolean(activeCall) || isJoiningCall}
                    onClick={() =>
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
                        void openFloatingChatPopout(selectedConversation.id);
                      }}
                      className="hidden sm:flex h-8 w-8 items-center justify-center rounded-xl text-on-surface-variant hover:bg-surface-container-highest hover:text-stitch-primary"
                      title="Pop out Always-on-Top Floating Window"
                      aria-label="Pop out Always-on-Top Floating Window"
                    >
                      <PictureInPicture2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <Link
                    href={`/dashboard/messages?chat=${encodeURIComponent(selectedConversation.id)}`}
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
          {!selectedId || !selectedConversation ? (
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
                ) : filteredConvs.length === 0 ? (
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
                    {filteredConvs.map((conv) => {
                      const cPeer =
                        conv.type === "direct"
                          ? conv.participants.find((p) => p.userId !== currentUser.id)
                          : null;
                      const online = cPeer
                        ? presenceOverrides[cPeer.userId] !== undefined
                          ? presenceOverrides[cPeer.userId]
                          : cPeer.online
                        : false;
                      return (
                        <button
                          key={conv.id}
                          type="button"
                          onClick={() => openMiniChat(conv.id)}
                          className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-surface-container"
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
                              {conv.unreadCount > 0 && (
                                <span className="inline-flex h-4 min-w-[16px] shrink-0 items-center justify-center rounded-full bg-stitch-primary px-1 text-[10px] font-bold text-on-primary">
                                  {conv.unreadCount}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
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
                  translate="no"
                  className="notranslate relative z-10 h-full space-y-2 overflow-y-auto px-3 py-2.5"
                >
                {loadingMsgs && messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center">
                    <Loader2 className="h-5 w-5 animate-spin text-stitch-primary" />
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
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}
                      >
                        {!isMine && selectedConversation.type === "group" && (
                          <span className="mb-0.5 px-1 text-[10px] font-semibold text-on-surface-variant">
                            {msg.senderName}
                          </span>
                        )}
                        <div
                          style={
                            isMine && miniTheme.accentColor
                              ? {
                                  backgroundColor: miniTheme.accentColor,
                                  color: "#ffffff",
                                }
                              : undefined
                          }
                          className={`max-w-[82%] rounded-2xl px-3 py-1.5 text-[14px] sm:text-xs shadow-xs ${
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
                              {msg.attachments?.length > 0 && (
                                <p className="mb-0.5 text-[10px] font-semibold opacity-85">
                                  {msg.viewOnce
                                    ? "1-Time View Media (open in Full Messenger)"
                                    : `[Attachment: ${msg.attachments[0]?.originalFilename || "Media"}]`}
                                </p>
                              )}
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

              {/* Compact Polished Pill Composer */}
              <form
                onSubmit={(e) => void handleSendText(e)}
                className="flex shrink-0 items-center gap-1.5 border-t border-outline-variant/40 bg-surface-container p-2"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,video/*,.pdf"
                  className="hidden"
                  onChange={(ev) => {
                    const file = ev.target.files?.[0];
                    ev.target.value = "";
                    if (file) void handleUploadImageFile(file);
                  }}
                />
                <div className="relative flex min-h-[40px] min-w-0 flex-1 items-center gap-1 rounded-[22px] border border-outline-variant/60 bg-surface-container-high px-2 py-1 focus-within:border-stitch-primary focus-within:ring-2 focus-within:ring-stitch-primary/20">
                  {emojiPickerOpen && (
                    <EmojiPickerPopover
                      position="top"
                      align="left"
                      anchorRef={emojiBtnRef}
                      onSelect={handleInsertEmoji}
                      onClose={() => setEmojiPickerOpen(false)}
                    />
                  )}
                  <button
                    ref={emojiBtnRef}
                    type="button"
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
                    disabled={uploadingImage}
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
                  <textarea
                    ref={textareaRef}
                    translate="no"
                    enterKeyHint="send"
                    rows={1}
                    value={draft}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      if (selectedId && e.target.value.trim()) {
                        emitTyping(selectedId, true);
                      }
                    }}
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
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendText();
                      }
                    }}
                    placeholder="Write a message..."
                    className="notranslate min-h-[32px] max-h-[104px] flex-1 resize-none bg-transparent px-1 py-1 text-[16px] sm:text-xs leading-5 text-on-surface placeholder:text-on-surface-variant focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  disabled={!draft.trim() || sending || uploadingImage}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-stitch-primary text-on-primary transition hover:opacity-90 disabled:opacity-40"
                  aria-label="Send message"
                >
                  {sending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                </button>
              </form>
            </>
          )}
        </aside>
      )}
    </>
  );
}
