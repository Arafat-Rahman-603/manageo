"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, CheckCircle, AlertTriangle, Info, Loader2, RefreshCw, X } from "lucide-react";
import { useNotificationHealth } from "@/hooks/useNotificationHealth";
import {
  getLastPushSyncError,
  initFirebasePush,
  requestPushPermission,
} from "@/lib/notifications/firebase-client";
import { useSession } from "next-auth/react";
import { isActualIOS } from "@/lib/device";
import {
  dispatchClientNotification,
  isNativeManageoApp,
  openNativePhoneSettings,
  requestEffectiveNotificationPermission,
} from "@/lib/notifications/dispatch-client-notification";

interface NotificationHealthCardProps {
  compact?: boolean;
}

export function NotificationHealthCard({ compact = false }: NotificationHealthCardProps) {
  const router = useRouter();
  const { health, refresh } = useNotificationHealth();
  const { data: session } = useSession();
  const [actionLoading, setActionLoading] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [showHelp, setShowHelp] = useState(false);

  const handleEnableNotifications = async () => {
    setActionLoading(true);
    setTestResult(null);
    
    try {
      if (isNativeManageoApp()) {
        const perm = await requestEffectiveNotificationPermission();
        await refresh();
        if (perm === "granted") {
          setTestResult({ success: true, message: "Android notifications enabled successfully" });
        } else {
          setTestResult({ success: false, message: "Permission denied — open Phone Settings to allow Manageo notifications" });
        }
        return;
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const userId = (session?.user as any)?.id;

      // Initialize Firebase Push and request permission on THIS device
      const granted = await requestPushPermission(userId);

      if (granted) {
        const synced = await initFirebasePush(userId);
        await refresh();
        setTestResult({
          success: synced,
          message: synced
            ? "Notifications enabled and synced on this device"
            : getLastPushSyncError() ||
              "Permission granted — waiting for background push service sync",
        });
      } else {
        setTestResult({ success: false, message: "Permission was denied" });
      }
    } catch (error) {
      console.error("Failed to enable notifications:", error);
      setTestResult({ success: false, message: "Failed to enable notifications" });
    } finally {
      setActionLoading(false);
    }
  };

  const handleReconnect = async () => {
    setActionLoading(true);
    setTestResult(null);
    
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const userId = (session?.user as any)?.id;

      const synced = await initFirebasePush(userId);
      await refresh();
      setTestResult({
        success: synced,
        message: synced
          ? "Notifications synced for this device"
          : getLastPushSyncError() ||
            "Could not register push token on this browser — check browser push/Firebase permissions",
      });
    } catch (error) {
      console.error("Failed to reconnect notifications:", error);
      setTestResult({ success: false, message: "Failed to reconnect notifications" });
    } finally {
      setActionLoading(false);
    }
  };

  const handleRepairServiceWorker = async () => {
    setActionLoading(true);
    setTestResult(null);
    
    try {
      if (typeof window !== "undefined" && "serviceWorker" in navigator) {
        await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2000))
        ]);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const userId = (session?.user as any)?.id;
        if (userId) {
          await initFirebasePush(userId);
        }
        await refresh();
        setTestResult({ success: true, message: "Background service worker repaired successfully" });
      } else {
        setTestResult({ success: false, message: "Service workers are not supported by this browser" });
      }
    } catch (error) {
      console.error("Failed to repair service worker:", error);
      setTestResult({ success: false, message: "Failed to repair service worker" });
    } finally {
      setActionLoading(false);
    }
  };

  const handleTestNotification = async () => {
    setActionLoading(true);
    setTestResult(null);
    
    try {
      const localSent = await dispatchClientNotification({
        title: "Manageo Test Notification",
        body: "Notifications are active and ready on this device.",
        url: "/dashboard/settings",
        tag: `manageo-test-${Date.now()}`,
        channel: "reminders",
      });
      if (isNativeManageoApp()) {
        try {
          const serverRes = await fetch("/api/notifications/test", { method: "POST" });
          const serverData = await serverRes.json().catch(() => ({}));
          if (serverRes.ok) {
            setTestResult({ success: true, message: "Device & server push test sent to your phone" });
            return;
          }
          if (localSent) {
            setTestResult({
              success: true,
              message: `Local device alert shown (server push: ${serverData.error || "pending token sync"})`,
            });
            return;
          }
          throw new Error(serverData.details || serverData.error || "Failed to send notification");
        } catch (err) {
          if (localSent) {
            setTestResult({ success: true, message: "Local device alert shown on your phone" });
            return;
          }
          throw err;
        }
      }

      const res = await fetch("/api/notifications/test", { method: "POST" });
      const data = await res.json();
      
      if (!res.ok) {
        if (localSent) {
          setTestResult({ success: true, message: "Device test notification displayed (server push requires VAPID/FCM setup)" });
          return;
        }
        throw new Error(data.details || data.error || "Failed to send notification");
      }
      
      setTestResult({ success: true, message: "Test notification sent" });
    } catch (error: unknown) {
      console.error("Failed to send test notification:", error);
      setTestResult({ success: false, message: error instanceof Error ? error.message : "Failed to send test notification" });
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenSettings = () => {
    if (isNativeManageoApp() && openNativePhoneSettings()) {
      return;
    }
    setShowHelp(true);
  };

  const getStatusIcon = () => {
    switch (health.status) {
      case "HEALTHY":
        return <CheckCircle className="w-5 h-5 text-success" />;
      case "PERMISSION_DENIED":
      case "SERVICE_WORKER_MISSING":
      case "SERVICE_WORKER_NOT_READY":
      case "IDENTITY_MISMATCH":
        return <AlertTriangle className="w-5 h-5 text-error" />;
      case "BROWSER_UNSUPPORTED":
        return <Info className="w-5 h-5 text-on-surface-variant" />;
      case "IOS_PWA_REQUIRED":
        return <Info className="w-5 h-5 text-amber-400" />;
      default:
        return <AlertTriangle className="w-5 h-5 text-warning" />;
    }
  };

  const getStatusTitle = () => {
    switch (health.status) {
      case "HEALTHY":
        return "Notifications Enabled";
      case "IOS_PWA_REQUIRED":
        return "Add to Home Screen Required (iOS)";
      case "PERMISSION_REQUIRED":
        return "Notifications Not Enabled";
      case "PERMISSION_DENIED":
        return "Notifications Blocked";
      case "NOT_SUBSCRIBED":
        return "Subscription Needs Attention";
      case "SUBSCRIPTION_PENDING":
        return "Setting Up Notifications";
      case "SERVICE_WORKER_MISSING":
      case "SERVICE_WORKER_NOT_READY":
        return "Service Needs Attention";
      case "IDENTITY_MISMATCH":
        return "Account Connection Needs Attention";
      case "SERVER_SYNC_PROBLEM":
        return "Notification Connection Needs Attention";
      case "SYNC_STALE":
        return "Connection Needs Refresh";
      case "DISABLED":
        return "Notifications Disabled";
      case "BROWSER_UNSUPPORTED":
        return "Notifications Not Supported";
      default:
        return "Notification Status Unknown";
    }
  };

  const renderActionButtons = () => {
    if (actionLoading) {
      return (
        <button disabled className="px-4 py-2 rounded-xl bg-surface-variant/50 text-on-surface-variant text-sm font-medium flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" />
          Processing...
        </button>
      );
    }

    switch (health.status) {
      case "HEALTHY":
        return (
          <button
            onClick={handleTestNotification}
            className="px-4 py-2 rounded-xl bg-stitch-primary text-on-primary text-sm font-medium hover:bg-primary-fixed-dim transition-colors"
          >
            Send Test Notification
          </button>
        );
      case "IOS_PWA_REQUIRED":
        return (
          <button
            onClick={() => setShowHelp(true)}
            className="px-4 py-2 rounded-xl bg-amber-500 text-stone-950 text-sm font-semibold hover:bg-amber-400 transition-colors"
          >
            How to Install on iPhone
          </button>
        );
      case "PERMISSION_REQUIRED":
        return (
          <button
            onClick={handleEnableNotifications}
            className="px-4 py-2 rounded-xl bg-stitch-primary text-on-primary text-sm font-medium hover:bg-primary-fixed-dim transition-colors"
          >
            Enable Notifications
          </button>
        );
      case "PERMISSION_DENIED":
        return (
          <div className="flex gap-2">
            <button
              onClick={handleOpenSettings}
              className="px-4 py-2 rounded-xl bg-surface-variant/50 text-on-surface text-sm font-medium hover:bg-surface-variant transition-colors"
            >
              Fix Notification Settings
            </button>
            <button
              onClick={handleOpenSettings}
              className="px-4 py-2 rounded-xl border border-surface-variant/50 text-on-surface-variant text-sm font-medium hover:bg-surface-container transition-colors"
            >
              How to Fix
            </button>
          </div>
        );
      case "NOT_SUBSCRIBED":
      case "SUBSCRIPTION_PENDING":
      case "IDENTITY_MISMATCH":
      case "SERVER_SYNC_PROBLEM":
      case "SYNC_STALE":
        return (
          <button
            onClick={handleReconnect}
            className="px-4 py-2 rounded-xl bg-stitch-primary text-on-primary text-sm font-medium hover:bg-primary-fixed-dim transition-colors"
          >
            Reconnect Notifications
          </button>
        );
      case "SERVICE_WORKER_MISSING":
      case "SERVICE_WORKER_NOT_READY":
        return (
          <button
            onClick={handleRepairServiceWorker}
            className="px-4 py-2 rounded-xl bg-stitch-primary text-on-primary text-sm font-medium hover:bg-primary-fixed-dim transition-colors"
          >
            Repair Notifications
          </button>
        );
      case "DISABLED":
        return (
          <button
            onClick={() => router.push("/dashboard/settings/notifications")}
            className="px-4 py-2 rounded-xl bg-surface-variant/50 text-on-surface text-sm font-medium hover:bg-surface-variant transition-colors"
          >
            Enable in Settings
          </button>
        );
      case "BROWSER_UNSUPPORTED":
        return null;
      default:
        return (
          <button
            onClick={refresh}
            className="px-4 py-2 rounded-xl bg-surface-variant/50 text-on-surface text-sm font-medium hover:bg-surface-variant transition-colors flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4" />
            Check Again
          </button>
        );
    }
  };

  if (compact) {
    return (
      <div className="rounded-2xl bg-surface-container/60 backdrop-blur-xl p-4 shadow-md">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {getStatusIcon()}
            <div>
              <p className="text-sm font-semibold text-on-surface">{getStatusTitle()}</p>
              <p className="text-xs text-on-surface-variant">{health.message}</p>
            </div>
          </div>
          {renderActionButtons()}
        </div>
        {testResult && (
          <div className={`mt-3 p-2 rounded-lg text-xs ${testResult.success ? 'bg-success/10 text-success' : 'bg-error/10 text-error'}`}>
            {testResult.message}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="rounded-2xl bg-surface-container/60 backdrop-blur-xl p-5 shadow-md">
        <div className="flex items-start gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-surface-container-high flex items-center justify-center shrink-0">
            <Bell className="w-5 h-5 text-stitch-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-sm font-bold text-on-surface flex items-center gap-2">
              {getStatusTitle()}
              {getStatusIcon()}
            </h3>
            <p className="text-xs text-on-surface-variant mt-1">{health.message}</p>
            {typeof health.details.activeDeviceCount === "number" && (
              <p className="text-[11px] text-on-surface-variant/85 mt-1">
                Registered devices: {health.details.activeDeviceCount} · This device:{" "}
                <span className="font-semibold text-on-surface">
                  {health.details.currentDeviceSubscribed ? "Synced" : "Not synced"}
                </span>
              </p>
            )}
          </div>
        </div>




        {health.status === "SERVER_SYNC_PROBLEM" && (
          <div className="mt-4 p-3 rounded-xl bg-warning/10 space-y-1">
            <p className="text-xs text-warning font-medium">Manageo could not confirm a valid notification connection for this account.</p>
            <p className="text-xs text-on-surface-variant">This may happen if you recently cleared browser data or reinstalled the app.</p>
          </div>
        )}

        <div className="mt-4 flex items-center gap-2">
          {renderActionButtons()}
          {health.status !== "HEALTHY" && health.status !== "BROWSER_UNSUPPORTED" && (
            <button
              onClick={refresh}
              className="px-4 py-2 rounded-xl border border-surface-variant/50 text-on-surface-variant text-sm font-medium hover:bg-surface-container transition-colors flex items-center gap-2"
            >
              <RefreshCw className="w-4 h-4" />
              Check Again
            </button>
          )}
        </div>

        {testResult && (
          <div className={`mt-3 p-3 rounded-xl text-xs ${testResult.success ? 'bg-success/10 text-success' : 'bg-error/10 text-error'}`}>
            {testResult.message}
          </div>
        )}
      </div>

      {showHelp && <NotificationHelpModal onClose={() => setShowHelp(false)} />}
    </>
  );
}

function NotificationHelpModal({ onClose }: { onClose: () => void }) {
  const userAgent = typeof window !== "undefined" ? navigator.userAgent : "";
  const isIOS = isActualIOS();
  const isAndroid = /Android/i.test(userAgent);
  const isChrome = /Chrome/i.test(userAgent) && !/Edge/i.test(userAgent);
  const isSafari = /Safari/i.test(userAgent) && !/Chrome/i.test(userAgent);

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50" onClick={onClose}>
      <div className="bg-surface rounded-2xl p-6 max-w-md w-full max-h-[80vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-on-surface">How to Enable Notifications</h3>
          <button onClick={onClose} aria-label="Close" className="w-8 h-8 rounded-lg bg-surface-variant flex items-center justify-center text-on-surface-variant hover:bg-surface-variant/80">
            <X className="w-4 h-4" />
          </button>
        </div>

        {isIOS && (
          <div className="space-y-3">
            <p className="text-sm font-semibold text-amber-400">For iPhone & iPad (iOS 16.4+):</p>
            <ol className="text-sm text-on-surface space-y-2 list-decimal ml-4">
              <li>Open Manageo in Safari</li>
              <li>Tap the Share button at the bottom</li>
              <li>Scroll and tap &quot;Add to Home Screen&quot;</li>
              <li>Tap &quot;Add&quot; in the top-right corner</li>
              <li>Open Manageo from your Home Screen</li>
              <li>Tap &quot;Enable Notifications&quot; and allow permission</li>
            </ol>
          </div>
        )}

        {!isIOS && isAndroid && isChrome && (
          <div className="space-y-3">
            <p className="text-sm text-on-surface-variant">For Android Chrome:</p>
            <ol className="text-sm text-on-surface space-y-2 list-decimal ml-4">
              <li>Open manageo.axiomixs.com in Chrome</li>
              <li>Tap the site information icon (🔒 or ⓘ)</li>
              <li>Tap Permissions</li>
              <li>Tap Notifications</li>
              <li>Select Allow</li>
              <li>Return to Manageo</li>
              <li>Tap &quot;Check Again&quot;</li>
            </ol>
          </div>
        )}

        {isSafari && (
          <div className="space-y-3">
            <p className="text-sm text-on-surface-variant">For Safari:</p>
            <ol className="text-sm text-on-surface space-y-2 list-decimal ml-4">
              <li>Open Safari settings</li>
              <li>Go to Websites → Notifications</li>
              <li>Find manageo.axiomixs.com</li>
              <li>Change setting to Allow</li>
              <li>Return to Manageo</li>
              <li>Tap &quot;Check Again&quot;</li>
            </ol>
          </div>
        )}

        {!isAndroid && !isSafari && (
          <div className="space-y-3">
            <p className="text-sm text-on-surface-variant">To enable notifications:</p>
            <ol className="text-sm text-on-surface space-y-2 list-decimal ml-4">
              <li>Open your browser settings</li>
              <li>Find site permissions or notifications</li>
              <li>Locate manageo.axiomixs.com</li>
              <li>Allow notifications</li>
              <li>Return to Manageo</li>
              <li>Tap &quot;Check Again&quot;</li>
            </ol>
          </div>
        )}

        <div className="mt-6 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-stitch-primary text-on-primary text-sm font-medium hover:bg-primary-fixed-dim transition-colors"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
