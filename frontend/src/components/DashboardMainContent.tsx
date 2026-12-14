"use client";

import React, { useEffect } from "react";
import { usePathname } from "next/navigation";
import { SectionSecurityGuard } from "@/components/security/SectionSecurityGuard";

export function DashboardMainContent({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const isMessagesRoute = pathname === "/dashboard/messages";

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.manageoRoute = isMessagesRoute ? "messages" : "other";
  }, [isMessagesRoute]);

  useEffect(() => {
    return () => {
      delete document.documentElement.dataset.manageoRoute;
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (new URLSearchParams(window.location.search).get("bubble") === "1") {
      root.classList.add("manageo-bubble-view");
    }

    const vv = window.visualViewport;
    let baselineHeight = Math.max(window.innerHeight, vv?.height ?? 0);

    const isEditableFocused = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        el.isContentEditable
      );
    };

    const syncViewport = () => {
      if (window.innerWidth >= 768) {
        root.classList.remove("manageo-keyboard-open");
        root.style.removeProperty("--manageo-vvh");
        return;
      }

      const currentVvHeight = vv?.height ?? window.innerHeight;
      if (!isEditableFocused() && currentVvHeight >= baselineHeight - 40) {
        baselineHeight = Math.max(baselineHeight, window.innerHeight, currentVvHeight);
      }

      const heightDiff = baselineHeight - currentVvHeight;
      if (heightDiff > 120) {
        root.classList.add("manageo-keyboard-open");
        root.style.setProperty("--manageo-vvh", `${Math.round(currentVvHeight)}px`);
      } else if (!(window as { __MANAGEO_NATIVE_KEYBOARD_OPEN__?: boolean }).__MANAGEO_NATIVE_KEYBOARD_OPEN__) {
        root.classList.remove("manageo-keyboard-open");
        root.style.removeProperty("--manageo-vvh");
        baselineHeight = Math.max(window.innerHeight, currentVvHeight);
      }
    };

    const onOrientationChange = () => {
      baselineHeight = Math.max(window.innerHeight, vv?.height ?? 0);
      syncViewport();
    };

    const onFocusOut = () => {
      window.setTimeout(syncViewport, 80);
    };

    syncViewport();
    vv?.addEventListener("resize", syncViewport);
    vv?.addEventListener("scroll", syncViewport);
    window.addEventListener("focusin", syncViewport);
    window.addEventListener("focusout", onFocusOut);
    window.addEventListener("orientationchange", onOrientationChange);

    return () => {
      vv?.removeEventListener("resize", syncViewport);
      vv?.removeEventListener("scroll", syncViewport);
      window.removeEventListener("focusin", syncViewport);
      window.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("orientationchange", onOrientationChange);
      root.classList.remove("manageo-keyboard-open");
      root.style.removeProperty("--manageo-vvh");
    };
  }, []);

  const safeSidePadding = {
    paddingLeft: "var(--safe-area-left, env(safe-area-inset-left, 0px))",
    paddingRight: "var(--safe-area-right, env(safe-area-inset-right, 0px))",
  };

  if (isMessagesRoute) {
    return (
      <main
        id="dashboard-main-scroll"
        className="flex-1 min-w-0 flex flex-col overflow-hidden"
        style={safeSidePadding}
      >
        <div
          data-manageo-mobile-top-spacer="true"
          className="md:hidden shrink-0"
          style={{
            height: "calc(3.5rem + var(--safe-area-top, env(safe-area-inset-top, 0px)))",
          }}
          aria-hidden="true"
        />
        <div
          key={pathname}
          className="flex flex-1 min-h-0 flex-col w-full overflow-hidden animate-manageo-page-enter"
        >
          <SectionSecurityGuard>{children}</SectionSecurityGuard>
        </div>
        <div
          data-manageo-mobile-bottom-spacer="true"
          className="md:hidden shrink-0"
          style={{
            height: "calc(4rem + var(--safe-area-bottom, env(safe-area-inset-bottom, 0px)))",
          }}
          aria-hidden="true"
        />
      </main>
    );
  }

  return (
    <main
      id="dashboard-main-scroll"
      className="flex-1 min-w-0 overflow-y-auto overscroll-contain overflow-x-hidden"
      style={safeSidePadding}
    >
      {/* Top safe-area spacer (mobile only) — pushes content below fixed header + notch */}
      <div
        data-manageo-mobile-top-spacer="true"
        className="md:hidden shrink-0"
        style={{
          height: "calc(3.5rem + var(--safe-area-top, env(safe-area-inset-top, 0px)))",
        }}
        aria-hidden="true"
      />
      <div
        key={pathname}
        className="mx-auto max-w-7xl pt-3 pb-6 px-3.5 sm:px-6 md:px-8 md:pt-8 md:pb-8 animate-manageo-page-enter"
      >
        <SectionSecurityGuard>{children}</SectionSecurityGuard>
      </div>
      {/* Bottom safe-area spacer (mobile only) — pushes content above fixed bottom bar + floating Chat/AI pills */}
      <div
        data-manageo-mobile-bottom-spacer="true"
        className="md:hidden shrink-0"
        style={{
          height: "calc(8.25rem + var(--safe-area-bottom, env(safe-area-inset-bottom, 0px)))",
        }}
        aria-hidden="true"
      />
    </main>
  );
}
