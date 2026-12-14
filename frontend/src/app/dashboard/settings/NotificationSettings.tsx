"use client";

import { useState, useEffect } from "react";
import { AlertTriangle, Bell, Moon, Settings2, Sun } from "lucide-react";
import { requestPushPermission } from "@/lib/notifications/firebase-client";
import { useSession } from "next-auth/react";
import { NotificationHealthCard } from "@/components/notifications/NotificationHealthCard";
import {
  dispatchClientNotification,
  getEffectiveNotificationPermission,
  isNativeManageoApp,
  openNativePhoneSettings,
} from "@/lib/notifications/dispatch-client-notification";

function formatTime12h(timeStr: string = "00:00") {
  if (!timeStr) return "12:00 AM";
  const [hStr, mStr] = timeStr.split(":");
  let h = parseInt(hStr || "0", 10);
  const m = mStr || "00";
  if (isNaN(h)) return "12:00 AM";
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12;
  h = h ? h : 12;
  return `${h}:${m} ${ampm}`;
}

export default function NotificationSettings() {
  const { data: session } = useSession();
  const [preferences, setPreferences] = useState({
    pushEnabled: false,
    taskReminders: true,
    routineReminders: true,
    dailyOverview: {
      enabled: true,
      time: "00:00",
    },
    morningSummary: {
      enabled: true,
      time: "07:00",
    },
    quietHours: {
      enabled: false,
      start: "22:00",
      end: "07:00",
    },
    timezone: "UTC",
  });
  const [loading, setLoading] = useState(true);
  const [pushStatus, setPushStatus] = useState<"granted" | "denied" | "default" | "unsupported">("default");
  const [saveError, setSaveError] = useState<string | null>(null);

  const fetchPreferences = async () => {
    try {
      setLoading(true);
      const browserTimezone = typeof window !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
      const res = await fetch(`/api/notifications/preferences?timezone=${encodeURIComponent(browserTimezone)}`);
      if (res.ok) {
        const data = await res.json();
        if (data.preferences) {
          setPreferences({
            ...data.preferences,
            dailyOverview: data.preferences.dailyOverview || { enabled: true, time: "00:00" },
            morningSummary: data.preferences.morningSummary || { enabled: true, time: "07:00" },
          });
        }
      }
    } catch (error: unknown) {
      console.error("Failed to load notification preferences", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncStatus = () => {
      setPushStatus(getEffectiveNotificationPermission());
    };
    const timer = setTimeout(syncStatus, 0);
    window.addEventListener("manageo-native-perm-change", syncStatus);
    window.addEventListener("focus", syncStatus);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("manageo-native-perm-change", syncStatus);
      window.removeEventListener("focus", syncStatus);
    };
  }, []);

  useEffect(() => {
    if (session?.user) {
      const timer = setTimeout(() => {
        fetchPreferences();
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [session]);

  const updatePreference = async (key: string, value: boolean | string) => {
    const newPrefs = { ...preferences, [key]: value };
    setPreferences(newPrefs);
    await savePreferences(newPrefs);
  };

  const updateDailyOverview = async (key: string, value: boolean | string) => {
    const newPrefs = {
      ...preferences,
      dailyOverview: { ...preferences.dailyOverview, [key]: value },
    };
    setPreferences(newPrefs);
    await savePreferences(newPrefs);
  };

  const updateMorningSummary = async (key: string, value: boolean | string) => {
    const newPrefs = {
      ...preferences,
      morningSummary: { ...preferences.morningSummary, [key]: value },
    };
    setPreferences(newPrefs);
    await savePreferences(newPrefs);
  };

  const updateQuietHours = async (key: string, value: boolean | string) => {
    const newPrefs = { ...preferences, quietHours: { ...preferences.quietHours, [key]: value } };
    setPreferences(newPrefs);
    await savePreferences(newPrefs);
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const savePreferences = async (newPrefs: any) => {
    try {
      setSaveError(null);
      const res = await fetch("/api/notifications/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newPrefs),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setSaveError(errData.error || "Failed to save notification preferences.");
      }
    } catch (error: unknown) {
      console.error("Failed to save preferences", error);
      setSaveError("Could not reach server to save notification preferences.");
    }
  };

  const enablePush = async () => {
    try {
      const granted = await requestPushPermission();
      if (granted) {
        setPushStatus("granted");
        updatePreference("pushEnabled", true);
      } else {
        setPushStatus("denied");
      }
    } catch (error: unknown) {
      console.error("Failed to request push permission", error);
    }
  };

  const [testStatus, setTestStatus] = useState<{ status: 'idle' | 'loading' | 'success' | 'error', message?: string }>({ status: 'idle' });
  const [debugInfo, setDebugInfo] = useState<Record<string, unknown> | null>(null);
  const [showDebug, setShowDebug] = useState(false);

  const sendTestNotification = async () => {
    try {
      setTestStatus({ status: 'loading' });
      const localSent = await dispatchClientNotification({
        title: "Manageo Notification Test",
        body: "Alerts, calls & reminders are active on this device.",
        url: "/dashboard/settings",
        tag: `manageo-settings-test-${Date.now()}`,
        channel: "reminders",
      });
      const res = await fetch("/api/notifications/test", { method: "POST" });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        if (localSent) {
          setTestStatus({
            status: 'success',
            message: isNativeManageoApp()
              ? 'Local Android alert shown (server FCM push pending token registration)'
              : 'Browser/PWA test notification triggered!',
          });
          setTimeout(() => setTestStatus({ status: 'idle' }), 5000);
          return;
        }
        throw new Error(data.details || data.error || "Failed to send notification");
      }

      setTestStatus({
        status: 'success',
        message: isNativeManageoApp()
          ? 'Device & server FCM test notification sent!'
          : 'Test notification sent successfully!',
      });
      setTimeout(() => setTestStatus({ status: 'idle' }), 5000);
    } catch (error: unknown) {
      console.error("Failed to send test notification", error);
      setTestStatus({ status: 'error', message: error instanceof Error ? error.message : "An unexpected error occurred." });
    }
  };

  const fetchDebugInfo = async () => {
    try {
      const res = await fetch("/api/notifications/debug");
      const data = await res.json();
      setDebugInfo(data);
      setShowDebug(true);
    } catch (error: unknown) {
      console.error("Failed to fetch debug info", error);
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-on-surface-variant">Loading preferences...</div>;
  }

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-xl font-bold text-on-surface mb-2 flex items-center gap-2">
          <Bell className="w-5 h-5 text-stitch-primary" />
          Notification Preferences
        </h2>
        <p className="text-sm text-on-surface-variant max-w-2xl">
          Manage how and when Manageo sends you alerts, reminders, and summaries.
        </p>
      </div>

      <div className="space-y-6">
        {saveError && (
          <div className="p-3.5 rounded-xl bg-error/10 border border-error/30 text-error text-xs font-medium flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{saveError}</span>
          </div>
        )}
        <NotificationHealthCard />
        
        {/* Push Enable Section */}
        <div className="bg-surface-container rounded-2xl p-6 border border-surface-variant/30 space-y-4">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div>
              <h3 className="text-base font-semibold text-on-surface mb-1">Push Notifications</h3>
              <p className="text-sm text-on-surface-variant">
                Receive alerts directly on this device for messages, calls, and reminders.
              </p>
              {pushStatus === "denied" && (
                <p className="text-xs text-red-500 mt-2 font-medium">
                  Notifications are blocked by your {isNativeManageoApp() ? "phone OS" : "browser"}. Please enable them in settings.
                </p>
              )}
              {pushStatus === "unsupported" && (
                <p className="text-xs text-orange-400 mt-2 font-medium">
                  Web push is not supported on this browser or device. On iOS, add this app to your Home Screen to enable push.
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {pushStatus === "granted" && (preferences.pushEnabled || isNativeManageoApp()) ? (
                <button
                  onClick={() => updatePreference("pushEnabled", false)}
                  className="px-4 py-2 rounded-xl bg-surface-variant/50 text-on-surface text-sm font-medium hover:bg-surface-variant transition-colors"
                >
                  Disable Push
                </button>
              ) : (
                <button
                  onClick={enablePush}
                  disabled={pushStatus === "unsupported"}
                  className="px-4 py-2 rounded-xl bg-stitch-primary text-on-primary text-sm font-semibold hover:bg-primary-fixed-dim transition-colors disabled:opacity-50"
                >
                  Enable Notifications
                </button>
              )}
              {isNativeManageoApp() && (
                <button
                  type="button"
                  onClick={() => openNativePhoneSettings()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-outline-variant/60 bg-surface-container-high text-on-surface text-xs font-semibold hover:bg-surface-container-highest transition-colors"
                >
                  <Settings2 className="w-3.5 h-3.5 text-stitch-primary" />
                  Open Phone Settings
                </button>
              )}
            </div>
          </div>

          {pushStatus !== "granted" && (
            <div className="rounded-xl border border-warning/40 bg-warning/10 p-3.5 text-xs text-on-surface space-y-1.5">
              <p className="font-semibold text-warning flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                Action required: Notifications are not turned ON yet
              </p>
              <ul className="list-disc pl-4 space-y-0.5 text-on-surface-variant">
                <li>Tap <strong>Enable Notifications</strong> above to grant permission.</li>
                <li>On Android: open <strong>Phone Settings → Apps → Manageo → Notifications</strong> and turn ON <strong>Allow notifications</strong> &amp; <strong>Pop on screen</strong>.</li>
                <li>Set <strong>Battery</strong> to <strong>Unrestricted</strong> so alerts and call rings arrive promptly.</li>
              </ul>
            </div>
          )}
        </div>

        {/* Channels Settings */}
        <div className="space-y-4">
          <h3 className="text-sm font-bold text-on-surface-variant uppercase tracking-wider">Alert Types</h3>
          
          <label className="flex items-center justify-between p-4 bg-surface-container/50 rounded-xl cursor-pointer hover:bg-surface-container transition-colors">
            <span className="text-sm font-medium text-on-surface">Task Reminders</span>
            <input type="checkbox" checked={preferences.taskReminders} onChange={(e) => updatePreference("taskReminders", e.target.checked)} className="rounded border-surface-variant/50 bg-transparent text-stitch-primary focus:ring-stitch-primary/30" />
          </label>
          <label className="flex items-center justify-between p-4 bg-surface-container/50 rounded-xl cursor-pointer hover:bg-surface-container transition-colors">
            <span className="text-sm font-medium text-on-surface">Routine Reminders</span>
            <input type="checkbox" checked={preferences.routineReminders} onChange={(e) => updatePreference("routineReminders", e.target.checked)} className="rounded border-surface-variant/50 bg-transparent text-stitch-primary focus:ring-stitch-primary/30" />
          </label>
        </div>

        {/* Daily Overview */}
        <div className="space-y-4 pt-4 border-t border-surface-variant/20">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Moon className="w-4 h-4 text-stitch-primary" />
              <h3 className="text-sm font-bold text-on-surface-variant uppercase tracking-wider">
                Daily Overview
              </h3>
            </div>
            <span className="text-xs px-2.5 py-1 rounded-full bg-surface-variant/40 text-on-surface-variant font-medium">
              {formatTime12h(preferences.dailyOverview?.time || "00:00")} Local Time
            </span>
          </div>
          <div className="bg-surface-container/50 rounded-xl p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-on-surface">Daily Overview Summary</p>
                <p className="text-xs text-on-surface-variant mt-0.5">
                  Sends a daily summary at your preferred time in your timezone with planned tasks, routines, and reminders.
                </p>
              </div>
              <input
                type="checkbox"
                checked={preferences.dailyOverview?.enabled !== false}
                onChange={(e) => updateDailyOverview("enabled", e.target.checked)}
                className="rounded border-surface-variant/50 bg-transparent text-stitch-primary focus:ring-stitch-primary/30"
              />
            </div>
            {preferences.dailyOverview?.enabled !== false && (
              <div className="pt-2 border-t border-surface-variant/20 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <label className="block text-xs font-medium text-on-surface-variant">
                    Delivery Time
                  </label>
                  <p className="text-[11px] text-on-surface-variant/70">
                    Default is 12:00 AM (Midnight) in your local timezone.
                  </p>
                </div>
                <input
                  type="time"
                  value={preferences.dailyOverview?.time || "00:00"}
                  onChange={(e) => updateDailyOverview("time", e.target.value)}
                  className="bg-surface-variant/30 border border-surface-variant/50 rounded-lg px-3 py-1.5 text-sm text-on-surface focus:outline-none focus:border-stitch-primary"
                />
              </div>
            )}
          </div>
        </div>

        {/* Morning Summary */}
        <div className="space-y-4 pt-4 border-t border-surface-variant/20">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sun className="w-4 h-4 text-amber-400" />
              <h3 className="text-sm font-bold text-on-surface-variant uppercase tracking-wider">
                Morning Summary
              </h3>
            </div>
          </div>
          <div className="bg-surface-container/50 rounded-xl p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-on-surface">Morning Agenda Alert</p>
                <p className="text-xs text-on-surface-variant mt-0.5">
                  Tells you what you need to do today, upcoming routines, and your first scheduled task.
                </p>
              </div>
              <input
                type="checkbox"
                checked={preferences.morningSummary?.enabled !== false}
                onChange={(e) => updateMorningSummary("enabled", e.target.checked)}
                className="rounded border-surface-variant/50 bg-transparent text-stitch-primary focus:ring-stitch-primary/30"
              />
            </div>
            {preferences.morningSummary?.enabled !== false && (
              <div className="pt-2 border-t border-surface-variant/20 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <label className="block text-xs font-medium text-on-surface-variant">
                    Delivery Time
                  </label>
                  <p className="text-[11px] text-on-surface-variant/70">
                    Default is 07:00 AM in your timezone.
                  </p>
                </div>
                <input
                  type="time"
                  value={preferences.morningSummary?.time || "07:00"}
                  onChange={(e) => updateMorningSummary("time", e.target.value)}
                  className="bg-surface-variant/30 border border-surface-variant/50 rounded-lg px-3 py-1.5 text-sm text-on-surface focus:outline-none focus:border-stitch-primary"
                />
              </div>
            )}
          </div>
        </div>

        {/* Quiet Hours */}
        <div className="space-y-4 pt-4 border-t border-surface-variant/20">
          <h3 className="text-sm font-bold text-on-surface-variant uppercase tracking-wider">Quiet Hours</h3>
          <p className="text-xs text-on-surface-variant">During quiet hours, reminders will be delayed or suppressed.</p>
          
          <div className="bg-surface-container/50 rounded-xl p-4 space-y-4">
            <label className="flex items-center gap-3 cursor-pointer">
              <input type="checkbox" checked={preferences.quietHours.enabled} onChange={(e) => updateQuietHours("enabled", e.target.checked)} className="rounded border-surface-variant/50 bg-transparent text-stitch-primary focus:ring-stitch-primary/30" />
              <span className="text-sm font-medium text-on-surface">Enable Quiet Hours</span>
            </label>
            
            {preferences.quietHours.enabled && (
              <div className="flex flex-wrap items-center gap-4 pt-2">
                <div>
                  <label className="block text-xs text-on-surface-variant mb-1">Start Time</label>
                  <input type="time" value={preferences.quietHours.start} onChange={(e) => updateQuietHours("start", e.target.value)} className="bg-surface-variant/30 border border-surface-variant/50 rounded-lg px-3 py-1.5 text-sm text-on-surface focus:outline-none focus:border-stitch-primary" />
                </div>
                <div>
                  <label className="block text-xs text-on-surface-variant mb-1">End Time</label>
                  <input type="time" value={preferences.quietHours.end} onChange={(e) => updateQuietHours("end", e.target.value)} className="bg-surface-variant/30 border border-surface-variant/50 rounded-lg px-3 py-1.5 text-sm text-on-surface focus:outline-none focus:border-stitch-primary" />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Timezone */}
        <div className="space-y-4 pt-4 border-t border-surface-variant/20">
          <h3 className="text-sm font-bold text-on-surface-variant uppercase tracking-wider">Timezone</h3>
          <p className="text-xs text-on-surface-variant">Your current timezone for notifications and quiet hours.</p>
          
          <div className="bg-surface-container/50 rounded-xl p-4">
            <label className="block text-xs text-on-surface-variant mb-1">Notification Timezone</label>
            <select 
              value={preferences.timezone}
              onChange={(e) => updatePreference("timezone", e.target.value)}
              className="bg-surface-variant/30 border border-surface-variant/50 rounded-lg px-3 py-2 text-sm text-on-surface focus:outline-none focus:border-stitch-primary w-full max-w-xs"
            >
              {typeof Intl !== 'undefined' && Intl.supportedValuesOf ? (
                Intl.supportedValuesOf('timeZone').map(tz => (
                  <option key={tz} value={tz}>{tz}</option>
                ))
              ) : (
                <option value={preferences.timezone}>{preferences.timezone}</option>
              )}
            </select>
          </div>
        </div>
        
        {/* Testing */}
        <div className="space-y-4 pt-4 border-t border-surface-variant/20">
          <h3 className="text-sm font-bold text-on-surface-variant uppercase tracking-wider">Verification</h3>
          <div className="flex flex-col items-start gap-3">
            <button 
              onClick={sendTestNotification}
              disabled={pushStatus !== "granted" || testStatus.status === 'loading'}
              className="px-4 py-2 rounded-xl border border-surface-variant/50 text-on-surface text-sm font-medium hover:bg-surface-container transition-colors disabled:opacity-50"
            >
              {testStatus.status === 'loading' ? "Sending..." : "Send Test Notification"}
            </button>
            {testStatus.status === 'error' && (
              <p className="text-sm text-red-500 font-medium bg-red-500/10 p-3 rounded-lg border border-red-500/20 max-w-full overflow-hidden text-ellipsis">
                Error: {testStatus.message}
              </p>
            )}
            {testStatus.status === 'success' && (
              <p className="text-sm text-green-500 font-medium">
                {testStatus.message}
              </p>
            )}
            <button
              onClick={fetchDebugInfo}
              className="px-4 py-2 rounded-xl border border-surface-variant/30 text-on-surface-variant text-xs font-medium hover:bg-surface-container transition-colors"
            >
              View Debug Info
            </button>
            {showDebug && debugInfo && (
              <div className="w-full bg-surface-variant/20 rounded-lg p-3 text-xs font-mono text-on-surface-variant overflow-x-auto">
                <pre>{JSON.stringify(debugInfo, null, 2)}</pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
