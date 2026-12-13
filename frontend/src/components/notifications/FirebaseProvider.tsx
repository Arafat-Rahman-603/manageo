"use client";

import { useEffect, useRef } from "react";
import { initFirebasePush } from "@/lib/notifications/firebase-client";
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
    const userId = (session?.user as any)?.id;

    if (userId) {
      initNotificationSSE();
      if (!initAttempted.current) {
        initAttempted.current = true;
        initFirebasePush(userId).catch(console.warn);
      } else {
        initFirebasePush(userId).catch(console.warn);
      }

      const onNativeSync = () => {
        initFirebasePush(userId).catch(console.warn);
      };
      window.addEventListener("manageo-native-perm-change", onNativeSync);
      return () => {
        window.removeEventListener("manageo-native-perm-change", onNativeSync);
      };
    } else {
      closeNotificationSSE();
    }
  }, [session, status]);

  return <>{children}</>;
}
