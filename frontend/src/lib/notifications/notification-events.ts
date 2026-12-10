/**
 * Manageo Client Notification, Messaging & Call Events Hub
 *
 * Unifies notifications AND real-time messaging/WebRTC call events over ONE
 * singleton SSE EventSource per browser tab (zero duplicate connections).
 */

import type { CommRealtimeEvent } from "@/lib/comm/types";

export const NOTIFICATION_EVENT_NAME = "manageo:notification-update";
export const COMM_EVENT_NAME = "manageo:comm-event";
export const BROADCAST_CHANNEL_NAME = "manageo-notifications";

let broadcastChannelInstance: BroadcastChannel | null = null;
let eventSourceInstance: EventSource | null = null;
let sseReconnectTimer: NodeJS.Timeout | null = null;
let sseReconnectAttempts = 0;

/**
 * Initialize or reuse the singleton SSE connection for real-time notifications, chat, and calls.
 * Guarantees exactly ONE SSE connection per browser tab.
 */
export function initNotificationSSE() {
  if (typeof window === "undefined" || !("EventSource" in window)) return;

  if (
    eventSourceInstance &&
    (eventSourceInstance.readyState === EventSource.OPEN ||
      eventSourceInstance.readyState === EventSource.CONNECTING)
  ) {
    return;
  }

  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }

  try {
    const es = new EventSource("/api/notifications/sse");
    eventSourceInstance = es;

    es.onopen = () => {
      const wasReconnect = sseReconnectAttempts > 0;
      sseReconnectAttempts = 0;
      if (wasReconnect) {
        dispatchCommEventLocally({
          type: "presence:update",
          userId: "__self_reconnected__",
          online: true,
        });
      }
    };

    es.addEventListener("notification", () => {
      notifyNotificationsChanged();
    });

    es.addEventListener("comm", (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as CommRealtimeEvent;
        dispatchCommEventLocally(parsed);
      } catch (err) {
        console.warn("[SSE Client] Failed to parse comm event:", err);
      }
    });

    es.addEventListener("message", () => {
      notifyNotificationsChanged();
    });

    es.onerror = () => {
      es.close();
      eventSourceInstance = null;

      // Reconnect with exponential backoff (2s up to 30s)
      const delay = Math.min(2000 * Math.pow(1.5, sseReconnectAttempts), 30000);
      sseReconnectAttempts++;
      sseReconnectTimer = setTimeout(() => {
        initNotificationSSE();
      }, delay);
    };
  } catch (e) {
    console.error("[SSE Client] Failed to initialize EventSource:", e);
  }
}

export function closeNotificationSSE() {
  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  if (eventSourceInstance) {
    eventSourceInstance.close();
    eventSourceInstance = null;
  }
}

function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === "undefined") return null;
  if (!("BroadcastChannel" in window)) return null;

  if (!broadcastChannelInstance) {
    try {
      broadcastChannelInstance = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    } catch {
      // ignore
    }
  }
  return broadcastChannelInstance;
}

export function dispatchCommEventLocally(detail: CommRealtimeEvent) {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(COMM_EVENT_NAME, { detail }));
  } catch (err) {
    console.warn("[CommEvents] Failed to dispatch local comm event:", err);
  }
}

/**
 * Sync non-SDP call resolution across other open tabs of the same user
 * (e.g., answering/declining an incoming call in Tab 1 stops ringing in Tab 2 immediately).
 */
export function broadcastCrossTabCallControl(
  payload: { type: "call:accepted" | "call:declined" | "call:ended"; callId: string }
) {
  const channel = getBroadcastChannel();
  if (!channel) return;
  try {
    channel.postMessage({ ...payload, timestamp: Date.now() });
  } catch {
    // ignore
  }
}

/**
 * Subscribe immediately (zero debounce) to real-time messaging, presence, and WebRTC events.
 */
export function subscribeToCommEvents(
  listener: (event: CommRealtimeEvent) => void
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  initNotificationSSE();

  const handleLocal = (ev: Event) => {
    const custom = ev as CustomEvent<CommRealtimeEvent>;
    if (custom.detail) listener(custom.detail);
  };
  window.addEventListener(COMM_EVENT_NAME, handleLocal);

  const channel = getBroadcastChannel();
  const handleChannel = (ev: MessageEvent) => {
    const d = ev.data;
    if (
      d &&
      (d.type === "call:declined" || d.type === "call:ended" || d.type === "call:accepted")
    ) {
      listener(d as CommRealtimeEvent);
    }
  };
  if (channel) {
    channel.addEventListener("message", handleChannel);
  }

  return () => {
    window.removeEventListener(COMM_EVENT_NAME, handleLocal);
    if (channel) {
      channel.removeEventListener("message", handleChannel);
    }
  };
}

export function notifyNotificationsChanged() {
  if (typeof window === "undefined") return;

  try {
    window.dispatchEvent(
      new CustomEvent(NOTIFICATION_EVENT_NAME, { detail: { timestamp: Date.now() } })
    );
  } catch {
    // ignore
  }

  const channel = getBroadcastChannel();
  if (channel) {
    try {
      channel.postMessage({ type: "notification-refresh", timestamp: Date.now() });
    } catch {
      // ignore
    }
  }
}

export function subscribeToNotificationUpdates(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  let timeoutId: NodeJS.Timeout | null = null;
  const debouncedCallback = () => {
    if (timeoutId) clearTimeout(timeoutId);
    timeoutId = setTimeout(() => {
      callback();
      timeoutId = null;
    }, 1000);
  };

  initNotificationSSE();

  const handleLocalEvent = () => debouncedCallback();
  window.addEventListener(NOTIFICATION_EVENT_NAME, handleLocalEvent);

  const channel = getBroadcastChannel();
  const handleBroadcastMessage = (event: MessageEvent) => {
    if (
      event.data?.type === "notification-refresh" ||
      event.data?.type === "notification-changed"
    ) {
      debouncedCallback();
    }
  };
  if (channel) {
    channel.addEventListener("message", handleBroadcastMessage);
  }

  const handleServiceWorkerMessage = (event: MessageEvent) => {
    if (
      event.data?.type === "notification-refresh" ||
      event.data?.type === "notification-changed"
    ) {
      debouncedCallback();
    }
  };
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", handleServiceWorkerMessage);
  }

  const handleVisibilityChange = () => {
    if (document.visibilityState === "visible") {
      debouncedCallback();
    }
  };
  document.addEventListener("visibilitychange", handleVisibilityChange);

  return () => {
    if (timeoutId) clearTimeout(timeoutId);
    window.removeEventListener(NOTIFICATION_EVENT_NAME, handleLocalEvent);
    if (channel) {
      channel.removeEventListener("message", handleBroadcastMessage);
    }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.removeEventListener("message", handleServiceWorkerMessage);
    }
    document.removeEventListener("visibilitychange", handleVisibilityChange);
  };
}

if (typeof window !== "undefined") {
  (window as unknown as Window & { refreshNotifications?: typeof notifyNotificationsChanged }).refreshNotifications =
    notifyNotificationsChanged;
}
