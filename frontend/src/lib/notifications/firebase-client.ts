import { getToken, Messaging } from "firebase/messaging";
import { getFirebaseMessaging } from "@/lib/firebase";
import { isActualIOS, isStandalonePWA } from "@/lib/device";
import { notifyNotificationsChanged } from "@/lib/notifications/notification-events";
import {
  dispatchClientNotification,
  getEffectiveNotificationPermission,
  getNativeFcmToken,
  isNativeManageoApp,
  requestEffectiveNotificationPermission,
} from "@/lib/notifications/dispatch-client-notification";

const WEB_TOKEN_STORAGE_KEY = "manageo_web_fcm_token";
const WEB_SYNC_AT_STORAGE_KEY = "manageo_web_fcm_synced_at";
const WEB_SYNC_UID_STORAGE_KEY = "manageo_web_fcm_uid";

let lastSyncedNativeToken = "";
let lastPushSyncError: string | null = null;
let inFlightWebSync: Promise<boolean> | null = null;

function dispatchPushSyncChange() {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event("manageo-push-sync-change"));
  } catch {
    // Ignore event dispatch errors
  }
}

export function getStoredWebFcmToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const tok = window.localStorage.getItem(WEB_TOKEN_STORAGE_KEY);
    return tok && tok.trim() ? tok.trim() : null;
  } catch {
    return null;
  }
}

export function getStoredWebFcmSyncedAt(): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = window.localStorage.getItem(WEB_SYNC_AT_STORAGE_KEY);
    const num = raw ? Number(raw) : 0;
    return Number.isFinite(num) ? num : 0;
  } catch {
    return 0;
  }
}

export function getStoredWebFcmUid(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const uid = window.localStorage.getItem(WEB_SYNC_UID_STORAGE_KEY);
    return uid && uid.trim() ? uid.trim() : null;
  } catch {
    return null;
  }
}

export function clearStoredWebFcmToken(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WEB_TOKEN_STORAGE_KEY);
    window.localStorage.removeItem(WEB_SYNC_AT_STORAGE_KEY);
    window.localStorage.removeItem(WEB_SYNC_UID_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function getLastPushSyncError(): string | null {
  return lastPushSyncError;
}

function detectWebPlatformTag(): string {
  if (typeof navigator === "undefined") return "web_desktop";
  const standalone = isStandalonePWA();
  const ua = navigator.userAgent || "";
  if (isActualIOS()) {
    return standalone ? "pwa_ios" : "web_ios";
  }
  if (/Android/i.test(ua)) {
    return standalone ? "pwa_android" : "web_android";
  }
  if (/Mobi|Mobile|Tablet/i.test(ua)) {
    return standalone ? "pwa_mobile" : "web_mobile";
  }
  return standalone ? "pwa_desktop" : "web_desktop";
}

// Broadcast notification refresh to all tabs and local components
export const broadcastNotificationRefresh = () => {
  notifyNotificationsChanged();
};

export const syncSubscriptionToBackend = async (
  fcmToken: string,
  platformOverride?: string,
  userId?: string
): Promise<boolean> => {
  try {
    const userAgent = navigator.userAgent;
    const platform = platformOverride || detectWebPlatformTag();

    console.log("[Firebase] Syncing FCM token to backend", platform);
    const res = await fetch("/api/notifications/sync-subscription", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fcmToken, userAgent, platform }),
    });
    if (res.ok && platform !== "android_native" && typeof window !== "undefined") {
      try {
        window.localStorage.setItem(WEB_TOKEN_STORAGE_KEY, fcmToken);
        window.localStorage.setItem(WEB_SYNC_AT_STORAGE_KEY, String(Date.now()));
        if (userId) {
          window.localStorage.setItem(WEB_SYNC_UID_STORAGE_KEY, userId);
        }
      } catch {
        // Ignore storage errors
      }
      lastPushSyncError = null;
      dispatchPushSyncChange();
    } else if (!res.ok) {
      lastPushSyncError = `Server sync failed (${res.status})`;
    }
    return res.ok;
  } catch (err) {
    lastPushSyncError = err instanceof Error ? err.message : "Network error during sync";
    console.error("[Firebase] Failed to sync FCM token to backend:", err);
    return false;
  }
};

async function syncNativeFcmIfAvailable(): Promise<boolean> {
  if (!isNativeManageoApp()) return false;
  const nativeToken = getNativeFcmToken();
  if (!nativeToken) return false;
  if (lastSyncedNativeToken === nativeToken && window.__MANAGEO_NATIVE_FCM_SYNCED__) {
    return true;
  }
  const ok = await syncSubscriptionToBackend(nativeToken, "android_native");
  if (ok) {
    lastSyncedNativeToken = nativeToken;
    window.__MANAGEO_NATIVE_FCM_SYNCED__ = true;
    window.dispatchEvent(new Event("manageo-native-perm-change"));
  }
  return ok;
}

