"use client";

import React from "react";
import { usePathname } from "next/navigation";
import { SectionSecurityGuard } from "@/components/security/SectionSecurityGuard";

export function DashboardMainContent({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const isMessagesRoute = Boolean(pathname?.startsWith("/dashboard/messages"));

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
          className="md:hidden shrink-0"
          style={{
            height: "calc(3.5rem + var(--safe-area-top, env(safe-area-inset-top, 0px)))",
          }}
          aria-hidden="true"
        />
        <div
          key={pathname}
          className="flex-1 min-h-0 w-full overflow-hidden animate-manageo-page-enter"
        >
          <SectionSecurityGuard>{children}</SectionSecurityGuard>
        </div>
        <div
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
        className="md:hidden shrink-0"
        style={{
          height: "calc(8.25rem + var(--safe-area-bottom, env(safe-area-inset-bottom, 0px)))",
        }}
        aria-hidden="true"
      />
    </main>
  );
}
