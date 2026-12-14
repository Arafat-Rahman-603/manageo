"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Pause, Play, Volume2 } from "lucide-react";

const PLAY_EVENT_NAME = "manageo:voice-play";
const SPEED_OPTIONS = [1, 1.5, 2] as const;

function formatVoiceTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const rounded = Math.floor(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function buildWaveformBars(seed: string, count = 26): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < count; i++) {
    hash ^= (i + 1) * 374761393;
    hash = Math.imul(hash, 668265263);
    const normalized = ((hash >>> 0) % 100) / 100;
    bars.push(Math.round(28 + normalized * 72));
  }
  return bars;
}

export interface VoiceNotePlayerProps {
  src: string;
  isMine?: boolean;
  filename?: string;
}

export function VoiceNotePlayer({
  src,
  isMine = false,
  filename,
}: VoiceNotePlayerProps) {
  const playerId = useId();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveformRef = useRef<HTMLDivElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [loadError, setLoadError] = useState(false);

  const playbackRate = SPEED_OPTIONS[speedIdx] ?? 1;
  const bars = useMemo(() => buildWaveformBars(src || filename || "voice"), [src, filename]);

  useEffect(() => {
    if (typeof window === "undefined" || !src) return;

    const audio = new Audio();
    audio.preload = "metadata";
    audio.src = src;
    audioRef.current = audio;

    let probedWebm = false;
    const syncDuration = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      } else if (audio.duration === Infinity && !probedWebm) {
        // Chromium/Android MediaRecorder .webm blobs often report Infinity until scrubbed to end
        probedWebm = true;
        try {
          audio.currentTime = 1e101;
          const resetSeek = () => {
            audio.removeEventListener("timeupdate", resetSeek);
            if (Number.isFinite(audio.duration) && audio.duration > 0) {
              setDuration(audio.duration);
            }
            audio.currentTime = 0;
          };
          audio.addEventListener("timeupdate", resetSeek);
        } catch {
          // ignore if browser disallows seek probe
        }
      }
    };
    const handleTimeUpdate = () => {
      setCurrentTime(audio.currentTime || 0);
      syncDuration();
    };
    const handleEnded = () => {
      setIsPlaying(false);
      setCurrentTime(0);
    };
    const handleError = () => {
      setIsPlaying(false);
      setLoadError(true);
    };

    audio.addEventListener("loadedmetadata", syncDuration);
    audio.addEventListener("durationchange", syncDuration);
    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("ended", handleEnded);
    audio.addEventListener("error", handleError);

    const handleGlobalPlay = (ev: Event) => {
      const customEv = ev as CustomEvent<{ id?: string }>;
      if (customEv.detail?.id !== playerId && !audio.paused) {
        audio.pause();
        setIsPlaying(false);
      }
    };
    window.addEventListener(PLAY_EVENT_NAME, handleGlobalPlay);

    return () => {
      window.removeEventListener(PLAY_EVENT_NAME, handleGlobalPlay);
      audio.removeEventListener("loadedmetadata", syncDuration);
      audio.removeEventListener("durationchange", syncDuration);
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("ended", handleEnded);
      audio.removeEventListener("error", handleError);
      try {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      } catch {
        // ignore cleanup error
      }
      if (audioRef.current === audio) {
        audioRef.current = null;
      }
    };
  }, [playerId, src]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  const togglePlayback = useCallback(
    async (ev: React.MouseEvent) => {
      ev.stopPropagation();
      const audio = audioRef.current;
      if (!audio) return;

      if (isPlaying) {
        audio.pause();
        setIsPlaying(false);
        return;
      }

      setLoadError(false);
      window.dispatchEvent(
        new CustomEvent(PLAY_EVENT_NAME, { detail: { id: playerId } })
      );
      audio.playbackRate = playbackRate;
      try {
        await audio.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
        setLoadError(true);
      }
    },
    [isPlaying, playbackRate, playerId]
  );

  const handleCycleSpeed = (ev: React.MouseEvent) => {
    ev.stopPropagation();
    const nextIdx = (speedIdx + 1) % SPEED_OPTIONS.length;
    setSpeedIdx(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEED_OPTIONS[nextIdx];
    }
  };

  const seekToClientX = (clientX: number) => {
    const audio = audioRef.current;
    const container = waveformRef.current;
    const effDur =
      audio && Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : duration;
    if (!audio || !container || !Number.isFinite(effDur) || effDur <= 0) {
      return;
    }
    const rect = container.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const targetTime = ratio * effDur;
    audio.currentTime = targetTime;
    setCurrentTime(targetTime);
  };

  const handleSeek = (ev: React.MouseEvent<HTMLDivElement>) => {
    ev.stopPropagation();
    seekToClientX(ev.clientX);
  };

  const progressRatio = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;
  const activeBars = Math.round(progressRatio * bars.length);

  return (
    <div
      onClick={(ev) => ev.stopPropagation()}
      className={`flex min-w-[220px] max-w-[290px] items-center gap-2.5 rounded-2xl px-2.5 py-2 ${
        isMine
          ? "bg-on-primary/15 text-on-primary"
          : "bg-surface-container-high text-on-surface"
      }`}
    >
      <button
        type="button"
        onClick={(ev) => void togglePlayback(ev)}
        aria-label={isPlaying ? "Pause voice note" : "Play voice note"}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition ${
          isMine
            ? "bg-on-primary text-stitch-primary hover:opacity-90"
            : "bg-stitch-primary text-on-primary hover:opacity-90"
        }`}
      >
        {isPlaying ? (
          <Pause className="h-4 w-4 fill-current" />
        ) : (
          <Play className="ml-0.5 h-4 w-4 fill-current" />
        )}
      </button>

      <div className="min-w-0 flex-1 space-y-1">
        <div
          ref={waveformRef}
          role="slider"
          tabIndex={0}
          aria-label="Voice note progress"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          onClick={handleSeek}
          onPointerDown={(ev) => {
            ev.stopPropagation();
            seekToClientX(ev.clientX);
          }}
          onPointerMove={(ev) => {
            if (ev.buttons === 1) {
              seekToClientX(ev.clientX);
            }
          }}
          onKeyDown={(ev) => {
            const audio = audioRef.current;
            if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
            if (ev.key === "ArrowRight") {
              ev.preventDefault();
              audio.currentTime = Math.min(audio.duration, audio.currentTime + 3);
            } else if (ev.key === "ArrowLeft") {
              ev.preventDefault();
              audio.currentTime = Math.max(0, audio.currentTime - 3);
            }
          }}
          className="flex h-6 cursor-pointer items-center gap-[2px]"
          title="Click to seek"
        >
          {bars.map((heightPct, idx) => {
            const filled = idx < activeBars;
            return (
              <span
                key={idx}
                style={{ height: `${heightPct}%` }}
                className={`w-[3px] flex-1 rounded-full transition-colors ${
                  filled
                    ? isMine
                      ? "bg-on-primary"
                      : "bg-stitch-primary"
                    : isMine
                      ? "bg-on-primary/35"
                      : "bg-on-surface-variant/35"
                }`}
              />
            );
          })}
        </div>

        <div
          className={`flex items-center justify-between text-[10px] font-medium ${
            isMine ? "text-on-primary/80" : "text-on-surface-variant"
          }`}
        >
          <span className="inline-flex items-center gap-1 tabular-nums">
            <Volume2 className="h-3 w-3 opacity-80" />
            {loadError
              ? "Audio unavailable"
              : isPlaying || currentTime > 0
                ? `${formatVoiceTime(currentTime)} / ${formatVoiceTime(duration)}`
                : formatVoiceTime(duration)}
          </span>
          <button
            type="button"
            onClick={handleCycleSpeed}
            className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold transition ${
              isMine
                ? "bg-on-primary/20 text-on-primary hover:bg-on-primary/30"
                : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
            }`}
            title="Change playback speed"
          >
            {playbackRate}x
          </button>
        </div>
      </div>
    </div>
  );
}
