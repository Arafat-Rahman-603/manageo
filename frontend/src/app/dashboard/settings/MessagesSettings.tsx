"use client";

import React from "react";
import Link from "next/link";
import {
  Bell,
  CornerDownRight,
  MessageCircle,
  Smartphone,
  WifiOff,
} from "lucide-react";
import { useComm } from "@/context/CommContext";

export default function MessagesSettings() {
  const {
    floatingChatEnabled,
    setFloatingChatEnabled,
    autoPopChatHeadEnabled,
    setAutoPopChatHeadEnabled,
    floatingChatPosition,
    setFloatingChatPosition,
    floatingChatHideOnMobile,
    setFloatingChatHideOnMobile,
  } = useComm();

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-bold text-on-surface">
          Messages &amp; Floating Chat Window
        </h3>
        <p className="mt-1 text-xs text-on-surface-variant">
          Control the floating Messenger chat bubble, incoming message chat-heads, screen placement, and quick access to offline encrypted chat.
        </p>
      </div>

      <div className="space-y-3 rounded-2xl border border-outline-variant/50 bg-surface-container p-4">
        {/* Enable / Disable Floating Chat */}
        <div className="flex items-center justify-between gap-4 border-b border-outline-variant/30 pb-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-container text-on-primary-container">
              <MessageCircle className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-on-surface">
                Floating Quick Chat Bubble
              </p>
              <p className="text-xs text-on-surface-variant">
                Show the floating Messenger button across dashboard pages outside Messages.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={floatingChatEnabled}
            onClick={() => setFloatingChatEnabled(!floatingChatEnabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
              floatingChatEnabled ? "bg-stitch-primary" : "bg-surface-container-highest"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-on-primary shadow-sm transition ${
                floatingChatEnabled ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Auto-pop Chat Head */}
        <div className="flex items-center justify-between gap-4 border-b border-outline-variant/30 pb-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-container-high text-on-surface">
              <Bell className="h-4 w-4 text-stitch-primary" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-on-surface">
                Auto-Pop Chat Head on New Message
              </p>
              <p className="text-xs text-on-surface-variant">
                Automatically pop a floating avatar preview when a new message arrives.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoPopChatHeadEnabled}
            disabled={!floatingChatEnabled}
            onClick={() => setAutoPopChatHeadEnabled(!autoPopChatHeadEnabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:opacity-40 ${
              autoPopChatHeadEnabled && floatingChatEnabled
                ? "bg-stitch-primary"
                : "bg-surface-container-highest"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-on-primary shadow-sm transition ${
                autoPopChatHeadEnabled ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Hide on Mobile */}
        <div className="flex items-center justify-between gap-4 border-b border-outline-variant/30 pb-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-container-high text-on-surface">
              <Smartphone className="h-4 w-4 text-stitch-primary" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-on-surface">
                Hide Floating Chat on Mobile Screens
              </p>
              <p className="text-xs text-on-surface-variant">
                Keep mobile viewports clean while retaining the floating chat widget on desktop/tablet.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={floatingChatHideOnMobile}
            disabled={!floatingChatEnabled}
            onClick={() => setFloatingChatHideOnMobile(!floatingChatHideOnMobile)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:opacity-40 ${
              floatingChatHideOnMobile && floatingChatEnabled
                ? "bg-stitch-primary"
                : "bg-surface-container-highest"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-on-primary shadow-sm transition ${
                floatingChatHideOnMobile ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Corner Position */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-container-high text-on-surface">
              <CornerDownRight className="h-4 w-4 text-stitch-primary" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-on-surface">
                Floating Window Position
              </p>
              <p className="text-xs text-on-surface-variant">
                Choose which bottom corner holds the floating quick chat bubble and window.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1 rounded-xl border border-outline-variant/60 bg-surface-container-high p-1 text-xs font-semibold">
            <button
              type="button"
              disabled={!floatingChatEnabled}
              onClick={() => setFloatingChatPosition("left")}
              className={`rounded-lg px-3 py-1.5 transition disabled:opacity-40 ${
                floatingChatPosition === "left"
                  ? "bg-stitch-primary text-on-primary"
                  : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              Bottom-Left
            </button>
            <button
              type="button"
              disabled={!floatingChatEnabled}
              onClick={() => setFloatingChatPosition("right")}
              className={`rounded-lg px-3 py-1.5 transition disabled:opacity-40 ${
                floatingChatPosition === "right"
                  ? "bg-stitch-primary text-on-primary"
                  : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              Bottom-Right
            </button>
          </div>
        </div>
      </div>

      {/* Quick Actions to Messages & Offline Chat */}
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href="/dashboard/messages"
          className="inline-flex items-center gap-2 rounded-xl bg-stitch-primary px-4 py-2 text-xs font-semibold text-on-primary hover:opacity-90"
        >
          <MessageCircle className="h-4 w-4" />
          <span>Open Full Messenger</span>
        </Link>
        <Link
          href="/offline-chat"
          className="inline-flex items-center gap-2 rounded-xl border border-outline-variant/60 bg-surface-container px-4 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container-high"
        >
          <WifiOff className="h-4 w-4 text-stitch-primary" />
          <span>Open Separate Offline E2EE Chat</span>
        </Link>
      </div>
    </div>
  );
}
