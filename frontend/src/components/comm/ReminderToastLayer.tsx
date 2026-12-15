"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, PhoneMissed, X } from "lucide-react";
import {
  subscribeToNotificationPayloads,
  type NotificationPushPayload,
} from "@/lib/notifications/notification-events";
import { commRingtone } from "@/lib/comm/ringtone";
import {
  dispatchClientNotification,
  getEffectiveNotificationPermission,
} from "@/lib/notifications/dispatch-client-notification";

interface LiveToastItem {
  id: string;
  title: string;
  message: string;
  link?: string;
  type?: string;
}

export function ReminderToastLayer() {
  const router = useRouter();
  const [toasts, setToasts] = useState<LiveToastItem[]>([]);

  useEffect(() => {
    const unsub = subscribeToNotificationPayloads((payload: NotificationPushPayload) => {
      const title = payload.title?.trim() || "Manageo Notification";
      const message = payload.message?.trim() || "";
      if (!title && !message) return;

      const id =
        payload.notificationId ||
        `${payload.type || "notif"}-${payload.timestamp || Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 7)}`;

      commRingtone.playMessageChime();

      if (
        getEffectiveNotificationPermission() === "granted" &&
        (document.hidden || !document.hasFocus())
      ) {
        void dispatchClientNotification({
          title,
          body: message || "You have a new Manageo alert.",
          tag: `manageo-notif-${id}`,
          url: payload.link || "/dashboard",
          channel: payload.type === "MISSED_CALL" ? "calls" : "reminders",
        });
      }

      setToasts((prev) => {
        if (prev.some((t) => t.id === id)) return prev;
        return [{ id, title, message, link: payload.link, type: payload.type }, ...prev].slice(0, 3);
      });

      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 6500);
    });

    return unsub;
  }, [router]);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed left-3 right-3 top-[calc(4rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] md:top-4 md:left-[17.5rem] md:right-auto z-[85] flex w-auto md:w-[360px] flex-col gap-2"
    >
      {toasts.map((toast) => {
        const isMissedCall = toast.type === "MISSED_CALL";
        return (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-start gap-3 rounded-2xl border border-outline-variant/60 bg-surface-container-high/95 p-3.5 text-on-surface shadow-2xl backdrop-blur-md"
          >
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                isMissedCall
                  ? "bg-error/15 text-error"
                  : "bg-primary-container/60 text-on-primary-container"
              }`}
            >
              {isMissedCall ? (
                <PhoneMissed className="h-4 w-4" />
              ) : (
                <Bell className="h-4 w-4" />
              )}
            </div>

            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold text-on-surface">{toast.title}</p>
              {toast.message && (
                <p className="mt-0.5 line-clamp-2 text-xs text-on-surface-variant">
                  {toast.message}
                </p>
              )}
              {toast.link && (
                <button
                  type="button"
                  onClick={() => {
                    setToasts((prev) => prev.filter((t) => t.id !== toast.id));
                    router.push(toast.link!);
                  }}
                  className="mt-1.5 text-xs font-semibold text-stitch-primary hover:underline"
                >
                  Open details
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
              aria-label="Dismiss alert"
              className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
