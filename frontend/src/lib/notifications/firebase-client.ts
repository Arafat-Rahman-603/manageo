import { getToken, Messaging } from "firebase/messaging";
import { getFirebaseMessaging } from "@/lib/firebase";
import { notifyNotificationsChanged } from "@/lib/notifications/notification-events";
import {
  dispatchClientNotification,
  getEffectiveNotificationPermission,
  getNativeFcmToken,
  isNativeManageoApp,
  requestEffectiveNotificationPermission,
} from "@/lib/notifications/dispatch-client-notification";

let lastSyncedNativeToken = "";

// Broadcast notification refresh to all tabs and local components
export const broadcastNotificationRefresh = () => {
  notifyNotificationsChanged();
};

export const syncSubscriptionToBackend = async (
  fcmToken: string,
  platformOverride?: string
): Promise<boolean> => {
  try {
    const userAgent = navigator.userAgent;
    const platform = platformOverride || navigator.platform;

    console.log("[Firebase] Syncing FCM token to backend", platform);
    const res = await fetch("/api/notifications/sync-subscription", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fcmToken, userAgent, platform }),
    });
    return res.ok;
  } catch (err) {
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

export const initFirebasePush = async (_userId?: string) => {
  if (typeof window === "undefined") return;

  if (isNativeManageoApp()) {
    await syncNativeFcmIfAvailable();
    return;
  }

  try {
    const messaging = await getFirebaseMessaging();
    if (!messaging) return;

    if (Notification.permission === "granted") {
      await registerFirebaseToken(messaging);
    }
  } catch (error) {
    console.error("[Firebase] Error initializing Firebase Push:", error);
  }
};

export const requestPushPermission = async (): Promise<boolean> => {
  if (typeof window === "undefined") return false;

  if (isNativeManageoApp()) {
    const perm = await requestEffectiveNotificationPermission();
    await syncNativeFcmIfAvailable();
    return perm === "granted";
  }

  try {
    const permission = await requestEffectiveNotificationPermission();
    if (permission === 'granted') {
      const messaging = await getFirebaseMessaging();
      if (messaging) {
        await registerFirebaseToken(messaging);
      }
      return true;
    }
    return false;
  } catch (error) {
    console.error('Error requesting push permission:', error);
    return getEffectiveNotificationPermission() === 'granted';
  }
};

const registerFirebaseToken = async (messaging: Messaging) => {
  try {
    const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY;
    
    // Check if service workers are supported in this browser
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
      console.warn("[Firebase] Service Workers not supported");
      return;
    }

    // Ensure Manageo service worker (/sw.js) is registered for background push even when browser is closed
    let registration: ServiceWorkerRegistration | undefined;
    try {
      registration = await navigator.serviceWorker.getRegistration();
      if (!registration) {
        registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      }
      const readyReg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 3000))
      ]);
      if (readyReg) {
        registration = readyReg;
      }

      if (!registration) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        if (registrations && registrations.length > 0) {
          registration = registrations[0];
        }
      }
    } catch {
      // ignore
    }

    const tokenOptions: { vapidKey?: string; serviceWorkerRegistration?: ServiceWorkerRegistration } = {};
    if (vapidKey) tokenOptions.vapidKey = vapidKey;
    if (registration) tokenOptions.serviceWorkerRegistration = registration;

    const currentToken = await Promise.race([
      getToken(messaging, tokenOptions),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000))
    ]);

    if (currentToken) {
      console.log("[Firebase] Got FCM token:", currentToken.substring(0, 15) + "...");
      await syncSubscriptionToBackend(currentToken);
    } else {
      console.log("[Firebase] Registration token not returned within timeout.");
    }
  } catch (err) {
    console.log("[Firebase] An error occurred while retrieving token:", err);
  }
};

export const checkPushPermission = (): boolean => {
  if (typeof window === 'undefined') return false;
  return getEffectiveNotificationPermission() === 'granted';
};

// Listen for foreground messages
if (typeof window !== 'undefined') {
  getFirebaseMessaging().then((messaging) => {
    if (!messaging) return;

    import('firebase/messaging').then(({ onMessage }) => {
      onMessage(messaging, async (payload) => {
        console.log('[Firebase] Message received in foreground: ', payload);

        // Extract notification data from payload
        const notification = payload.notification || {};
        const data = payload.data || {};

        const title = notification.title || data.title || 'New Notification';
        const body = notification.body || data.body || '';
        const url = data.url || '/dashboard';

        // 1. Show browser/PWA/native notification popup if permission granted
        if (getEffectiveNotificationPermission() === 'granted') {
          void dispatchClientNotification({
            title,
            body,
            url,
            channel: 'reminders',
          });
        }

        // 2. Trigger immediate real-time revalidation across panel components and tabs
        notifyNotificationsChanged();
      });
    });
  }).catch(console.error);
}
