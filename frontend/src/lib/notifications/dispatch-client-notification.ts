export type EffectiveNotificationPermission =
  | "granted"
  | "denied"
  | "default"
  | "unsupported";

export type ClientNotificationChannel = "messages" | "calls" | "reminders";

export interface ClientNotificationPayload {
  title: string;
  body?: string;
  url?: string;
  tag?: string;
  conversationId?: string;
  channel?: ClientNotificationChannel;
  requireInteraction?: boolean;
  renotify?: boolean;
  silent?: boolean;
}

export interface NativeBubbleStatus {
  sdkInt: number;
  androidVersion: string;
  manufacturer: string;
  supported: boolean;
  notificationsEnabled: boolean;
  systemBubblesEnabled: boolean;
  appBubblePreference: "all" | "selected" | "none" | string;
  channelCanBubble: boolean;
  ready: boolean;
}

declare global {
  interface Window {
    __MANAGEO_NATIVE_APP__?: boolean;
    __MANAGEO_NATIVE_NOTIF_PERM__?: string;
    __MANAGEO_NATIVE_BUBBLES_ALLOWED__?: boolean;
    __MANAGEO_NATIVE_BUBBLE_STATUS__?: NativeBubbleStatus;
    __MANAGEO_NATIVE_FCM_TOKEN__?: string;
    __MANAGEO_NATIVE_FCM_SYNCED__?: boolean;
    ReactNativeWebView?: {
      postMessage: (data: string) => void;
    };
  }
}

export function isNativeManageoApp(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.__MANAGEO_NATIVE_APP__ || window.ReactNativeWebView);
}

export function getEffectiveNotificationPermission(): EffectiveNotificationPermission {
  if (typeof window === "undefined") return "unsupported";
  if (isNativeManageoApp()) {
    const raw = String(window.__MANAGEO_NATIVE_NOTIF_PERM__ || "default").toLowerCase();
    if (raw === "granted") return "granted";
    if (raw === "denied") return "denied";
    return "default";
  }
  const NotificationCtor = (window as { Notification?: typeof Notification }).Notification;
  if (!NotificationCtor) return "unsupported";
  const perm = NotificationCtor.permission;
  if (perm === "granted" || perm === "denied" || perm === "default") {
    return perm;
  }
  return "default";
}

export async function requestEffectiveNotificationPermission(): Promise<EffectiveNotificationPermission> {
  if (typeof window === "undefined") return "unsupported";
  if (isNativeManageoApp() && window.ReactNativeWebView) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (perm: EffectiveNotificationPermission) => {
        if (settled) return;
        settled = true;
        window.removeEventListener("manageo-native-perm-change", onPermChange);
        window.clearTimeout(timer);
        resolve(perm);
      };
      const onPermChange = () => {
        finish(getEffectiveNotificationPermission());
      };
      const timer = window.setTimeout(() => {
        finish(getEffectiveNotificationPermission());
      }, 4000);

      window.addEventListener("manageo-native-perm-change", onPermChange);
      try {
        window.ReactNativeWebView?.postMessage(
          JSON.stringify({ type: "manageo_request_notif_perm" })
        );
      } catch {
        finish(getEffectiveNotificationPermission());
      }
    });
  }

  const NotificationCtor = (window as { Notification?: typeof Notification }).Notification;
  if (!NotificationCtor) return "unsupported";
  try {
    const perm = await NotificationCtor.requestPermission();
    return perm === "granted" || perm === "denied" ? perm : "default";
  } catch {
    return getEffectiveNotificationPermission();
  }
}

export function openNativePhoneSettings(): boolean {
  if (typeof window === "undefined" || !window.ReactNativeWebView) return false;
  try {
    window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: "manageo_open_settings" })
    );
    return true;
  } catch {
    return false;
  }
}