async function waitForActiveServiceWorker(
  timeoutMs = 15000
): Promise<ServiceWorkerRegistration | undefined> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return undefined;
  }
  try {
    let registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration) {
      registration = await navigator.serviceWorker.getRegistration();
    }
    if (!registration) {
      registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    }
    if (registration.active) {
      return registration;
    }

    const readyReg = await Promise.race([
      navigator.serviceWorker.ready.then((r) => (r.active ? r : undefined)),
      new Promise<ServiceWorkerRegistration | undefined>((resolve) => {
        const pendingWorker = registration?.installing || registration?.waiting;
        if (pendingWorker) {
          const onStateChange = () => {
            if (pendingWorker.state === "activated" && registration?.active) {
              pendingWorker.removeEventListener("statechange", onStateChange);
              resolve(registration);
            }
          };
          pendingWorker.addEventListener("statechange", onStateChange);
        }
        window.setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
    if (readyReg) {
      return readyReg;
    }

    const registrations = await navigator.serviceWorker.getRegistrations();
    return registrations.find((r) => Boolean(r.active)) || registrations[0] || registration;
  } catch {
    return undefined;
  }
}

export const initFirebasePush = async (userId?: string): Promise<boolean> => {
  if (typeof window === "undefined") return false;

  if (isNativeManageoApp()) {
    return syncNativeFcmIfAvailable();
  }

  try {
    const messaging = await getFirebaseMessaging();
    if (!messaging) return false;

    const NotificationCtor = (window as { Notification?: typeof Notification }).Notification;
    if (NotificationCtor && NotificationCtor.permission === "granted") {
      return await registerFirebaseToken(messaging, userId);
    }
    return false;
  } catch (error) {
    console.error("[Firebase] Error initializing Firebase Push:", error);
    return false;
  }
};

export const requestPushPermission = async (userId?: string): Promise<boolean> => {
  if (typeof window === "undefined") return false;

  if (isNativeManageoApp()) {
    const perm = await requestEffectiveNotificationPermission();
    await syncNativeFcmIfAvailable();
    return perm === "granted";
  }

  try {
    const permission = await requestEffectiveNotificationPermission();
    if (permission === "granted") {
      const messaging = await getFirebaseMessaging();
      if (messaging) {
        await registerFirebaseToken(messaging, userId);
      }
      return true;
    }
    return false;
  } catch (error) {
    console.error("Error requesting push permission:", error);
    return getEffectiveNotificationPermission() === "granted";
  }
};

const registerFirebaseToken = async (
  messaging: Messaging,
  userId?: string
): Promise<boolean> => {
  if (inFlightWebSync) {
    return inFlightWebSync;
  }

  inFlightWebSync = (async () => {
    try {
      const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY;

      if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
        lastPushSyncError = "Service Workers are not supported in this browser";
        console.warn("[Firebase] Service Workers not supported");
        return false;
      }

      const registration = await waitForActiveServiceWorker(15000);
      if (!registration) {
        lastPushSyncError = "Background Service Worker failed to activate";
        return false;
      }

      const tokenOptions: {
        vapidKey?: string;
        serviceWorkerRegistration?: ServiceWorkerRegistration;
      } = {
        serviceWorkerRegistration: registration,
      };
      if (vapidKey) tokenOptions.vapidKey = vapidKey;

      const attemptGetToken = async (): Promise<string | null> => {
        try {
          return await Promise.race([
            getToken(messaging, tokenOptions),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 15000)),
          ]);
        } catch (err) {
          lastPushSyncError =
            err instanceof Error ? err.message : "Failed to fetch FCM registration token";
          return null;
        }
      };

      let currentToken = await attemptGetToken();
      if (!currentToken) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 1500));
        currentToken = await attemptGetToken();
      }

      if (currentToken) {
        console.log("[Firebase] Got FCM token:", currentToken.substring(0, 15) + "...");
        return await syncSubscriptionToBackend(currentToken, detectWebPlatformTag(), userId);
      }

      if (!lastPushSyncError) {
        lastPushSyncError = "Push token request timed out; check browser push service access";
      }
      console.log("[Firebase] Registration token not returned within timeout.");
      return false;
    } catch (err) {
      lastPushSyncError = err instanceof Error ? err.message : "Unexpected push registration error";
      console.log("[Firebase] An error occurred while retrieving token:", err);
      return false;
    } finally {
      inFlightWebSync = null;
    }
  })();

  return inFlightWebSync;
};

export const checkPushPermission = (): boolean => {
  if (typeof window === "undefined") return false;
  return getEffectiveNotificationPermission() === "granted";
};

// Listen for foreground messages
if (typeof window !== "undefined") {
  getFirebaseMessaging()
    .then((messaging) => {
      if (!messaging) return;

      import("firebase/messaging").then(({ onMessage }) => {
        onMessage(messaging, async (payload) => {
          console.log("[Firebase] Message received in foreground: ", payload);

          const notification = payload.notification || {};
          const data = payload.data || {};

          const title = notification.title || data.title || "New Notification";
          const body = notification.body || data.body || "";
          const url = data.url || "/dashboard";
          const isMsgPush = data.type === "comm_message";

          // Only show OS banner in foreground for non-chat alerts (chat uses SSE + IncomingMessageToast unless hidden)
          if (
            getEffectiveNotificationPermission() === "granted" &&
            (!isMsgPush || document.hidden || !document.hasFocus())
          ) {
            void dispatchClientNotification({
              title,
              body,
              url,
              channel:
                data.type === "comm_call" || data.type === "ai_incident"
                  ? "calls"
                  : isMsgPush
                    ? "messages"
                    : "reminders",
            });
          }

          notifyNotificationsChanged();
        });
      });
    })
    .catch(console.error);
}
