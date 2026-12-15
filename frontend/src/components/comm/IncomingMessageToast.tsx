"use client";

import React, { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2, MessageCircle, MessageSquare, Send, X } from "lucide-react";
import { useComm } from "@/context/CommContext";
import { CommAvatar } from "@/components/comm/CommAvatar";

export function IncomingMessageToast() {
  const router = useRouter();
  const pathname = usePathname();
  const {
    incomingCall,
    incomingMessageToasts,
    dismissMessageToast,
    pinMessageToast,
    openMiniChat,
  } = useComm();
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!replyOpenId) return;
    pinMessageToast(replyOpenId);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [replyOpenId, pinMessageToast]);

  if (incomingMessageToasts.length === 0) return null;

  const handleOpenChat = (toastId: string, conversationId: string) => {
    dismissMessageToast(toastId);
    if (!pathname?.startsWith("/dashboard/messages")) {
      openMiniChat(conversationId);
      return;
    }
    router.push(`/dashboard/messages?chat=${encodeURIComponent(conversationId)}`);
  };

  const handleSendQuickReply = async (
    ev: React.FormEvent,
    toastId: string,
    conversationId: string
  ) => {
    ev.preventDefault();
    ev.stopPropagation();
    const content = replyDraft.trim();
    if (!content || sendingReply) return;
    setSendingReply(true);
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(conversationId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content }),
        }
      );
      if (res.ok) {
        setReplyDraft("");
        setReplyOpenId(null);
        dismissMessageToast(toastId);
      }
    } finally {
      setSendingReply(false);
    }
  };

  return (
    <div
      className={`pointer-events-none fixed left-3 right-3 z-[90] flex flex-col gap-2.5 sm:left-auto sm:right-4 sm:w-[360px] ${
        incomingCall
          ? "top-[calc(11.5rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] md:top-[196px]"
          : "top-[calc(4rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] md:top-4"
      }`}
      aria-live="polite"
    >
      {incomingMessageToasts.map((toast) => {
        const isReplying = replyOpenId === toast.id;
        return (
          <div
            key={toast.id}
            onMouseEnter={() => pinMessageToast(toast.id)}
            onTouchStart={() => pinMessageToast(toast.id)}
            onClick={() => {
              if (isReplying) return;
              handleOpenChat(toast.id, toast.conversationId);
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (isReplying || e.target !== e.currentTarget) return;
              if (e.key === "Enter") {
                handleOpenChat(toast.id, toast.conversationId);
              }
            }}
            className="pointer-events-auto cursor-pointer overflow-hidden rounded-2xl border border-outline-variant/60 bg-surface-container-high/95 p-3 text-on-surface shadow-2xl backdrop-blur-xl transition hover:border-stitch-primary/50"
          >
            <div className="flex items-start gap-3">
              <CommAvatar
                name={toast.senderName}
                userId={toast.senderId}
                avatarUrl={toast.senderAvatarUrl}
                size="sm"
                online
              />

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      translate="no"
                      className="notranslate truncate text-xs font-bold text-on-surface"
                    >
                      {toast.senderName}
                    </span>
                    <span className="shrink-0 rounded-full bg-primary-container/70 px-1.5 py-0.5 text-[10px] font-semibold text-on-primary-container">
                      Just now
                    </span>
                  </div>

                  <button
                    type="button"
                    onPointerDown={(ev) => ev.stopPropagation()}
                    onMouseDown={(ev) => ev.stopPropagation()}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (isReplying) setReplyOpenId(null);
                      dismissMessageToast(toast.id);
                    }}
                    aria-label="Dismiss notification"
                    className="rounded-lg p-1 text-on-surface-variant transition hover:bg-surface-container-highest hover:text-on-surface"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <p
                  translate="no"
                  className="notranslate mt-0.5 line-clamp-2 text-xs text-on-surface-variant"
                >
                  {toast.preview}
                </p>

                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onPointerDown={(ev) => {
                      ev.stopPropagation();
                      pinMessageToast(toast.id);
                    }}
                    onMouseDown={(ev) => {
                      ev.stopPropagation();
                      pinMessageToast(toast.id);
                    }}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      pinMessageToast(toast.id);
                      setReplyOpenId((cur) => (cur === toast.id ? null : toast.id));
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1 text-[11px] font-semibold text-on-surface transition hover:bg-surface-container-highest"
                  >
                    <MessageSquare className="h-3 w-3 text-stitch-primary" />
                    <span>Quick Reply</span>
                  </button>

                  <button
                    type="button"
                    onPointerDown={(ev) => ev.stopPropagation()}
                    onMouseDown={(ev) => ev.stopPropagation()}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      dismissMessageToast(toast.id);
                      if (!pathname?.startsWith("/dashboard/messages")) {
                        openMiniChat(toast.conversationId);
                      } else {
                        router.push(
                          `/dashboard/messages?chat=${encodeURIComponent(toast.conversationId)}`
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-stitch-primary/40 bg-primary-container/50 px-2.5 py-1 text-[11px] font-semibold text-on-primary-container transition hover:bg-primary-container"
                  >
                    <MessageCircle className="h-3 w-3 text-stitch-primary" />
                    <span>
                      {pathname?.startsWith("/dashboard/messages") ? "Open" : "Mini Chat"}
                    </span>
                  </button>

                  <button
                    type="button"
                    onPointerDown={(ev) => ev.stopPropagation()}
                    onMouseDown={(ev) => ev.stopPropagation()}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      dismissMessageToast(toast.id);
                      router.push(
                        `/dashboard/messages?chat=${encodeURIComponent(toast.conversationId)}`
                      );
                    }}
                    className="text-[11px] font-medium text-stitch-primary hover:underline"
                  >
                    Full View
                  </button>
                </div>
              </div>
            </div>

            {isReplying && (
              <form
                onSubmit={(ev) =>
                  void handleSendQuickReply(ev, toast.id, toast.conversationId)
                }
                onPointerDown={(ev) => ev.stopPropagation()}
                onMouseDown={(ev) => ev.stopPropagation()}
                onClick={(ev) => ev.stopPropagation()}
                className="mt-2.5 flex items-center gap-1.5 border-t border-outline-variant/40 pt-2"
              >
                <input
                  ref={inputRef}
                  type="text"
                  translate="no"
                  value={replyDraft}
                  onFocus={() => pinMessageToast(toast.id)}
                  onChange={(ev) => {
                    pinMessageToast(toast.id);
                    setReplyDraft(ev.target.value);
                  }}
                  placeholder={`Reply to ${toast.senderName}...`}
                  className="notranslate min-w-0 flex-1 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 text-[16px] sm:text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!replyDraft.trim() || sendingReply}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-stitch-primary text-on-primary transition hover:opacity-90 disabled:opacity-40"
                  aria-label="Send quick reply"
                >
                  {sendingReply ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                </button>
              </form>
            )}
          </div>
        );
      })}
    </div>
  );
}
