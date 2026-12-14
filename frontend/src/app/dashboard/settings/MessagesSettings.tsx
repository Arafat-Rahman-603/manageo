"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  CornerDownRight,
  Download,
  ExternalLink,
  MessageCircle,
  PictureInPicture2,
  RefreshCw,
  Settings2,
  Smartphone,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useComm } from "@/context/CommContext";
import {
  dispatchClientNotification,
  getEffectiveNotificationPermission,
  getNativeBubbleStatus,
  getNativeFcmToken,
  isNativeBubblesAllowed,
  isNativeFcmSynced,
  isNativeManageoApp,
  openNativeBubbleSettings,
  openNativePhoneSettings,
  openNativeSystemBubbleSettings,
  refreshNativeBubbleStatus,
  requestEffectiveNotificationPermission,
  triggerNativeTestBubble,
  type EffectiveNotificationPermission,
  type NativeBubbleStatus,
} from "@/lib/notifications/dispatch-client-notification";
import { requestPushPermission } from "@/lib/notifications/firebase-client";
import { openFloatingChatPopout } from "@/lib/comm/popout";

type BrandGuideId = "samsung" | "xiaomi" | "oppo" | "vivo" | "stock";

interface BrandGuideConfig {
  id: BrandGuideId;
  label: string;
  steps: string[];
  banglaTip: string;
}

const ANDROID_BUBBLE_BRAND_GUIDES: BrandGuideConfig[] = [
  {
    id: "samsung",
    label: "Samsung",
    steps: [
      "Phone Settings → Notifications → Advanced settings → Floating notifications",
      "Select \"Bubbles\" (not Smart pop-up view alone).",
      "Settings → Apps → Manageo → Notifications → Bubbles → Choose \"All\".",
    ],
    banglaTip:
      "Samsung ফোনে Settings → Notifications → Advanced settings → Floating notifications থেকে \"Bubbles\" সিলেক্ট করুন, তারপর Manageo অ্যাপে \"All\" দিন।",
  },
  {
    id: "xiaomi",
    label: "Xiaomi / Redmi / POCO",
    steps: [
      "Phone Settings → Notifications & Control centre → Floating notifications → Allow Manageo.",
      "Settings → Apps → Manage apps → Manageo → Notifications → Bubbles → Allow all.",
      "Also turn ON Autostart & \"No restrictions\" under Battery saver for instant heads.",
    ],
    banglaTip:
      "Redmi/POCO ফোনে Manageo-র App Info → Notifications → Bubbles-এ \"All\" দিন এবং Autostart চালু রাখুন।",
  },
  {
    id: "oppo",
    label: "Oppo / Realme / OnePlus",
    steps: [
      "Phone Settings → Notification & status bar → More settings → Bubbles → Turn ON.",
      "App Info (Manageo) → Notifications → Bubbles → \"Allow all conversations to bubble\".",
    ],
    banglaTip:
      "Oppo/Realme/OnePlus-এ Settings → Notification & status bar → More settings → Bubbles অন করে Manageo-তে \"All\" সিলেক্ট করুন।",
  },
  {
    id: "vivo",
    label: "Vivo / iQOO",
    steps: [
      "Phone Settings → Notifications → Bubbles → Turn ON.",
      "Settings → Apps → See all apps → Manageo → Notifications → Bubbles → All.",
    ],
    banglaTip:
      "Vivo ফোনে Settings → Notifications → Bubbles অন করে Manageo → Notifications → Bubbles থেকে \"All\" দিন।",
  },
  {
    id: "stock",
    label: "Pixel / Stock Android",
    steps: [
      "Phone Settings → Notifications → Bubbles → Toggle ON (\"Allow apps to show bubbles\").",
      "Settings → Apps → Manageo → Notifications → Bubbles → \"All conversations can bubble\".",
    ],
    banglaTip:
      "প্রথমে \"Enable Chat Bubbles\" বাটনে ট্যাপ করে \"All conversations can bubble\" চালু করুন।",
  },
];

