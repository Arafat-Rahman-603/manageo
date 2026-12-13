"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Phone,
  PhoneOff,
  Radio,
  RotateCcw,
  ShieldAlert,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useComm } from "@/context/CommContext";
import { commRingtone } from "@/lib/comm/ringtone";

export function AiIncidentCallModal() {
  const {
    activeIncidentCall,
    acknowledgeIncident,
    resolveIncident,
    dismissIncidentCall,
  } = useComm();

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  const [answered, setAnswered] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [mutedVoice, setMutedVoice] = useState(false);
  const [copiedReport, setCopiedReport] = useState(false);

  const stopAudioElementsOnly = useCallback(() => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.src = "";
      audioElRef.current = null;
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }, []);

  const stopVoicePlayback = useCallback(() => {
    stopAudioElementsOnly();
    setSpeaking(false);
  }, [stopAudioElementsOnly]);

  const speakIncidentBriefing = useCallback(
    async (text: string, lang: "en-US" | "bn-BD") => {
      stopVoicePlayback();
      if (mutedVoice) return;
      setSpeaking(true);

      // Try free neural Edge-TTS / API TTS first, with immediate browser SpeechSynthesis fallback
      try {
        const res = await fetch("/api/ai/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            lang,
            tone: "professional",
            speed: "normal",
          }),
        });
        if (res.ok && res.headers.get("content-type")?.includes("audio")) {
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          objectUrlRef.current = url;
          const audio = new Audio(url);
          audioElRef.current = audio;
          audio.onended = () => stopVoicePlayback();
          audio.onerror = () => stopVoicePlayback();
          await audio.play();
          return;
        }
      } catch {
        // Fallback to native browser SpeechSynthesis
      }

      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        try {
          const utter = new SpeechSynthesisUtterance(text);
          utter.lang = lang;
          utter.onend = () => setSpeaking(false);
          utter.onerror = () => setSpeaking(false);
          window.speechSynthesis.speak(utter);
          return;
        } catch {
          // Ignore
        }
      }
      setSpeaking(false);
    },
    [mutedVoice, stopVoicePlayback]
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (activeIncidentCall) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          // Ignore
        }
      }
    } else {
      stopAudioElementsOnly();
      if (dialog.open) dialog.close();
    }
  }, [activeIncidentCall, stopAudioElementsOnly]);

  // Reset per-incident local answered state cleanly when dismissed/changed
  const currentIncidentId = activeIncidentCall?.incidentId || null;
  useEffect(() => {
    return () => {
      stopAudioElementsOnly();
      setSpeaking(false);
      setAnswered(false);
    };
  }, [currentIncidentId, stopAudioElementsOnly]);

  if (!activeIncidentCall) {
    return <dialog ref={dialogRef} aria-label="Manageo AI Incident Call" className="hidden" />;
  }

  const handleAnswer = () => {
    commRingtone.stopAllTones();
    setAnswered(true);
    void speakIncidentBriefing(
      activeIncidentCall.spokenBriefing,
      activeIncidentCall.voiceLang
    );
  };

  const handleDismiss = () => {
    stopVoicePlayback();
    dismissIncidentCall();
  };

  const handleCopyReport = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    const report = [
      `[${activeIncidentCall.severity.toUpperCase()}] ${activeIncidentCall.title}`,
      `Source: ${activeIncidentCall.source}${activeIncidentCall.route ? ` | Route: ${activeIncidentCall.route}` : ""}`,
      `Summary: ${activeIncidentCall.summary}`,
      `Diagnosis: ${activeIncidentCall.diagnosis}`,
      `Suggested Fix: ${activeIncidentCall.suggestedFix}`,
    ].join("\n");
    void navigator.clipboard.writeText(report).then(() => {
      setCopiedReport(true);
      window.setTimeout(() => setCopiedReport(false), 1800);
    });
  };

  const severityBadgeClass =
    activeIncidentCall.severity === "critical"
      ? "bg-error text-on-error"
      : activeIncidentCall.severity === "high"
        ? "bg-amber-500 text-white"
        : "bg-primary-container text-on-primary-container";

  return (
    <dialog
      ref={dialogRef}
      aria-label={`Manageo AI Incident Alert: ${activeIncidentCall.title}`}
      onCancel={(e) => {
        e.preventDefault();
        handleDismiss();
      }}
      className="m-auto max-h-[90dvh] w-[min(94vw,480px)] overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-0 text-on-surface shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-md overscroll-contain"
    >
      <div className="relative p-6">
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Close AI alert call"
          className="absolute right-4 top-4 rounded-full p-2 text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Squircle AI Orb */}
        <div className="flex flex-col items-center text-center">
          <div className="relative mb-3 flex h-20 w-20 items-center justify-center">
            {!answered && (
              <span className="absolute inset-0 animate-ping rounded-3xl bg-stitch-primary/30" />
            )}
            <div className="relative flex h-20 w-20 items-center justify-center rounded-3xl border border-stitch-primary/30 bg-primary-container/60 text-on-primary-container shadow-xl">
              <Radio className={`h-9 w-9 ${speaking ? "animate-pulse" : ""}`} />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${severityBadgeClass}`}>
              {activeIncidentCall.severity}
            </span>
            <span className="text-xs font-semibold text-stitch-primary">
              Manageo AI Watchdog Call
            </span>
          </div>

          <h2 className="mt-2 text-lg font-bold text-on-surface">
            {activeIncidentCall.title}
          </h2>
          {activeIncidentCall.route && (
            <p className="mt-0.5 font-mono text-[11px] text-on-surface-variant">
              {activeIncidentCall.route}
            </p>
          )}
        </div>

        {/* Diagnostic Card */}
        <div className="mt-4 space-y-2 rounded-2xl border border-outline-variant/50 bg-surface-container p-4 text-left text-xs">
          <div>
            <p className="font-semibold text-on-surface">Issue Summary</p>
            <p className="mt-0.5 text-on-surface-variant">{activeIncidentCall.summary}</p>
          </div>
          {answered && (
            <>
              <div className="border-t border-outline-variant/40 pt-2">
                <p className="font-semibold text-on-surface">AI Diagnosis</p>
                <p className="mt-0.5 text-on-surface-variant">
                  {activeIncidentCall.diagnosis}
                </p>
              </div>
              <div className="border-t border-outline-variant/40 pt-2">
                <p className="font-semibold text-emerald-500">Recommended Fix</p>
                <p className="mt-0.5 text-on-surface-variant">
                  {activeIncidentCall.suggestedFix}
                </p>
              </div>
            </>
          )}
        </div>

        {/* Action Controls */}
        {!answered ? (
          <div className="mt-5 flex gap-3">
            <button
              type="button"
              onClick={handleDismiss}
              className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-error px-4 py-3 text-xs font-semibold text-on-error transition hover:opacity-90"
            >
              <PhoneOff className="h-4 w-4" />
              <span>Dismiss</span>
            </button>

            <button
              type="button"
              onClick={handleAnswer}
              className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-xs font-semibold text-white transition hover:bg-emerald-500"
            >
              <Phone className="h-4 w-4" />
              <span>Answer AI Briefing</span>
            </button>
          </div>
        ) : (
          <div className="mt-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void speakIncidentBriefing(
                      activeIncidentCall.spokenBriefing,
                      activeIncidentCall.voiceLang
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Replay Voice</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (!mutedVoice) stopVoicePlayback();
                    setMutedVoice((m) => !m);
                  }}
                  className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
                >
                  {mutedVoice ? (
                    <VolumeX className="h-3.5 w-3.5 text-error" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5 text-emerald-500" />
                  )}
                  <span>{mutedVoice ? "Muted" : "Voice On"}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleCopyReport}
                className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
              >
                {copiedReport ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedReport ? "Copied" : "Copy Report"}</span>
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  stopVoicePlayback();
                  void acknowledgeIncident(activeIncidentCall.incidentId);
                }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl border border-outline-variant/60 bg-surface-container px-3 py-2.5 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
              >
                <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
                <span>Acknowledge</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  stopVoicePlayback();
                  void resolveIncident(activeIncidentCall.incidentId);
                }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-3 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Mark Resolved</span>
              </button>

              <Link
                href="/admin"
                onClick={handleDismiss}
                className="inline-flex items-center justify-center gap-1 rounded-2xl bg-stitch-primary px-3.5 py-2.5 text-xs font-semibold text-on-primary hover:opacity-90"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>Admin</span>
              </Link>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
