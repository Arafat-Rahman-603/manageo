"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Check,
  Copy,
  Loader2,
  Mic,
  MicOff,
  Users,
  Video,
  VideoOff,
} from "lucide-react";
import { useComm } from "@/context/CommContext";
import { CommAvatar } from "@/components/comm/CommAvatar";

interface MeetLobbyClientProps {
  roomCode: string;
  callId: string;
  title: string;
  defaultMode: "audio" | "video";
  status: string;
  activeParticipantCount: number;
}

export function MeetLobbyClient({
  roomCode,
  callId,
  title,
  defaultMode,
  status,
  activeParticipantCount,
}: MeetLobbyClientProps) {
  const { currentUser, activeCall, isJoiningCall, joinCallRoomById, callError } = useComm();
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [videoEnabled, setVideoEnabled] = useState(defaultMode === "video");
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState("");
  const [selectedVideoId, setSelectedVideoId] = useState("");
  const [joining, setJoining] = useState(false);
  const [copied, setCopied] = useState(false);

  const previewRef = useRef<HTMLVideoElement | null>(null);
  const previewStreamRef = useRef<MediaStream | null>(null);

  const stopPreviewStream = () => {
    const stream = previewStreamRef.current;
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      previewStreamRef.current = null;
    }
    if (previewRef.current) {
      previewRef.current.srcObject = null;
    }
  };

  // Manage live pre-join camera preview; automatically frees hardware tracks on leave or join
  useEffect(() => {
    if (activeCall?.callId === callId) {
      stopPreviewStream();
      return;
    }

    if (!videoEnabled) {
      stopPreviewStream();
      return;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      return;
    }

    let cancelled = false;
    void navigator.mediaDevices
      .getUserMedia({
        video: selectedVideoId
          ? { deviceId: { exact: selectedVideoId }, width: { ideal: 1280 }, height: { ideal: 720 } }
          : { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        stopPreviewStream();
        previewStreamRef.current = stream;
        if (previewRef.current) {
          previewRef.current.srcObject = stream;
        }
      })
      .catch(() => {
        if (!cancelled) setVideoEnabled(false);
      });

    return () => {
      cancelled = true;
      stopPreviewStream();
    };
  }, [activeCall?.callId, callId, videoEnabled, selectedVideoId]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    let cancelled = false;
    void navigator.mediaDevices.enumerateDevices().then((devices) => {
      if (cancelled) return;
      setAudioDevices(devices.filter((d) => d.kind === "audioinput"));
      setVideoDevices(devices.filter((d) => d.kind === "videoinput"));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleJoin = async () => {
    if (joining) return;
    setJoining(true);
    try {
      // Stop preview camera before WebRTCMeshManager opens the stream so no hardware lock conflict occurs
      stopPreviewStream();
      await joinCallRoomById(roomCode, {
        audioEnabled,
        videoEnabled,
        audioDeviceId: selectedAudioId || undefined,
        videoDeviceId: selectedVideoId || undefined,
      });
    } finally {
      setJoining(false);
    }
  };

  const handleCopyLink = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    const url = `${window.location.origin}/dashboard/messages/meet/${roomCode}`;
    void navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="mx-auto max-w-4xl py-4">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/dashboard/messages"
          className="inline-flex items-center gap-2 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface transition hover:bg-surface-container-high"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Messages</span>
        </Link>

        <button
          type="button"
          onClick={handleCopyLink}
          className="inline-flex items-center gap-2 rounded-xl border border-outline-variant/60 bg-surface-container px-3.5 py-2 text-xs font-semibold text-on-surface transition hover:bg-surface-container-high"
        >
          {copied ? (
            <>
              <Check className="h-4 w-4 text-emerald-500" />
              <span>Meet link copied</span>
            </>
          ) : (
            <>
              <Copy className="h-4 w-4" />
              <span>Copy Invite Link</span>
            </>
          )}
        </button>
      </div>

      <div className="grid gap-6 rounded-3xl border border-outline-variant/50 bg-stitch-surface p-5 shadow-sm lg:grid-cols-12">
        {/* Camera Preview */}
        <div className="lg:col-span-7">
          <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-container-low">
            {videoEnabled ? (
              <video
                ref={previewRef}
                autoPlay
                playsInline
                muted
                className="h-full w-full scale-x-[-1] object-cover"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-center">
                <CommAvatar
                  name={currentUser.name}
                  userId={currentUser.id}
                  avatarUrl={currentUser.avatarUrl}
                  size="xl"
                  shape="squircle"
                />
                <p className="text-xs text-on-surface-variant">Camera is off</p>
              </div>
            )}

            <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2">
              <button
                type="button"
                onClick={() => setAudioEnabled((v) => !v)}
                className={`flex h-11 w-11 items-center justify-center rounded-full shadow-lg transition ${
                  audioEnabled
                    ? "bg-surface-container-high/90 text-on-surface hover:bg-surface-container-highest"
                    : "bg-error text-on-error"
                }`}
                title={audioEnabled ? "Turn mic off" : "Turn mic on"}
              >
                {audioEnabled ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}
              </button>

              <button
                type="button"
                onClick={() => setVideoEnabled((v) => !v)}
                className={`flex h-11 w-11 items-center justify-center rounded-full shadow-lg transition ${
                  videoEnabled
                    ? "bg-surface-container-high/90 text-on-surface hover:bg-surface-container-highest"
                    : "bg-error text-on-error"
                }`}
                title={videoEnabled ? "Turn camera off" : "Turn camera on"}
              >
                {videoEnabled ? (
                  <Video className="h-5 w-5" />
                ) : (
                  <VideoOff className="h-5 w-5" />
                )}
              </button>
            </div>
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <select
              value={selectedAudioId}
              onChange={(e) => setSelectedAudioId(e.target.value)}
              className="w-full min-w-0 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs text-on-surface"
              aria-label="Select microphone"
            >
              <option value="">Default Microphone</option>
              {audioDevices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Microphone ${i + 1}`}
                </option>
              ))}
            </select>

            <select
              value={selectedVideoId}
              onChange={(e) => setSelectedVideoId(e.target.value)}
              className="w-full min-w-0 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs text-on-surface"
              aria-label="Select camera"
            >
              <option value="">Default Camera</option>
              {videoDevices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Camera ${i + 1}`}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Join Card */}
        <div className="flex flex-col justify-center space-y-4 lg:col-span-5">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-primary-container/60 px-3 py-1 text-xs font-medium text-on-primary-container">
              <Users className="h-3.5 w-3.5" />
              <span>Room {roomCode}</span>
            </span>
            <h1 className="mt-3 text-xl font-bold text-on-surface">{title}</h1>
            <p className="mt-1 text-xs text-on-surface-variant">
              {activeParticipantCount > 0
                ? `${activeParticipantCount} participant(s) currently in this meeting.`
                : status === "ended"
                  ? "This meeting previously ended — joining will reopen the room."
                  : "Ready to join. Free P2P WebRTC audio, video & screen sharing."}
            </p>
          </div>

          {callError && (
            <div className="rounded-xl bg-error-container px-3 py-2 text-xs text-on-error-container">
              {callError}
            </div>
          )}

          <button
            type="button"
            disabled={joining || isJoiningCall}
            onClick={(ev) => {
              ev.stopPropagation();
              void handleJoin();
            }}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-stitch-primary px-5 py-3 text-sm font-semibold text-on-primary transition hover:opacity-90 disabled:opacity-50"
          >
            {joining || isJoiningCall ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Joining...</span>
              </>
            ) : (
              <>
                <Video className="h-4 w-4" />
                <span>Join Meeting Now</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