function detectBrandFromManufacturer(mfr?: string): BrandGuideId {
  const m = (mfr || "").toLowerCase();
  if (m.includes("samsung")) return "samsung";
  if (m.includes("xiaomi") || m.includes("redmi") || m.includes("poco")) return "xiaomi";
  if (m.includes("oppo") || m.includes("realme") || m.includes("oneplus")) return "oppo";
  if (m.includes("vivo") || m.includes("iqoo")) return "vivo";
  return "stock";
}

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
  const [bubbleStatus, setBubbleStatus] = useState<NativeBubbleStatus | null>(null);
  const [fcmReady, setFcmReady] = useState(false);
  const [selectedBrand, setSelectedBrand] = useState<BrandGuideId>("stock");
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [bgTestCountdown, setBgTestCountdown] = useState<number | null>(null);
  const [bgTestBusy, setBgTestBusy] = useState(false);
  const [testBanner, setTestBanner] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => {
      setNativeApp(isNativeManageoApp());
      setNotifPerm(getEffectiveNotificationPermission());
      setBubblesAllowed(isNativeBubblesAllowed());
      setFcmReady(Boolean(getNativeFcmToken() && isNativeFcmSynced()));
      const st = getNativeBubbleStatus();
      setBubbleStatus(st);
      if (st?.manufacturer) {
        setSelectedBrand(detectBrandFromManufacturer(st.manufacturer));
      }
      setRefreshingStatus(false);
    };
    const onBubbleResult = (ev: Event) => {
      const detail = (ev as CustomEvent<{ ok?: boolean }>).detail;
      if (detail?.ok) {
        setTestBanner(
          "Circular Test Chat Head dispatched! If it appears inside the notification shade first, tap the small square bubble icon (◳) on its corner to float it over your screen."
        );
      } else {
        setTestBanner(
          "Could not pop Chat Head yet — finish Step 1 and Step 2 above, then tap Refresh Status."
        );
      }
    };
    const timer = window.setTimeout(sync, 0);
    window.addEventListener("manageo-native-perm-change", sync);
    window.addEventListener("manageo-test-bubble-result", onBubbleResult);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("manageo-native-perm-change", sync);
      window.removeEventListener("manageo-test-bubble-result", onBubbleResult);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  useEffect(() => {
    if (bgTestCountdown === null || bgTestCountdown <= 0) return;
    const tid = window.setTimeout(() => {
      setBgTestCountdown((c) => (c === null || c <= 1 ? null : c - 1));
    }, 1000);
    return () => window.clearTimeout(tid);
  }, [bgTestCountdown]);

  const handleScheduleBackgroundBubbleTest = async () => {
    if (bgTestBusy) return;
    setBgTestBusy(true);
    try {
      await requestPushPermission().catch(() => false);
      const res = await fetch("/api/notifications/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "bubble", delaySeconds: 5 }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
      };
      if (res.ok && json.success) {
        setBgTestCountdown(5);
        setTestBanner(
          "Background Bubble Test scheduled for 5 seconds! Press Home / minimize Manageo NOW — you should see a circular Chat Head bubble arrive over your screen."
        );
      } else {
        setTestBanner(
          json.error ||
            "Could not schedule background test — ensure notifications & Push FCM are active."
        );
      }
    } catch {
      setTestBanner("Network error scheduling background bubble test.");
    } finally {
      setBgTestBusy(false);
    }
  };

  const activeBrandGuide = useMemo(
    () =>
      ANDROID_BUBBLE_BRAND_GUIDES.find((b) => b.id === selectedBrand) ||
      ANDROID_BUBBLE_BRAND_GUIDES[4],
    [selectedBrand]
  );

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
    let serverOk = false;
    try {
      const res = await fetch("/api/notifications/test", { method: "POST" });
      serverOk = res.ok;
    } catch {
      serverOk = false;
    }
    setTestBanner(
      serverOk
        ? "Device alert & server push dispatched! Check your notification shade."
        : ok
        ? "Local test notification dispatched! Check your notification shade."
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

      {/* Android Native Messenger-Style Floating Chat Heads — Responsive 3-Step Setup Wizard + Verifier */}
      {nativeApp ? (
        <div
          className={`rounded-2xl border p-3.5 sm:p-4 text-xs space-y-3.5 ${
            bubblesAllowed && fcmReady
              ? "border-outline-variant/50 bg-surface-container"
              : "border-warning/40 bg-surface-container"
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              {bubblesAllowed && fcmReady ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-success mt-0.5" />
              ) : (
                <Sparkles className="h-5 w-5 shrink-0 text-warning mt-0.5" />
              )}
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-bold text-on-surface leading-snug">
                  {bubblesAllowed && fcmReady
                    ? "Floating Chat Heads Ready (Over All Apps)"
                    : "3 Easy Steps to Turn ON Floating Chat Heads"}
                </p>
                <p className="text-on-surface-variant leading-relaxed">
                  {bubblesAllowed && fcmReady
                    ? "Your phone is configured for Messenger-style circular bubbles over every app — even when Manageo is closed."
                    : bubbleStatus && !bubbleStatus.supported
                      ? `Android ${bubbleStatus.androidVersion || "version"} detected — OS Chat Bubbles require Android 11+ (in-app floating chat still works inside Manageo).`
                      : "Follow these 3 quick taps so circular Manageo Chat Heads float over any app when a message arrives."}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setRefreshingStatus(true);
                refreshNativeBubbleStatus();
                void requestPushPermission().catch(() => false);
                window.setTimeout(() => setRefreshingStatus(false), 1200);
              }}
              className="inline-flex w-full sm:w-auto shrink-0 items-center justify-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container-high px-3 py-2 sm:py-1.5 text-[11px] font-semibold text-on-surface hover:bg-surface-container-highest"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshingStatus ? "animate-spin" : ""}`}
              />
              <span>Refresh Status</span>
            </button>
          </div>

          {/* Does Bubble Chat Work? Live Diagnostic Check Grid */}
          <div className="rounded-xl border border-outline-variant/40 bg-surface-container-low p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                Bubble Chat Readiness Check (কাজ করছে কিনা যাচাই)
              </p>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                  bubblesAllowed && fcmReady
                    ? "bg-success/15 text-success"
                    : "bg-warning/15 text-amber-700 dark:text-amber-300"
                }`}
              >
                {bubblesAllowed && fcmReady ? "All Checks Passed ✓" : "Setup Needed"}
              </span>
            </div>

            <div className="grid grid-cols-1 xs:grid-cols-2 sm:grid-cols-3 gap-2">
              {[
                {
                  label: "Android 11+ Bubbles",
                  ok: bubbleStatus ? bubbleStatus.supported : true,
                },
                {
                  label: "App Notifications",
                  ok: notifPerm === "granted",
                },
                {
                  label: "Background Push (FCM)",
                  ok: fcmReady,
                },
                {
                  label: "Phone Bubbles Switch",
                  ok: bubbleStatus ? bubbleStatus.systemBubblesEnabled : false,
                },
                {
                  label: "Manageo Bubbles (All)",
                  ok: bubbleStatus
                    ? bubbleStatus.appBubblePreference === "all" ||
                      bubbleStatus.appBubblePreference === "selected"
                    : bubblesAllowed,
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-2 rounded-lg border border-outline-variant/30 bg-surface-container px-2.5 py-1.5"
                >
                  <span className="truncate text-[11px] font-medium text-on-surface">
                    {item.label}
                  </span>
                  {item.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-warning" />
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Interactive 3-Step Checklist */}
          <div className="space-y-2.5">
            {/* Step 1: Allow Notifications & Sync FCM */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 rounded-xl border border-outline-variant/40 bg-surface-container-low p-3">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                    notifPerm === "granted" && fcmReady
                      ? "bg-success/15 text-success"
                      : "bg-warning/15 text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {notifPerm === "granted" && fcmReady ? "✓" : "1"}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-on-surface">
                    Step 1: Allow Notifications &amp; Background Push
                  </p>
                  <p className="text-[11px] text-on-surface-variant">
                    {notifPerm === "granted" && fcmReady
                      ? "Connected — this phone receives background push even when closed."
                      : notifPerm === "granted"
                        ? "Notifications allowed — tap Sync Push Token so closed-app alerts work."
                        : "Required first so Android can turn messages into bubbles."}
                  </p>
                </div>
              </div>
              {notifPerm !== "granted" || !fcmReady ? (
                <button
                  type="button"
                  onClick={() => void handleEnableNotifications()}
                  className="inline-flex w-full sm:w-auto shrink-0 items-center justify-center gap-1.5 rounded-xl bg-stitch-primary px-3 py-2 sm:py-1.5 text-xs font-semibold text-on-primary hover:opacity-90"
                >
                  <Bell className="h-3.5 w-3.5" />
                  <span>
                    {notifPerm === "granted" ? "Sync Push Token" : "Allow Notifications"}
                  </span>
                </button>
              ) : (
                <span className="self-start sm:self-center shrink-0 rounded-full bg-success/15 px-2.5 py-0.5 text-[11px] font-semibold text-success">
                  Done
                </span>
              )}
            </div>

            {/* Step 2: Enable Bubbles in Phone & App Settings */}
            <div className="space-y-2.5 rounded-xl border border-outline-variant/40 bg-surface-container-low p-3">
              <div className="flex items-start gap-2.5">
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                    bubblesAllowed
                      ? "bg-success/15 text-success"
                      : "bg-warning/15 text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {bubblesAllowed ? "✓" : "2"}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-on-surface">
                    Step 2: Turn ON Bubbles in Android Settings
                  </p>
                  <p className="text-[11px] text-on-surface-variant leading-relaxed">
                    Phone Bubbles:{" "}
                    <strong>
                      {bubbleStatus
                        ? bubbleStatus.systemBubblesEnabled
                          ? "ON"
                          : "OFF (Turn on in Phone Settings)"
                        : "Check below"}
                    </strong>{" "}
                    • Manageo Bubbles:{" "}
                    <strong>
                      {bubbleStatus
                        ? bubbleStatus.appBubblePreference === "all"
                          ? "All Conversations"
                          : bubbleStatus.appBubblePreference === "selected"
                            ? "Selected Only"
                            : "OFF"
                        : bubblesAllowed
                          ? "ON"
                          : "OFF"}
                    </strong>
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 pl-0 sm:pl-8">
                <button
                  type="button"
                  onClick={() => openNativeBubbleSettings()}
                  className="inline-flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl bg-stitch-primary px-3 py-2 sm:py-1.5 text-xs font-semibold text-on-primary hover:opacity-90"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  <span>Open Manageo Bubble Settings</span>
                </button>
                {bubbleStatus && !bubbleStatus.systemBubblesEnabled && (
                  <button
                    type="button"
                    onClick={() => openNativeSystemBubbleSettings()}
                    className="inline-flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container-high px-3 py-2 sm:py-1.5 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
                  >
                    <Settings2 className="h-3.5 w-3.5 text-stitch-primary" />
                    <span>Open Phone Notification Settings</span>
                  </button>
                )}
              </div>
            </div>

            {/* Step 3: Live Bubble Chat Tester (Instant + 5s Background Test) */}
            <div className="space-y-2.5 rounded-xl border border-outline-variant/40 bg-surface-container-low p-3">
              <div className="flex items-start gap-2.5">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-container text-[11px] font-bold text-on-primary-container">
                  3
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-on-surface">
                    Step 3: Test Bubble Chat Now (অ্যাপ খোলা ও বন্ধ অবস্থায় চেক করুন)
                  </p>
                  <p className="text-[11px] text-on-surface-variant leading-relaxed">
                    Use <strong>Instant Test</strong> to see a bubble immediately, or <strong>Background Test (5s)</strong> and press Home to confirm closed-app push bubbles work on your phone. If Android puts it in the notification shade first, tap the tiny square icon (◳) on its corner.
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 pl-0 sm:pl-8">
                <button
                  type="button"
                  disabled={notifPerm !== "granted"}
                  onClick={() => {
                    const ok = triggerNativeTestBubble();
                    if (!ok) {
                      setTestBanner("Could not reach native Android Bubble bridge.");
                    }
                  }}
                  className="inline-flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container-high px-3 py-2 sm:py-1.5 text-xs font-semibold text-on-surface hover:bg-surface-container-highest disabled:opacity-45"
                >
                  <MessageCircle className="h-3.5 w-3.5 text-stitch-primary" />
                  <span>Instant Test Bubble (Now)</span>
                </button>

                <button
                  type="button"
                  disabled={notifPerm !== "granted" || bgTestBusy}
                  onClick={() => void handleScheduleBackgroundBubbleTest()}
                  className="inline-flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl bg-stitch-primary px-3 py-2 sm:py-1.5 text-xs font-semibold text-on-primary hover:opacity-90 disabled:opacity-45"
                >
                  <Bell className="h-3.5 w-3.5" />
                  <span>
                    {bgTestCountdown !== null
                      ? `Minimize App Now (${bgTestCountdown}s)...`
                      : bgTestBusy
                        ? "Scheduling..."
                        : "Background Bubble Test (5s)"}
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Phone-Brand Specific Quick Menu Guide */}
          <div className="rounded-xl border border-outline-variant/40 bg-surface-container-low p-3 space-y-2.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Phone Brand Setup Guide (যদি অপশন খুঁজে না পান)
            </p>
            <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap gap-1.5 pb-0.5">
              {ANDROID_BUBBLE_BRAND_GUIDES.map((guide) => (
                <button
                  key={guide.id}
                  type="button"
                  onClick={() => setSelectedBrand(guide.id)}
                  className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                    selectedBrand === guide.id
                      ? "bg-stitch-primary text-on-primary"
                      : "bg-surface-container-high text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  {guide.label}
                </button>
              ))}
            </div>
            <ol className="list-decimal pl-5 space-y-1 text-[11px] text-on-surface leading-relaxed">
              {activeBrandGuide.steps.map((stepText) => (
                <li key={stepText}>{stepText}</li>
              ))}
            </ol>
            <p className="rounded-lg bg-surface-container px-2.5 py-1.5 text-[11px] text-on-surface-variant leading-relaxed">
              💡 {activeBrandGuide.banglaTip}
            </p>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-outline-variant/50 bg-surface-container p-4 text-xs space-y-2.5">
          <div className="flex items-start gap-2.5">
            <Smartphone className="h-4 w-4 shrink-0 text-stitch-primary mt-0.5" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-semibold text-on-surface">
                Want Messenger-Style Chat Heads Over Every App on Android?
              </p>
              <p className="text-on-surface-variant">
                Inside the PWA / browser, floating Chat Heads appear across all Manageo screens (and Desktop Chrome/Edge supports Always-on-Top Pop-Out below). To float circular Chat Heads over other phone apps like Messenger, install the Manageo Android APK.
              </p>
            </div>
          </div>
          <a
            href="https://github.com/Arafat-Rahman-603/manageo/releases/download/latest-android-apk/Manageo-Android.apk"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl bg-stitch-primary px-3.5 py-2 text-xs font-semibold text-on-primary hover:opacity-90"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download Manageo Android APK</span>
            <ExternalLink className="h-3 w-3" />
          </a>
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