export function isNativeBubblesAllowed(): boolean {
  if (typeof window === "undefined" || !isNativeManageoApp()) return false;
  if (window.__MANAGEO_NATIVE_BUBBLE_STATUS__) {
    return Boolean(window.__MANAGEO_NATIVE_BUBBLE_STATUS__.ready);
  }
  return Boolean(window.__MANAGEO_NATIVE_BUBBLES_ALLOWED__);
}

export function getNativeBubbleStatus(): NativeBubbleStatus | null {
  if (typeof window === "undefined" || !isNativeManageoApp()) return null;
  return window.__MANAGEO_NATIVE_BUBBLE_STATUS__ ?? null;
}

export function getNativeFcmToken(): string | null {
  if (typeof window === "undefined" || !isNativeManageoApp()) return null;
  const raw = window.__MANAGEO_NATIVE_FCM_TOKEN__;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export function isNativeFcmSynced(): boolean {
  if (typeof window === "undefined" || !isNativeManageoApp()) return false;
  return Boolean(window.__MANAGEO_NATIVE_FCM_SYNCED__);
}

export function refreshNativeBubbleStatus(): boolean {
  if (typeof window === "undefined" || !window.ReactNativeWebView) return false;
  try {
    window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: "manageo_refresh_bubble_status" })
    );
    return true;
  } catch {
    return false;
  }
}

export function openNativeBubbleSettings(): boolean {
  if (typeof window === "undefined" || !window.ReactNativeWebView) return false;
  try {
    window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: "manageo_open_bubble_settings" })
    );
    return true;
  } catch {
    return false;
  }
}

export function openNativeSystemBubbleSettings(): boolean {
  if (typeof window === "undefined" || !window.ReactNativeWebView) return false;
  try {
    window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: "manageo_open_system_bubble_settings" })
    );
    return true;
  } catch {
    return false;
  }
}

export function triggerNativeTestBubble(): boolean {
  if (typeof window === "undefined" || !window.ReactNativeWebView) return false;
  try {
    window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: "manageo_test_bubble" })
    );
    return true;
  } catch {
    return false;
  }
}

async function resolveServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) return existing;
    const ready = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
    ]);
    return ready ?? null;
  } catch {
    return null;
  }
}

export async function dispatchClientNotification(
  payload: ClientNotificationPayload
): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const title = payload.title?.trim() || "Manageo";
  const body = payload.body || "";
  const url = payload.url || "/dashboard";
  const channel: ClientNotificationChannel = payload.channel || "reminders";

  if (isNativeManageoApp() && window.ReactNativeWebView) {
    try {
      window.ReactNativeWebView.postMessage(
        JSON.stringify({
          type: "manageo_notify",
          title,
          body,
          url,
          tag: payload.tag,
          conversationId: payload.conversationId,
          channel,
          silent: Boolean(payload.silent),
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  const NotificationCtor = (window as { Notification?: typeof Notification }).Notification;
  if (!NotificationCtor || NotificationCtor.permission !== "granted") {
    return false;
  }

  const swOptions: NotificationOptions & { renotify?: boolean } = {
    body,
    icon: "/icon-192x192.png",
    badge: "/monochrome-icon.png",
    tag: payload.tag,
    data: { url },
    requireInteraction: payload.requireInteraction,
    renotify: payload.renotify,
    silent: payload.silent,
  };

  // Prefer ServiceWorkerRegistration.showNotification so Android Chrome PWA never throws Illegal constructor
  const reg = await resolveServiceWorkerRegistration();
  if (reg && typeof reg.showNotification === "function") {
    try {
      await reg.showNotification(title, swOptions);
      return true;
    } catch {
      // Fallback to window Notification below
    }
  }

  try {
    const notif = new NotificationCtor(title, swOptions);
    notif.onclick = () => {
      try {
        window.focus();
        notif.close();
        if (url) {
          window.location.assign(url);
        }
      } catch {
        // Ignore window focus errors
      }
    };
    return true;
  } catch {
    return false;
  }
}
