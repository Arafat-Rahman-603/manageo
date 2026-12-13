"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  CornerDownRight,
  MessageCircle,
  PictureInPicture2,
  Settings2,
  Smartphone,
} from "lucide-react";
import { useComm } from "@/context/CommContext";
import {
  dispatchClientNotification,
  getEffectiveNotificationPermission,
  isNativeBubblesAllowed,
  isNativeManageoApp,
  openNativeBubbleSettings,
  openNativePhoneSettings,
  requestEffectiveNotificationPermission,
  triggerNativeTestBubble,
  type EffectiveNotificationPermission,
} from "@/lib/notifications/dispatch-client-notification";
import { requestPushPermission } from "@/lib/notifications/firebase-client";
import { openFloatingChatPopout } from "@/lib/comm/popout";

export default function MessagesSettings() {
  const {
    floatingChatEnabled,
    setFloatingChatEnabled,
    autoPopChatHeadEnabled,
    setAutoPopChatHeadEnabled,
    floatingChatPosition,
    setFloatingChatPosition,
    floatingChatHideOnMobile,
    setFloatingChatHideOnMobile,
  } = useComm();

  const [notifPerm, setNotifPerm] =
    useState<EffectiveNotificationPermission>("default");
  const [nativeApp, setNativeApp] = useState(false);
  const [bubblesAllowed, setBubblesAllowed] = useState(false);
  const [testBanner, setTestBanner] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => {
      setNativeApp(isNativeManageoApp());
      setNotifPerm(getEffectiveNotificationPermission());
      setBubblesAllowed(isNativeBubblesAllowed());
    };
    const timer = window.setTimeout(sync, 0);
    window.addEventListener("manageo-native-perm-change", sync);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("manageo-native-perm-change", sync);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  const showOnMobile = !floatingChatHideOnMobile;

  const handleEnableNotifications = async () => {
    const next = await requestEffectiveNotificationPermission();
    setNotifPerm(next);
    if (next === "granted") {
      if (!nativeApp) {
        await requestPushPermission().catch(() => false);
      }
      setTestBanner("Notifications & background push alerts are now enabled on this device.");
    } else if (nativeApp) {
      setTestBanner("Permission was declined — use Open Phone Settings below to allow notifications.");
    }
  };

  const handleSendTestAlert = async () => {
    const ok = await dispatchClientNotification({
      title: "Manageo Messenger Alert",
      body: "Message & call alerts are working properly on this device.",
      url: "/dashboard/messages",
      tag: `manageo-msg-test-${Date.now()}`,
      channel: "messages",
    });
    setTestBanner(
      ok
        ? "Test notification dispatched! Check your notification shade."
        : "Could not send alert — allow notifications first."
    );
  };

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-lg font-bold text-on-surface">
          Messages &amp; Floating Chat Window
        </h3>
        <p className="mt-1 text-xs text-on-surface-variant">
          Control the floating Messenger chat bubble, incoming message chat-heads, and device alerts.
        </p>
      </div>

      {/* Warning if Floating Chat is currently hidden or turned off on Mobile */}
      {(!floatingChatEnabled || floatingChatHideOnMobile) && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 p-4 text-xs text-on-surface space-y-2">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-warning mt-0.5" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold text-warning">
                Floating Chat Bubble is currently hidden on mobile screens
              </p>
              <p className="text-on-surface-variant">
                {!floatingChatEnabled
                  ? "Floating Quick Chat Bubble is turned OFF."
                  : "Show Floating Chat on Mobile Screens is turned OFF, so the bubble won't appear on phones."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setFloatingChatEnabled(true);
              setFloatingChatHideOnMobile(false);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-stitch-primary px-3 py-1.5 text-xs font-semibold text-on-primary hover:opacity-90"
          >
            <MessageCircle className="h-3.5 w-3.5" />
            Enable Floating Chat on Mobile
          </button>
        </div>
      )}

      {/* Actionable Phone / Browser Notification Permission & Config Banner */}
      {notifPerm !== "granted" ? (
        <div className="rounded-2xl border border-warning/40 bg-surface-container p-4 text-xs space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-warning mt-0.5" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-semibold text-on-surface">
                Phone / Browser Notification Permission Required
              </p>
              <p className="text-on-surface-variant">
                Notifications are not enabled yet ({notifPerm}). Without this permission, incoming calls, chat pop-ups, and reminders won&apos;t alert your phone.
              </p>
            </div>
          </div>

          <ul className="list-disc pl-5 space-y-1 text-on-surface-variant">
            <li>
              <strong>Notifications &amp; Pop on screen:</strong> Enable under{" "}
              {nativeApp
                ? "Phone Settings → Apps → Manageo → Notifications"
                : "Browser Site Settings → Notifications"}
              .
            </li>
            <li>
              <strong>Unrestricted Battery:</strong> Allow background activity so alerts arrive promptly when the screen is off.
            </li>
            <li>
              <strong>Floating Chat Scope:</strong> Manageo&apos;s floating chat bubble works across all pages inside Manageo; outside the app, Android uses your native notification pop-ups / bubbles.
            </li>
          </ul>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => void handleEnableNotifications()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-stitch-primary px-3.5 py-2 text-xs font-semibold text-on-primary hover:opacity-90"
            >
              <Bell className="h-3.5 w-3.5" />
              Enable Notifications Now
            </button>
            {nativeApp && (
              <button
                type="button"
                onClick={() => openNativePhoneSettings()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container-high px-3.5 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
              >
                <Settings2 className="h-3.5 w-3.5 text-stitch-primary" />
                Open Phone Settings
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-outline-variant/40 bg-surface-container p-3.5 text-xs">
          <div className="flex items-center gap-2 text-on-surface">
            <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
            <span className="font-medium">
              Device notifications are active for chats, calls &amp; reminders.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSendTestAlert()}
              className="rounded-xl border border-outline-variant/60 bg-surface-container-high px-3 py-1.5 font-semibold text-on-surface hover:bg-surface-container-highest"
            >
              Send Test Alert
            </button>
            {nativeApp && (
              <button
                type="button"
                onClick={() => openNativePhoneSettings()}
                className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container-high px-3 py-1.5 font-semibold text-on-surface-variant hover:text-on-surface"
              >
                <Settings2 className="h-3.5 w-3.5" />
                Phone Settings
              </button>
            )}
          </div>
        </div>
      )}

      {/* Android Native Messenger-Style Floating Chat Heads (Conversation Bubbles) */}
      {nativeApp && (
        <div
          className={`rounded-2xl border p-4 text-xs space-y-2.5 ${
            bubblesAllowed
              ? "border-outline-variant/40 bg-surface-container"
              : "border-warning/40 bg-warning/10"
          }`}
        >
          <div className="flex items-start gap-2.5">
            {bubblesAllowed ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-success mt-0.5" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-warning mt-0.5" />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <p
                className={`text-sm font-semibold ${
                  bubblesAllowed ? "text-on-surface" : "text-warning"
                }`}
              >
                {bubblesAllowed
                  ? "Floating Chat Head Bubbles Enabled (Over All Apps)"
                  : "Enable Android Floating Chat Bubbles (Messenger-Style)"}
              </p>
              <p className="text-on-surface-variant">
                {bubblesAllowed
                  ? "Incoming Manageo messages will show a circular Chat Head bubble over your phone screen alongside standard notifications."
                  : 'Turn ON Android Bubbles for Manageo ("All conversations can bubble") so circular Chat Heads float over any app when messages arrive.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!bubblesAllowed && (
              <button
                type="button"
                onClick={() => openNativeBubbleSettings()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-stitch-primary px-3.5 py-2 text-xs font-semibold text-on-primary hover:opacity-90"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                Enable Chat Bubbles (Phone Settings)
              </button>
            )}
            {notifPerm === "granted" && (
              <button
                type="button"
                onClick={() => {
                  const ok = triggerNativeTestBubble();
                  setTestBanner(
                    ok
                      ? "Floating Chat Head bubble triggered! Minimize Manageo or check your screen edge."
                      : "Could not trigger Chat Head bubble."
                  );
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container-high px-3.5 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
              >
                <MessageCircle className="h-3.5 w-3.5 text-stitch-primary" />
                Test Floating Chat Head
              </button>
            )}
          </div>
        </div>
      )}

      {testBanner && (
        <div className="rounded-xl border border-outline-variant/50 bg-surface-container-high px-3.5 py-2 text-xs text-on-surface">
          {testBanner}
        </div>
      )}

      <div className="space-y-3 rounded-2xl border border-outline-variant/50 bg-surface-container p-4">
        {/* Enable / Disable Floating Chat */}
        <div className="flex items-center justify-between gap-4 border-b border-outline-variant/30 pb-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-container text-on-primary-container">
              <MessageCircle className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-on-surface">
                Floating Quick Chat Bubble
              </p>
              <p className="text-xs text-on-surface-variant">
                Show the floating Messenger button across dashboard pages outside Messages.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={floatingChatEnabled}
            onClick={() => setFloatingChatEnabled(!floatingChatEnabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
              floatingChatEnabled ? "bg-stitch-primary" : "bg-surface-container-highest"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-on-primary shadow-sm transition ${
                floatingChatEnabled ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Auto-pop Chat Head */}
        <div className="flex items-center justify-between gap-4 border-b border-outline-variant/30 pb-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-container-high text-on-surface">
              <Bell className="h-4 w-4 text-stitch-primary" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-on-surface">
                Auto-Pop Chat Head on New Message
              </p>
              <p className="text-xs text-on-surface-variant">
                Automatically pop a floating avatar preview when a new message arrives.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoPopChatHeadEnabled}
            disabled={!floatingChatEnabled}
            onClick={() => setAutoPopChatHeadEnabled(!autoPopChatHeadEnabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:opacity-40 ${
              autoPopChatHeadEnabled && floatingChatEnabled
                ? "bg-stitch-primary"
                : "bg-surface-container-highest"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-on-primary shadow-sm transition ${
                autoPopChatHeadEnabled ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Show on Mobile Screens (positive switch!) */}
        <div className="flex items-center justify-between gap-4 border-b border-outline-variant/30 pb-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-container-high text-on-surface">
              <Smartphone className="h-4 w-4 text-stitch-primary" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-on-surface">
                Show Floating Chat on Mobile Screens
              </p>
              <p className="text-xs text-on-surface-variant">
                Display the floating chat bubble on phones as well as tablets and desktops.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={showOnMobile}
            disabled={!floatingChatEnabled}
            onClick={() => setFloatingChatHideOnMobile(!floatingChatHideOnMobile)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:opacity-40 ${
              showOnMobile && floatingChatEnabled
                ? "bg-stitch-primary"
                : "bg-surface-container-highest"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-on-primary shadow-sm transition ${
                showOnMobile ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Corner Position */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-container-high text-on-surface">
              <CornerDownRight className="h-4 w-4 text-stitch-primary" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-on-surface">
                Floating Window Position
              </p>
              <p className="text-xs text-on-surface-variant">
                Choose which bottom corner holds the floating quick chat bubble and window.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1 rounded-xl border border-outline-variant/60 bg-surface-container-high p-1 text-xs font-semibold">
            <button
              type="button"
              disabled={!floatingChatEnabled}
              onClick={() => setFloatingChatPosition("left")}
              className={`rounded-lg px-3 py-1.5 transition disabled:opacity-40 ${
                floatingChatPosition === "left"
                  ? "bg-stitch-primary text-on-primary"
                  : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              Bottom-Left
            </button>
            <button
              type="button"
              disabled={!floatingChatEnabled}
              onClick={() => setFloatingChatPosition("right")}
              className={`rounded-lg px-3 py-1.5 transition disabled:opacity-40 ${
                floatingChatPosition === "right"
                  ? "bg-stitch-primary text-on-primary"
                  : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              Bottom-Right
            </button>
          </div>
        </div>
      </div>

      {/* Quick Action to Full Messenger & Always-on-Top Pop-Out */}
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href="/dashboard/messages"
          className="inline-flex items-center gap-2 rounded-xl bg-stitch-primary px-4 py-2 text-xs font-semibold text-on-primary hover:opacity-90"
        >
          <MessageCircle className="h-4 w-4" />
          <span>Open Full Messenger</span>
        </Link>
        {!nativeApp && (
          <button
            type="button"
            onClick={() => void openFloatingChatPopout(null)}
            className="inline-flex items-center gap-2 rounded-xl border border-outline-variant/60 bg-surface-container-high px-4 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
          >
            <PictureInPicture2 className="h-4 w-4 text-stitch-primary" />
            <span>Pop Out Floating Chat Window</span>
          </button>
        )}
      </div>
    </div>
  );
}
