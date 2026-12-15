"use client";

import { useEffect, useRef } from "react";
import {
  clearStoredWebFcmToken,
  getStoredWebFcmSyncedAt,
  getStoredWebFcmToken,
  getStoredWebFcmUid,
  initFirebasePush,
} from "@/lib/notifications/firebase-client";
import { isNativeManageoApp } from "@/lib/notifications/dispatch-client-notification";
import { initNotificationSSE, closeNotificationSSE } from "@/lib/notifications/notification-events";
import { useSession } from "next-auth/react";

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const initAttempted = useRef(false);

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      !isNativeManageoApp() &&
      "serviceWorker" in navigator
    ) {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (status === "loading") return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userId = (session?.user as any)?.id as string | undefined;

    if (userId) {
      initNotificationSSE();
      const storedUid = getStoredWebFcmUid();
      if (storedUid && storedUid !== userId) {
        clearStoredWebFcmToken();
      }
      initAttempted.current = true;
      initFirebasePush(userId).catch(console.warn);

      const maybeResync = () => {
        if (isNativeManageoApp()) {
          initFirebasePush(userId).catch(console.warn);
          return;
        }
        const NotificationCtor = (window as { Notification?: typeof Notification }).Notification;
        if (!NotificationCtor || NotificationCtor.permission !== "granted") return;
        const tok = getStoredWebFcmToken();
        const syncedAt = getStoredWebFcmSyncedAt();
        const stale = !syncedAt || Date.now() - syncedAt > 12 * 60 * 60 * 1000;
        if (!tok || stale) {
          initFirebasePush(userId).catch(console.warn);
        }
      };

      const onVisibility = () => {
        if (document.visibilityState === "visible") {
          maybeResync();
        }
      };
      const onNativeSync = () => {
        initFirebasePush(userId).catch(console.warn);
      };

      window.addEventListener("manageo-native-perm-change", onNativeSync);
      window.addEventListener("online", maybeResync);
      document.addEventListener("visibilitychange", onVisibility);
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.addEventListener("controllerchange", maybeResync);
      }

      return () => {
        window.removeEventListener("manageo-native-perm-change", onNativeSync);
        window.removeEventListener("online", maybeResync);
        document.removeEventListener("visibilitychange", onVisibility);
        if ("serviceWorker" in navigator) {
          navigator.serviceWorker.removeEventListener("controllerchange", maybeResync);
        }
      };
    } else {
      closeNotificationSSE();
    }
  }, [session, status]);

  return <>{children}</>;
}
