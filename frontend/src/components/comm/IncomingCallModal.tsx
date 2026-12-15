"use client";

import React from "react";
import { createPortal } from "react-dom";
import { Briefcase, Loader2, Phone, PhoneOff, Users, Video, X } from "lucide-react";
import { useComm } from "@/context/CommContext";
import { CommAvatar } from "@/components/comm/CommAvatar";

export function IncomingCallModal() {
  const { incomingCall, isJoiningCall, acceptIncomingCall, declineIncomingCall } = useComm();

  if (!incomingCall) {
    return null;
  }

  const hostParticipant = incomingCall.participants.find(
    (p) => p.userId === incomingCall.hostId
  );
  const hostInvitedPeer = incomingCall.invitedPeers?.find(
    (p) => p.userId === incomingCall.hostId
  );
  const resolvedHostAvatar = hostParticipant?.avatarUrl || hostInvitedPeer?.avatarUrl;
  const isProMeeting =
    incomingCall.callCategory === "professional" || incomingCall.isGroup;

  const modalMarkup = (
    <aside
      role="alertdialog"
      aria-label={`Incoming ${isProMeeting ? "meeting" : incomingCall.mode + " call"} from ${incomingCall.hostName}`}
      className="fixed inset-x-3 top-[calc(0.75rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] z-[210] overflow-hidden rounded-3xl border border-outline-variant/60 bg-surface-container-high/95 text-on-surface shadow-2xl backdrop-blur-xl sm:left-auto sm:right-4 sm:top-4 sm:w-[375px]"
    >
      {isProMeeting ? (
        <div className="flex flex-col">
          <div className="flex items-center justify-between border-b border-outline-variant/40 bg-primary-container/75 px-4 py-2 text-on-primary-container">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider">
              <Briefcase className="h-3.5 w-3.5 text-stitch-primary" />
              <span>Pro Meeting Invite</span>
            </div>
            <button
              type="button"
              onClick={() => void declineIncomingCall()}
              aria-label="Dismiss incoming meeting invite"
              className="rounded-full p-1 text-on-primary-container/80 transition hover:bg-surface-container-highest/50 hover:text-on-surface"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="p-4">
            <div className="flex items-center gap-3">
              <div className="relative shrink-0">
                <span className="absolute -inset-1 animate-pulse rounded-2xl bg-stitch-primary/25" />
                <CommAvatar
                  name={incomingCall.hostName}
                  userId={incomingCall.hostId}
                  avatarUrl={resolvedHostAvatar}
                  size="md"
                  shape="squircle"
                  className="relative"
                />
              </div>

              <div className="min-w-0 flex-1">
                <h2
                  translate="no"
                  className="notranslate truncate text-sm font-bold text-on-surface"
                >
                  {incomingCall.title}
                </h2>
                <p className="truncate text-xs text-on-surface-variant">
                  Host:{" "}
                  <span translate="no" className="notranslate font-semibold text-on-surface">
                    {incomingCall.hostName}
                  </span>
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span
                    translate="no"
                    className="notranslate rounded-md border border-outline-variant/60 bg-surface-container px-1.5 py-0.5 font-mono text-[10px] font-medium text-on-surface"
                  >
                    {incomingCall.roomCode}
                  </span>
                  {incomingCall.participants.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-surface-container px-1.5 py-0.5 text-[10px] font-medium text-on-surface-variant">
                      <Users className="h-2.5 w-2.5" />
                      <span>{incomingCall.participants.length} in room</span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            {incomingCall.agenda && (
              <p className="mt-2.5 line-clamp-2 rounded-xl border border-outline-variant/50 bg-surface-container px-2.5 py-1.5 text-[11px] text-on-surface-variant">
                <span className="font-semibold text-stitch-primary">Agenda: </span>
                {incomingCall.agenda}
              </p>
            )}

            <div className="mt-3.5 flex items-center gap-2">
              <button
                type="button"
                disabled={isJoiningCall}
                onClick={() => void declineIncomingCall()}
                className="flex items-center justify-center gap-1.5 rounded-2xl bg-error px-3.5 py-2 text-xs font-semibold text-on-error transition hover:opacity-90 disabled:opacity-50"
              >
                <PhoneOff className="h-3.5 w-3.5" />
                <span>Decline</span>
              </button>

              {incomingCall.mode === "video" && (
                <button
                  type="button"
                  disabled={isJoiningCall}
                  onClick={() => void acceptIncomingCall("audio")}
                  className="flex items-center justify-center gap-1.5 rounded-2xl border border-outline-variant bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface transition hover:bg-surface-container-highest disabled:opacity-50"
                  title="Join with audio only"
                >
                  <Phone className="h-3.5 w-3.5" />
                  <span>Audio</span>
                </button>
              )}

              <button
                type="button"
                disabled={isJoiningCall}
                onClick={() => void acceptIncomingCall(incomingCall.mode)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-stitch-primary px-3.5 py-2 text-xs font-semibold text-on-primary transition hover:opacity-90 disabled:opacity-50"
              >
                {isJoiningCall ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : incomingCall.mode === "video" ? (
                  <Video className="h-3.5 w-3.5" />
                ) : (
                  <Phone className="h-3.5 w-3.5" />
                )}
                <span>{isJoiningCall ? "Joining..." : "Join Meet"}</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="p-4">
          <div className="flex items-center gap-3">
            <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
              <span className="absolute inset-0 animate-ping rounded-full bg-emerald-500/25" />
              <CommAvatar
                name={incomingCall.hostName}
                userId={incomingCall.hostId}
                avatarUrl={resolvedHostAvatar}
                size="md"
                shape="circle"
                className="relative"
              />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-500">
                  {incomingCall.mode === "video" ? (
                    <Video className="h-3 w-3" />
                  ) : (
                    <Phone className="h-3 w-3" />
                  )}
                  <span>
                    {incomingCall.mode === "video"
                      ? "Incoming Video Call"
                      : "Incoming Voice Call"}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void declineIncomingCall()}
                  aria-label="Close incoming call banner"
                  className="rounded-full p-1 text-on-surface-variant transition hover:bg-surface-container-highest hover:text-on-surface"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <h2
                translate="no"
                className="notranslate truncate text-base font-bold text-on-surface"
              >
                {incomingCall.hostName}
              </h2>
            </div>
          </div>

          <div className="mt-3.5 flex items-center gap-2">
            <button
              type="button"
              disabled={isJoiningCall}
              onClick={() => void declineIncomingCall()}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-error px-3 py-2 text-xs font-semibold text-on-error transition hover:opacity-90 disabled:opacity-50"
            >
              <PhoneOff className="h-3.5 w-3.5" />
              <span>Decline</span>
            </button>

            <button
              type="button"
              disabled={isJoiningCall}
              onClick={() => void acceptIncomingCall("audio")}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-2xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                incomingCall.mode === "video"
                  ? "border border-outline-variant bg-surface-container text-on-surface hover:bg-surface-container-highest"
                  : "bg-emerald-600 text-white hover:bg-emerald-500"
              }`}
              title="Answer with audio"
            >
              {isJoiningCall && incomingCall.mode === "audio" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Phone className="h-3.5 w-3.5" />
              )}
              <span>{incomingCall.mode === "video" ? "Audio" : "Answer"}</span>
            </button>

            {incomingCall.mode === "video" && (
              <button
                type="button"
                disabled={isJoiningCall}
                onClick={() => void acceptIncomingCall("video")}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
              >
                {isJoiningCall ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Video className="h-3.5 w-3.5" />
                )}
                <span>Video</span>
              </button>
            )}
          </div>
        </div>
      )}
    </aside>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(modalMarkup, document.body);
  }
  return modalMarkup;
}
