"use client";

import React from "react";
import { CommErrorBoundary } from "./CommErrorBoundary";
import { IncomingCallModal } from "./IncomingCallModal";
import { IncomingMessageToast } from "./IncomingMessageToast";
import { ReminderToastLayer } from "./ReminderToastLayer";
import { CallStageModal } from "./CallStageModal";
import { AiIncidentCallModal } from "./AiIncidentCallModal";
import { MiniMessengerWidget } from "./MiniMessengerWidget";

export function GlobalCallLayer() {
  return (
    <CommErrorBoundary contextLabel="Call & AI Alert Overlay">
      <IncomingCallModal />
      <IncomingMessageToast />
      <ReminderToastLayer />
      <MiniMessengerWidget />
      <CallStageModal />
      <AiIncidentCallModal />
    </CommErrorBoundary>
  );
}
