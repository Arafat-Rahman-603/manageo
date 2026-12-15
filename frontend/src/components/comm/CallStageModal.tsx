"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bluetooth,
  Briefcase,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Copy,
  FileText,
  Hand,
  Headphones,
  LayoutGrid,
  Lock,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  Phone,
  PhoneOff,
  Search,
  Send,
  Settings2,
  Share2,
  Smile,
  Unlock,
  UserX,
  Users,
  Video,
  VideoOff,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useComm } from "@/context/CommContext";
import { CommAvatar } from "@/components/comm/CommAvatar";
import {
  applyAudioOutputSink,
  clampSpeakerVolume,
  configureWebAudioSessionForCall,
  isLikelyMobileDevice,
  pickPreferredOutputDevice,
  promptNativeAudioOutputPicker,
  setNativeCallAudioRoute,
  supportsSelectAudioOutput,
  supportsSetSinkId,
  toAudioOutputDeviceList,
  type AudioOutputDeviceInfo,
  type SinkCapableMediaElement,
  type SpeakerMode,
} from "@/lib/comm/audio-output";
import { commRingtone } from "@/lib/comm/ringtone";
import { normalizeCallParticipantMedia } from "@/lib/comm/call-normalize";
import { deriveCallStatusInfo, formatCallDuration } from "@/lib/comm/call-status";
import type {
  ActiveCallDTO,
  CallParticipantDTO,
  CommConversationDTO,
  CommMessageDTO,
  CommRealtimeEvent,
} from "@/lib/comm/types";
import { subscribeToCommEvents } from "@/lib/notifications/notification-events";

function formatBulletMinutes(
  title: string,
  agenda: string | undefined,
  rawNotes: string
): string {
  const lines = rawNotes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (/^[-*•]\s+/.test(line) ? line : `- ${line}`));

  const parts = [`**Meeting Minutes: ${title}**`];
  if (agenda?.trim()) {
    parts.push(`Agenda: ${agenda.trim()}`);
  }
  if (lines.length > 0) {
    parts.push(lines.join("\n"));
  }
  return parts.join("\n\n");
}

interface VideoTileProps {
  participant: CallParticipantDTO;
  stream: MediaStream | null;
  isLocal: boolean;
  isScreenSpotlight?: boolean;
  compact?: boolean;
  fullBleed?: boolean;
}

function VideoTile({
  participant,
  stream,
  isLocal,
  isScreenSpotlight = false,
  compact = false,
  fullBleed = false,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const media = normalizeCallParticipantMedia(participant);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    return () => {
      if (el.srcObject) {
        el.srcObject = null;
      }
    };
  }, [stream]);

  const hasLiveVideo = Boolean(
    stream &&
      stream.getVideoTracks().some((t) => t.readyState === "live" && t.enabled) &&
      (media.videoEnabled || media.screenSharing || isScreenSpotlight)
  );

  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden rounded-3xl border border-outline-variant/60 bg-surface-container-low shadow-md ${
        fullBleed
          ? "h-full min-h-[280px] w-full"
          : isScreenSpotlight
            ? "h-full min-h-[260px] w-full"
            : compact
              ? "aspect-video h-28 w-48 shrink-0"
              : "aspect-video h-full min-h-[180px] w-full"
      }`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={
          hasLiveVideo
            ? `h-full w-full ${
                isScreenSpotlight ? "bg-black object-contain" : "object-cover"
              } ${isLocal && !media.screenSharing && !isScreenSpotlight ? "scale-x-[-1]" : ""}`
            : "pointer-events-none absolute h-px w-px opacity-0"
        }
      />

      {!hasLiveVideo && (
        <div className="flex flex-col items-center justify-center gap-2 p-4 text-center">
          <CommAvatar
            name={participant.name}
            userId={participant.userId}
            avatarUrl={participant.avatarUrl}
            size={fullBleed ? "xl" : compact ? "md" : "lg"}
            shape={fullBleed ? "circle" : "squircle"}
          />
          {!compact && (
            <span className="text-xs text-on-surface-variant">Camera off</span>
          )}
        </div>
      )}

      {/* Top status badges */}
      <div className="absolute left-3 top-3 flex items-center gap-1.5">
        {(media.screenSharing || isScreenSpotlight) && (
          <span className="inline-flex items-center gap-1 rounded-full bg-stitch-primary px-2.5 py-0.5 text-[11px] font-semibold text-on-primary shadow">
            <MonitorUp className="h-3 w-3" />
            <span>Presenting</span>
          </span>
        )}
        {media.handRaised && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500 px-2.5 py-0.5 text-[11px] font-semibold text-slate-950 shadow">
            <Hand className="h-3 w-3" />
            <span>Hand raised</span>
          </span>
        )}
      </div>

      {/* Bottom name & mic pill */}
      <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
        <span
          translate="no"
          className={`notranslate truncate rounded-full px-2.5 py-1 text-xs font-medium backdrop-blur-md ${
            hasLiveVideo
              ? "bg-black/65 text-white"
              : "bg-surface-container-highest/90 text-on-surface"
          }`}
        >
          {isLocal ? `${participant.name} (You)` : participant.name}
        </span>
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full backdrop-blur-md ${
            media.audioEnabled
              ? hasLiveVideo
                ? "bg-black/65 text-emerald-400"
                : "bg-surface-container-highest/90 text-emerald-500"
              : "bg-error/95 text-on-error"
          }`}
          title={media.audioEnabled ? "Mic active" : "Mic muted"}
        >
          {media.audioEnabled ? (
            <Mic className="h-3.5 w-3.5" />
          ) : (
            <MicOff className="h-3.5 w-3.5" />
          )}
        </span>
      </div>
    </div>
  );
}

function SelfPreviewPip({
  participant,
  stream,
}: {
  participant: CallParticipantDTO;
  stream: MediaStream | null;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const media = normalizeCallParticipantMedia(participant);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    return () => {
      if (el.srcObject) {
        el.srcObject = null;
      }
    };
  }, [stream]);

  const hasLiveVideo = Boolean(
    stream &&
      stream.getVideoTracks().some((t) => t.readyState === "live" && t.enabled) &&
      media.videoEnabled
  );

  return (
    <div className="absolute bottom-4 right-4 z-20 aspect-video w-32 overflow-hidden rounded-2xl border border-outline-variant/70 bg-surface-container-high shadow-2xl sm:w-44">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={
          hasLiveVideo
            ? "h-full w-full scale-x-[-1] object-cover"
            : "pointer-events-none absolute h-px w-px opacity-0"
        }
      />
      {!hasLiveVideo && (
        <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-surface-container">
          <CommAvatar
            name={participant.name}
            userId={participant.userId}
            avatarUrl={participant.avatarUrl}
            size="sm"
          />
          <span className="text-[10px] font-medium text-on-surface-variant">Camera off</span>
        </div>
      )}
      <div className="absolute bottom-1.5 left-1.5 right-1.5 flex items-center justify-between gap-1">
        <span
          className={`truncate rounded-full px-2 py-0.5 text-[10px] font-medium backdrop-blur-md ${
            hasLiveVideo
              ? "bg-black/65 text-white"
              : "bg-surface-container-highest/90 text-on-surface"
          }`}
        >
          You
        </span>
        {!media.audioEnabled && (
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-error text-on-error">
            <MicOff className="h-2.5 w-2.5" />
          </span>
        )}
      </div>
    </div>
  );
}

function RemoteAudioSink({
  stream,
  sinkId,
  speakerMuted,
  speakerVolume,
  onAutoplayBlocked,
}: {
  stream: MediaStream;
  sinkId: string;
  speakerMuted: boolean;
  speakerVolume: number;
  onAutoplayBlocked: (blocked: boolean) => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current as SinkCapableMediaElement | null;
    if (!el) return;
    el.muted = speakerMuted;
    el.volume = speakerMuted ? 0 : clampSpeakerVolume(speakerVolume);
    if (sinkId && supportsSetSinkId()) {
      void applyAudioOutputSink(el, sinkId);
    }
  }, [sinkId, speakerMuted, speakerVolume]);

  useEffect(() => {
    const el = audioRef.current as SinkCapableMediaElement | null;
    if (!el) return;
    el.muted = speakerMuted;
    el.volume = speakerMuted ? 0 : clampSpeakerVolume(speakerVolume);
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (sinkId && supportsSetSinkId()) {
      void applyAudioOutputSink(el, sinkId);
    }

    let unlockCleanup: (() => void) | null = null;

    const tryPlay = () => {
      const target = audioRef.current as SinkCapableMediaElement | null;
      if (!target) return;
      target.muted = speakerMuted;
      target.volume = speakerMuted ? 0 : clampSpeakerVolume(speakerVolume);
      const playPromise = target.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise
          .then(() => {
            onAutoplayBlocked(false);
          })
          .catch(() => {
            onAutoplayBlocked(true);
            if (!unlockCleanup && typeof window !== "undefined") {
              const handleUnlock = () => {
                void audioRef.current
                  ?.play()
                  .then(() => onAutoplayBlocked(false))
                  .catch(() => {});
                unlockCleanup?.();
                unlockCleanup = null;
              };
              window.addEventListener("pointerdown", handleUnlock, { once: true });
              window.addEventListener("touchstart", handleUnlock, { once: true });
              window.addEventListener("keydown", handleUnlock, { once: true });
              unlockCleanup = () => {
                window.removeEventListener("pointerdown", handleUnlock);
                window.removeEventListener("touchstart", handleUnlock);
                window.removeEventListener("keydown", handleUnlock);
              };
            }
          });
      }
    };

    tryPlay();
    const handleTrackChange = () => tryPlay();
    stream.addEventListener("addtrack", handleTrackChange);
    const tracks = stream.getAudioTracks();
    tracks.forEach((t) => t.addEventListener("unmute", handleTrackChange));

    return () => {
      stream.removeEventListener("addtrack", handleTrackChange);
      tracks.forEach((t) => t.removeEventListener("unmute", handleTrackChange));
      unlockCleanup?.();
      if (el.srcObject) el.srcObject = null;
    };
  }, [stream, sinkId, speakerMuted, speakerVolume, onAutoplayBlocked]);

  return (
    <audio
      ref={audioRef}
      autoPlay
      playsInline
      controls={false}
      className="pointer-events-none fixed -bottom-10 -left-10 h-px w-px opacity-0"
    />
  );
}

function FloatingHeadVideo({ stream }: { stream: MediaStream }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    return () => {
      if (el.srcObject) el.srcObject = null;
    };
  }, [stream]);
  return <video ref={videoRef} autoPlay playsInline muted className="h-full w-full object-cover" />;
}

const CALL_REACTIONS = ["👍", "❤️", "😂", "👏", "🔥", "🎉", "😮", "🙌"];

function CallStageModalInner({ activeCall }: { activeCall: ActiveCallDTO }) {
  const {
    currentUser,
    isMinimized,
    setIsMinimized,
    localStream,
    localScreenStream,
    remoteStreams,
    peerConnectionStates,
    callConnectedAt,
    presenceOverrides,
    localMedia,
    callError,
    clearCallError,
    reactions,
    leaveActiveCall,
    endActiveCallForEveryone,
    toggleAudio,
    toggleVideo,
    toggleScreenShare,
    toggleHandRaise,
    sendCallReaction,
    switchAudioDevice,
    switchVideoDevice,
    toggleRoomLock,
    kickParticipant,
    muteAllParticipants,
  } = useComm();

  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [upgradedToPro, setUpgradedToPro] = useState(false);
  const [headPos, setHeadPos] = useState<{ x: number; y: number } | null>(null);
  const [snappedSide, setSnappedSide] = useState<"left" | "right">("right");
  const [isDraggingHead, setIsDraggingHead] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const [layoutMode, setLayoutMode] = useState<"auto" | "gallery">("auto");
  const [drawerTab, setDrawerTab] = useState<
    "closed" | "participants" | "chat" | "notes"
  >("closed");
  const [showAgenda, setShowAgenda] = useState(true);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showDeviceMenu, setShowDeviceMenu] = useState(false);
  const [showSpeakerMenu, setShowSpeakerMenu] = useState(false);
  const [audioAutoplayBlocked, setAudioAutoplayBlocked] = useState(false);
  const [showShareSheet, setShowShareSheet] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputDevices, setAudioOutputDevices] = useState<AudioOutputDeviceInfo[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState("");
  const [selectedOutputId, setSelectedOutputId] = useState("");
  const [selectedVideoId, setSelectedVideoId] = useState("");
  const [speakerMode, setSpeakerMode] = useState<SpeakerMode>(() =>
    activeCall.mode === "audio" && isLikelyMobileDevice() ? "earpiece" : "loudspeaker"
  );
  const [speakerVolume, setSpeakerVolume] = useState<number>(() =>
    activeCall.mode === "audio" && isLikelyMobileDevice() ? 0.85 : 1
  );
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [speakerNotice, setSpeakerNotice] = useState<string | null>(null);

  // Optional in-call conversation chat state
  const [inCallMessages, setInCallMessages] = useState<CommMessageDTO[]>([]);
  const [chatDraft, setChatDraft] = useState("");
  const [sendingChat, setSendingChat] = useState(false);

  // Share to chat picker state
  const [shareConversations, setShareConversations] = useState<CommConversationDTO[]>([]);
  const [shareSearchQuery, setShareSearchQuery] = useState("");
  const [sharedToIds, setSharedToIds] = useState<Record<string, boolean>>({});

  // Meeting Notes state (Pro Mode)
  const [meetingNotes, setMeetingNotes] = useState("");
  const [copiedMinutes, setCopiedMinutes] = useState(false);
  const [postingMinutes, setPostingMinutes] = useState(false);
  const [postedMinutes, setPostedMinutes] = useState(false);

  const callStatus = useMemo(
    () =>
      deriveCallStatusInfo({
        call: activeCall,
        currentUserId: currentUser.id,
        presenceOverrides,
        peerConnectionStates,
        localConnectedAt: callConnectedAt,
        requireWebRtc: true,
      }),
    [activeCall, currentUser.id, presenceOverrides, peerConnectionStates, callConnectedAt]
  );

  // Elapsed timer starts ONLY once the WebRTC/peer connection is established
  useEffect(() => {
    if (!callStatus.showTimer || callStatus.connectedAt === null) {
      return;
    }
    const connectedAtMs = callStatus.connectedAt;
    const update = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - connectedAtMs) / 1000)));
    };
    const initTimer = window.setTimeout(update, 0);
    const timer = window.setInterval(update, 1000);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(timer);
    };
  }, [callStatus.showTimer, callStatus.connectedAt]);

  const displayElapsed =
    callStatus.showTimer && callStatus.connectedAt !== null ? elapsedSeconds : 0;
  const statusBadgeText = callStatus.showTimer
    ? formatCallDuration(displayElapsed)
    : callStatus.label;
  const compactStatusText = callStatus.showTimer
    ? formatCallDuration(displayElapsed)
    : callStatus.compactLabel;

  // Configure OS communication audio session (earpiece vs loudspeaker) for the lifetime of the call
  useEffect(() => {
    configureWebAudioSessionForCall(true);
    setNativeCallAudioRoute(speakerMode);
    return () => {
      configureWebAudioSessionForCall(false);
      setNativeCallAudioRoute("reset");
    };
  }, [speakerMode]);

  // Drop lingering ringtone Web AudioContext as soon as remote peer audio connects so mobile OS enters communication mode cleanly
  const remoteStreamCount = Object.keys(remoteStreams).length;
  useEffect(() => {
    if (remoteStreamCount > 0) {
      commRingtone.stopAllTones();
    }
  }, [remoteStreamCount]);

  // Enumerate audio/video input and audio output devices
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
      return;
    }
    let cancelled = false;
    const refreshDevices = () => {
      void navigator.mediaDevices.enumerateDevices().then((devices) => {
        if (cancelled) return;
        const outputs = toAudioOutputDeviceList(devices);
        setAudioDevices(devices.filter((d) => d.kind === "audioinput"));
        setAudioOutputDevices(outputs);
        setVideoDevices(devices.filter((d) => d.kind === "videoinput"));
        if (speakerMode === "earpiece" && supportsSetSinkId() && !selectedOutputId) {
          const matched = pickPreferredOutputDevice(outputs, "earpiece");
          if (matched) {
            setSelectedOutputId(matched.deviceId);
          }
        }
      });
    };
    refreshDevices();
    navigator.mediaDevices.addEventListener?.("devicechange", refreshDevices);
    return () => {
      cancelled = true;
      navigator.mediaDevices.removeEventListener?.("devicechange", refreshDevices);
    };
  }, [localStream, showDeviceMenu, showSpeakerMenu, speakerMode, selectedOutputId]);

  const handleSelectSpeakerMode = (mode: SpeakerMode) => {
    setSpeakerMode(mode);
    setSpeakerMuted(false);
    setSpeakerNotice(null);
    configureWebAudioSessionForCall(true);

    if (setNativeCallAudioRoute(mode)) {
      setSpeakerVolume(1);
      setSelectedOutputId("");
      return;
    }

    const matched = pickPreferredOutputDevice(audioOutputDevices, mode);
    if (mode === "loudspeaker") {
      setSpeakerVolume(1);
      if (matched && supportsSetSinkId()) {
        setSelectedOutputId(matched.deviceId);
      } else {
        setSelectedOutputId("");
      }
      return;
    }
    // Earpiece (small speaker) mode
    if (matched && supportsSetSinkId()) {
      setSelectedOutputId(matched.deviceId);
      setSpeakerVolume(0.85);
    } else {
      setSpeakerVolume(0.55);
      setSpeakerNotice(
        "Browser OS handles hardware earpiece switching in PWA; soft earpiece volume (55%) is active. Connect Bluetooth/headset or use Manageo Android app for instant hardware earpiece control."
      );
    }
  };

  const handleSelectOutputDevice = (device: AudioOutputDeviceInfo | null) => {
    setSpeakerMuted(false);
    setSpeakerNotice(null);
    if (!device) {
      setSelectedOutputId("");
      setSpeakerMode("loudspeaker");
      setSpeakerVolume(1);
      setNativeCallAudioRoute("loudspeaker");
      return;
    }
    setSelectedOutputId(device.deviceId);
    const nextMode: SpeakerMode = device.route === "earpiece" ? "earpiece" : "loudspeaker";
    setSpeakerMode(nextMode);
    setSpeakerVolume(device.route === "earpiece" ? 0.85 : 1);
    setNativeCallAudioRoute(
      device.route === "bluetooth" ? "bluetooth" : nextMode
    );
  };

  const handlePickSystemSpeaker = async () => {
    try {
      const picked = await promptNativeAudioOutputPicker();
      if (picked) {
        setAudioOutputDevices((prev) =>
          prev.some((d) => d.deviceId === picked.deviceId) ? prev : [...prev, picked]
        );
        handleSelectOutputDevice(picked);
      }
    } catch {
      setSpeakerNotice("System speaker picker was cancelled or blocked by this browser.");
    }
  };

  const selectedOutputDevice = audioOutputDevices.find(
    (d) => d.deviceId === selectedOutputId
  );

  // Load accepted conversations when Share Sheet opens
  useEffect(() => {
    if (!showShareSheet) return;
    let cancelled = false;
    void fetch("/api/comm/conversations", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { conversations?: CommConversationDTO[] } | null) => {
        if (!cancelled && data?.conversations) {
          setShareConversations(
            data.conversations.filter(
              (c) => c.requestStatus === "accepted" && !c.isBlockedByMe && !c.isBlockedByPeer
            )
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showShareSheet]);

  // Load recent conversation messages if user opens In-Call Chat tab
  useEffect(() => {
    const convId = activeCall.conversationId;
    if (!convId || drawerTab !== "chat") return;

    let cancelled = false;
    void fetch(`/api/comm/conversations/${encodeURIComponent(convId)}/messages?limit=30`, {
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { messages?: CommMessageDTO[] } | null) => {
        if (!cancelled && data?.messages) {
          setInCallMessages(data.messages);
        }
      })
      .catch(() => {});

    const unsub = subscribeToCommEvents((ev: CommRealtimeEvent) => {
      if (ev.type === "chat:message" && ev.conversationId === convId) {
        setInCallMessages((prev) =>
          prev.some((m) => m.id === ev.message.id) ? prev : [...prev, ev.message]
        );
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [activeCall.conversationId, drawerTab]);

  const participantsList = useMemo<CallParticipantDTO[]>(() => {
    const rawList = Array.isArray(activeCall.participants) ? activeCall.participants : [];
    const hasMe = rawList.some((p) => p.userId === currentUser.id);
    const list: CallParticipantDTO[] = rawList.map((p) => ({
      ...p,
      media:
        p.userId === currentUser.id
          ? localMedia
          : normalizeCallParticipantMedia(p),
    }));
    if (!hasMe) {
      list.unshift({
        userId: currentUser.id,
        name: currentUser.name,
        avatarUrl: currentUser.avatarUrl,
        joinedAt: activeCall.startedAt,
        media: localMedia,
      });
    }
    return list;
  }, [activeCall, currentUser, localMedia]);

  const filteredShareConversations = useMemo(() => {
    const q = shareSearchQuery.trim().toLowerCase();
    if (!q) return [];
    const matched = shareConversations.filter((c) => {
      if (c.name.toLowerCase().includes(q)) return true;
      if (c.description && c.description.toLowerCase().includes(q)) return true;
      return c.participants.some(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.email && p.email.toLowerCase().includes(q))
      );
    });
    return matched.slice(0, 20);
  }, [shareConversations, shareSearchQuery]);

  const isProfessionalMode =
    activeCall.callCategory === "professional" || activeCall.isGroup || upgradedToPro;

  const meParticipant =
    participantsList.find((p) => p.userId === currentUser.id) || {
      userId: currentUser.id,
      name: currentUser.name,
      avatarUrl: currentUser.avatarUrl,
      joinedAt: activeCall.startedAt,
      media: localMedia,
    };
  const remotePeer = participantsList.find((p) => p.userId !== currentUser.id);
  const invitedPeer = activeCall.invitedPeers?.find((p) => p.userId !== currentUser.id);
  const resolvedDirectPeerAvatar = remotePeer?.avatarUrl || invitedPeer?.avatarUrl;
  const directPeerName =
    remotePeer?.name ||
    invitedPeer?.name ||
    (activeCall.hostId !== currentUser.id ? activeCall.hostName : activeCall.title);

  const raisedHandParticipants = participantsList.filter((p) => p.media.handRaised);

  const meetUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/dashboard/messages/meet/${activeCall.roomCode}`
      : `/dashboard/messages/meet/${activeCall.roomCode}`;

  const handleCopyMeetLink = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(meetUrl).then(() => {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    });
  };

  const handleCopyCode = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(activeCall.roomCode).then(() => {
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    });
  };

  const handleNativeShare = async () => {
    if (typeof navigator === "undefined" || typeof navigator.share !== "function") {
      handleCopyMeetLink();
      return;
    }
    try {
      await navigator.share({
        title: activeCall.title,
        text: `Join my Manageo Meet (${activeCall.roomCode})`,
        url: meetUrl,
      });
    } catch {
      // cancelled
    }
  };

  const handleShareToConversation = async (convId: string) => {
    const res = await fetch(
      `/api/comm/conversations/${encodeURIComponent(convId)}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: `Join Meet "${activeCall.title}" (Code: ${activeCall.roomCode})\n${meetUrl}`,
        }),
      }
    );
    if (res.ok) {
      setSharedToIds((prev) => ({ ...prev, [convId]: true }));
    }
  };

  const handleSendInCallChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const convId = activeCall.conversationId;
    const text = chatDraft.trim();
    if (!convId || !text || sendingChat) return;
    setSendingChat(true);
    try {
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(convId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: text }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as { message?: CommMessageDTO };
        setChatDraft("");
        if (data.message) {
          setInCallMessages((prev) =>
            prev.some((m) => m.id === data.message!.id) ? prev : [...prev, data.message!]
          );
        }
      }
    } finally {
      setSendingChat(false);
    }
  };

  const handleCopyMinutes = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    const formatted = formatBulletMinutes(activeCall.title, activeCall.agenda, meetingNotes);
    void navigator.clipboard.writeText(formatted).then(() => {
      setCopiedMinutes(true);
      window.setTimeout(() => setCopiedMinutes(false), 2000);
    });
  };

  const handlePostMinutesToChat = async () => {
    const convId = activeCall.conversationId;
    if (!convId || postingMinutes || (!meetingNotes.trim() && !activeCall.agenda?.trim())) return;
    setPostingMinutes(true);
    try {
      const formatted = formatBulletMinutes(activeCall.title, activeCall.agenda, meetingNotes);
      const res = await fetch(
        `/api/comm/conversations/${encodeURIComponent(convId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: formatted }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as { message?: CommMessageDTO };
        if (data.message) {
          setInCallMessages((prev) =>
            prev.some((m) => m.id === data.message!.id) ? prev : [...prev, data.message!]
          );
        }
        setPostedMinutes(true);
        window.setTimeout(() => setPostedMinutes(false), 2400);
      }
    } finally {
      setPostingMinutes(false);
    }
  };

  const remotePresenter = participantsList.find(
    (p) => p.userId !== currentUser.id && p.media.screenSharing
  );
  const useSpotlight =
    layoutMode === "auto" && (Boolean(localScreenStream) || Boolean(remotePresenter));

  const anyVideoActive =
    Boolean(localScreenStream) ||
    Boolean(remotePresenter) ||
    participantsList.some((p) => p.media.videoEnabled || p.media.screenSharing) ||
    Boolean(localStream?.getVideoTracks().some((t) => t.readyState === "live" && t.enabled)) ||
    Object.values(remoteStreams).some((s) =>
      s.getVideoTracks().some((t) => t.readyState === "live" && t.enabled)
    );

  const gridColsClass =
    participantsList.length <= 1
      ? "grid-cols-1 max-w-3xl mx-auto"
      : participantsList.length === 2
        ? "grid-cols-1 md:grid-cols-2 max-w-5xl mx-auto"
        : participantsList.length <= 4
          ? "grid-cols-1 sm:grid-cols-2 max-w-5xl mx-auto"
          : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3";

  const isHost = activeCall.hostId === currentUser.id;

  // Minimized Messenger-Style Floating Draggable Circular Call Head
  if (isMinimized) {
    const remoteAudioEntries = Object.entries(remoteStreams);
    const remoteHeadStream = remotePeer ? remoteStreams[remotePeer.userId] || null : null;
    const remoteHeadHasVideo = Boolean(
      remoteHeadStream &&
        remotePeer &&
        normalizeCallParticipantMedia(remotePeer).videoEnabled &&
        remoteHeadStream.getVideoTracks().some((t) => t.readyState === "live" && t.enabled)
    );
    const defaultPos =
      typeof window !== "undefined"
        ? {
            x: Math.max(12, window.innerWidth - 76),
            y: Math.max(76, Math.min(window.innerHeight - 160, 120)),
          }
        : { x: 24, y: 110 };
    const resolvedPos = headPos || defaultPos;
    const headTitle = isProfessionalMode ? activeCall.title : directPeerName;

    const handleHeadPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originX: resolvedPos.x,
        originY: resolvedPos.y,
        moved: false,
      };
    };

    const handleHeadPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const d = dragRef.current;
      if (!d || d.pointerId !== e.pointerId || typeof window === "undefined") return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (!d.moved && Math.hypot(dx, dy) > 4) {
        d.moved = true;
        setIsDraggingHead(true);
      }
      if (!d.moved) return;
      const nx = Math.max(12, Math.min(window.innerWidth - 72, d.originX + dx));
      const ny = Math.max(12, Math.min(window.innerHeight - 92, d.originY + dy));
      setHeadPos({ x: nx, y: ny });
    };

    const handleHeadPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
      const d = dragRef.current;
      if (!d || d.pointerId !== e.pointerId) return;
      dragRef.current = null;
      setIsDraggingHead(false);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore if already released
      }

      if (!d.moved) {
        setIsMinimized(false);
        return;
      }

      if (typeof window !== "undefined") {
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        const rawX = d.originX + dx;
        const clampedY = Math.max(72, Math.min(window.innerHeight - 140, d.originY + dy));
        const snapLeft = rawX + 30 < window.innerWidth / 2;
        setSnappedSide(snapLeft ? "left" : "right");
        setHeadPos({
          x: snapLeft ? 12 : Math.max(12, window.innerWidth - 72),
          y: clampedY,
        });
      }
    };

    const minimizedMarkup = (
      <>
        {remoteAudioEntries.map(([uid, stream]) => (
          <RemoteAudioSink
            key={uid}
            stream={stream}
            sinkId={selectedOutputId}
            speakerMuted={speakerMuted}
            speakerVolume={speakerVolume}
            onAutoplayBlocked={setAudioAutoplayBlocked}
          />
        ))}
        <div
          data-call-stage-head="true"
          style={{
            left: resolvedPos.x,
            top: resolvedPos.y,
            touchAction: "none",
          }}
          onPointerDown={handleHeadPointerDown}
          onPointerMove={handleHeadPointerMove}
          onPointerUp={handleHeadPointerEnd}
          onPointerCancel={handleHeadPointerEnd}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setIsMinimized(false);
            }
          }}
          aria-label={`Floating call with ${headTitle}, ${compactStatusText}. Drag to move or click to expand.`}
          title={`${headTitle} (${compactStatusText}) — Drag to move or tap to expand`}
          className={`group fixed z-[190] flex select-none flex-col items-center ${
            isDraggingHead
              ? "cursor-grabbing scale-105"
              : "cursor-grab transition-[left,top,transform] duration-200 ease-out"
          }`}
        >
          <div className="relative h-[60px] w-[60px]">
            <span
              className={`pointer-events-none absolute -inset-1 rounded-full ${
                callStatus.showTimer
                  ? "animate-pulse bg-emerald-500/25 ring-2 ring-emerald-500/60"
                  : "animate-ping bg-stitch-primary/20"
              }`}
            />
            <div className="relative flex h-[60px] w-[60px] items-center justify-center overflow-hidden rounded-full border-2 border-stitch-primary bg-surface-container-high shadow-2xl">
              {remoteHeadHasVideo && remoteHeadStream ? (
                <FloatingHeadVideo stream={remoteHeadStream} />
              ) : (
                <CommAvatar
                  name={headTitle}
                  userId={remotePeer?.userId || invitedPeer?.userId || activeCall.hostId}
                  avatarUrl={resolvedDirectPeerAvatar}
                  size="lg"
                  shape="circle"
                />
              )}
            </div>

            {!localMedia.audioEnabled && (
              <span
                className="pointer-events-none absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full border border-stitch-surface bg-error text-on-error shadow"
                title="Microphone muted"
              >
                <MicOff className="h-2.5 w-2.5" />
              </span>
            )}

            {/* Quick inline controls on the inward side of the snapped edge */}
            <div
              onPointerDown={(ev) => ev.stopPropagation()}
              onClick={(ev) => ev.stopPropagation()}
              className={`absolute top-1/2 flex -translate-y-1/2 items-center gap-1 rounded-full border border-outline-variant/60 bg-surface-container-high/95 p-1 shadow-xl backdrop-blur-md transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 ${
                snappedSide === "right" ? "right-[66px]" : "left-[66px]"
              }`}
            >
              <button
                type="button"
                onClick={() => void toggleAudio()}
                className={`flex h-7 w-7 items-center justify-center rounded-full transition ${
                  localMedia.audioEnabled
                    ? "bg-surface-container text-on-surface hover:bg-surface-container-highest"
                    : "bg-error text-on-error"
                }`}
                title={localMedia.audioEnabled ? "Mute mic" : "Unmute mic"}
                aria-label={localMedia.audioEnabled ? "Mute mic" : "Unmute mic"}
              >
                {localMedia.audioEnabled ? (
                  <Mic className="h-3.5 w-3.5" />
                ) : (
                  <MicOff className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setIsMinimized(false)}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-stitch-primary text-on-primary transition hover:opacity-90"
                title="Expand call window"
                aria-label="Expand call window"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void leaveActiveCall()}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-error text-on-error transition hover:opacity-90"
                title="End call"
                aria-label="End call"
              >
                <PhoneOff className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <span
            className={`mt-1 inline-flex items-center gap-1 rounded-full border border-outline-variant/50 px-2 py-0.5 text-[10px] font-semibold tabular-nums shadow-md backdrop-blur-md ${
              callStatus.showTimer
                ? "bg-surface-container-high/95 text-emerald-500"
                : "bg-surface-container-high/95 text-on-surface"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                callStatus.showTimer ? "bg-emerald-500" : "animate-pulse bg-stitch-primary"
              }`}
            />
            <span>{compactStatusText}</span>
          </span>
        </div>
      </>
    );

    if (typeof document !== "undefined" && document.body) {
      return createPortal(minimizedMarkup, document.body);
    }
    return minimizedMarkup;
  }

  const expandedRemoteAudioEntries = Object.entries(remoteStreams);

  const stageMarkup = (
    <div
      data-call-stage-overlay="true"
      className="fixed inset-0 z-[200] flex flex-col bg-stitch-surface text-on-surface"
    >
      {expandedRemoteAudioEntries.map(([uid, stream]) => (
        <RemoteAudioSink
          key={uid}
          stream={stream}
          sinkId={selectedOutputId}
          speakerMuted={speakerMuted}
          speakerVolume={speakerVolume}
          onAutoplayBlocked={setAudioAutoplayBlocked}
        />
      ))}
      {/* HEADER BAR: Direct Personal Call vs Professional Meeting Studio */}
      {!isProfessionalMode ? (
        <header className="flex shrink-0 items-center justify-between gap-2 sm:gap-3 border-b border-outline-variant/40 bg-surface-container-low/90 px-3 sm:px-4 pt-[calc(0.75rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] pb-3 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-primary-container/60 px-3 py-1 text-xs font-semibold text-on-primary-container">
              {activeCall.mode === "video" ? (
                <Video className="h-3.5 w-3.5" />
              ) : (
                <Phone className="h-3.5 w-3.5" />
              )}
              <span>
                <span className="hidden sm:inline">{activeCall.mode === "video" ? "Direct Video Call" : "Direct Audio Call"}</span>
              </span>
            </span>

            <h2
              translate="no"
              className="notranslate truncate text-sm font-semibold text-on-surface md:text-base"
            >
              {directPeerName}
            </h2>

            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium tabular-nums text-emerald-600 dark:text-emerald-400">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              {statusBadgeText}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setUpgradedToPro(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1.5 text-xs font-medium text-on-surface-variant transition hover:bg-surface-container-high hover:text-on-surface"
              title="Upgrade call to Professional Meeting layout with Notes, Agenda & Invite Search"
            >
              <Briefcase className="h-3.5 w-3.5 text-stitch-primary" />
              <span className="hidden sm:inline">Upgrade to Meet</span>
            </button>

            <button
              type="button"
              onClick={() => setIsMinimized(true)}
              className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1.5 text-xs font-medium text-on-surface transition hover:bg-surface-container-high"
              title="Minimize call to floating PiP"
            >
              <ChevronDown className="h-4 w-4" />
              <span className="hidden md:inline">Minimize</span>
            </button>
          </div>
        </header>
      ) : (
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-outline-variant/40 bg-surface-container-low/95 px-4 pt-[calc(0.625rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] pb-2.5 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-stitch-primary px-2.5 py-1 text-[11px] font-bold tracking-wider text-on-primary shadow-xs">
              <Briefcase className="h-3.5 w-3.5" />
              <span>PRO MEETING</span>
            </span>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  translate="no"
                  className="notranslate truncate text-sm font-bold text-on-surface md:text-base"
                >
                  {activeCall.title}
                </h2>
                <button
                  type="button"
                  onClick={handleCopyCode}
                  className="inline-flex items-center gap-1 rounded-lg border border-outline-variant/60 bg-surface-container px-2 py-0.5 font-mono text-[11px] font-medium text-on-surface transition hover:bg-surface-container-high"
                  title="Copy room code"
                >
                  {copiedCode ? (
                    <Check className="h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3 text-on-surface-variant" />
                  )}
                  <span translate="no" className="notranslate">
                    {activeCall.roomCode}
                  </span>
                </button>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium tabular-nums text-emerald-600 dark:text-emerald-400">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                  {statusBadgeText}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-surface-container px-2 py-0.5 text-[11px] font-medium text-on-surface-variant">
                  <Users className="h-3 w-3" />
                  <span>{participantsList.length}</span>
                </span>
                {activeCall.isLocked && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                    <Lock className="h-3 w-3" />
                    <span>Locked</span>
                  </span>
                )}
                {activeCall.agenda && (
                  <button
                    type="button"
                    onClick={() => setShowAgenda((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-full border border-outline-variant/50 bg-surface-container px-2 py-0.5 text-[10px] font-medium text-on-surface-variant hover:text-on-surface"
                  >
                    <span>Agenda</span>
                    {showAgenda ? (
                      <ChevronUp className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setShowShareSheet((s) => !s);
                setShowDeviceMenu(false);
                setShowSpeakerMenu(false);
                setShowEmojiPicker(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-primary-container/70 px-2.5 py-1.5 text-xs font-semibold text-on-primary-container transition hover:opacity-90"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span>Share / Invite</span>
            </button>

            {isHost && (
              <>
                {participantsList.length > 1 && (
                  <button
                    type="button"
                    onClick={() => void muteAllParticipants()}
                    className="hidden items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1.5 text-xs font-medium text-on-surface transition hover:bg-surface-container-high sm:inline-flex"
                    title="Mute all participants"
                  >
                    <MicOff className="h-3.5 w-3.5 text-error" />
                    <span>Mute All</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void toggleRoomLock()}
                  className="hidden items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1.5 text-xs font-medium text-on-surface transition hover:bg-surface-container-high sm:inline-flex"
                  title={activeCall.isLocked ? "Unlock room" : "Lock room"}
                >
                  {activeCall.isLocked ? (
                    <Lock className="h-3.5 w-3.5 text-amber-500" />
                  ) : (
                    <Unlock className="h-3.5 w-3.5" />
                  )}
                  <span>{activeCall.isLocked ? "Unlock" : "Lock"}</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setLayoutMode((m) => (m === "auto" ? "gallery" : "auto"))}
              className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1.5 text-xs font-medium text-on-surface transition hover:bg-surface-container-high"
              title="Toggle Spotlight / Gallery layout"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">
                {layoutMode === "auto" ? "Layout: Auto" : "Layout: Gallery"}
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                setDrawerTab((t) => (t === "notes" ? "closed" : "notes"))
              }
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                drawerTab === "notes"
                  ? "border-stitch-primary bg-stitch-primary text-on-primary"
                  : "border-outline-variant/60 bg-surface-container text-on-surface hover:bg-surface-container-high"
              }`}
              title="Meeting Notes & Agenda"
            >
              <FileText className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Notes & Agenda</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setDrawerTab((t) => (t === "participants" ? "closed" : "participants"))
              }
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                drawerTab === "participants"
                  ? "border-stitch-primary bg-stitch-primary text-on-primary"
                  : "border-outline-variant/60 bg-surface-container text-on-surface hover:bg-surface-container-high"
              }`}
              title="Participants"
            >
              <Users className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Participants</span>
            </button>

            {activeCall.conversationId && (
              <button
                type="button"
                onClick={() =>
                  setDrawerTab((t) => (t === "chat" ? "closed" : "chat"))
                }
                className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                  drawerTab === "chat"
                    ? "border-stitch-primary bg-stitch-primary text-on-primary"
                    : "border-outline-variant/60 bg-surface-container text-on-surface hover:bg-surface-container-high"
                }`}
                title="In-call Chat"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">Chat</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsMinimized(true)}
              className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1.5 text-xs font-medium text-on-surface transition hover:bg-surface-container-high"
              title="Minimize call to floating PiP"
            >
              <ChevronDown className="h-4 w-4" />
              <span className="hidden md:inline">Minimize</span>
            </button>
          </div>
        </header>
      )}

      {/* Prominent Agenda Bar (Pro Mode) */}
      {isProfessionalMode && activeCall.agenda && showAgenda && (
        <div className="flex items-center justify-between gap-3 border-b border-outline-variant/40 bg-primary-container/40 px-4 py-2 text-xs text-on-surface">
          <div className="flex min-w-0 items-center gap-2">
            <Briefcase className="h-3.5 w-3.5 shrink-0 text-stitch-primary" />
            <span className="shrink-0 font-bold uppercase tracking-wider text-stitch-primary">
              Agenda:
            </span>
            <span className="truncate font-medium text-on-surface">{activeCall.agenda}</span>
          </div>
          <button
            type="button"
            onClick={() => setShowAgenda(false)}
            className="rounded p-1 text-on-surface-variant hover:bg-surface-container-high"
            aria-label="Hide agenda"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Raised Hand Queue Banner (Pro Mode) */}
      {isProfessionalMode && raisedHandParticipants.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-slate-950">
              <Hand className="h-3 w-3" />
              <span>Raised Hands ({raisedHandParticipants.length})</span>
            </span>
            <span className="font-medium text-on-surface">
              {raisedHandParticipants
                .map((p) => (p.userId === currentUser.id ? `${p.name} (You)` : p.name))
                .join(", ")}
            </span>
          </div>
        </div>
      )}

      {/* Error & Autoplay Unblock Banner */}
      {audioAutoplayBlocked && (
        <div className="flex shrink-0 items-center justify-between gap-3 bg-primary-container px-4 py-2 text-xs font-semibold text-on-primary-container">
          <span>Browser paused remote audio — tap to hear call sound.</span>
          <button
            type="button"
            onClick={() => {
              document.querySelectorAll("audio").forEach((a) => {
                a.muted = false;
                a.volume = 1.0;
                void a.play().catch(() => {});
              });
              setAudioAutoplayBlocked(false);
            }}
            className="rounded-lg bg-stitch-primary px-3 py-1 text-on-primary shadow-xs"
          >
            Enable Audio
          </button>
        </div>
      )}

      {/* Non-fatal warning banner */}
      {callError && (
        <div className="flex items-center justify-between gap-2 bg-error-container px-4 py-2 text-xs text-on-error-container">
          <span>{callError}</span>
          <button
            type="button"
            onClick={clearCallError}
            className="rounded p-1 hover:bg-surface-container-highest/40"
            aria-label="Dismiss call notice"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Share & Invite Popover Sheet */}
      {showShareSheet && (
        <div className="absolute right-4 top-28 sm:top-16 z-40 max-h-[calc(100dvh-6rem)] overflow-y-auto w-[min(92vw,380px)] rounded-3xl border border-outline-variant/60 bg-surface-container-high p-4 shadow-2xl">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-on-surface">
              Share Meeting Invite
            </h3>
            <button
              type="button"
              onClick={() => {
                setShowShareSheet(false);
                setShareSearchQuery("");
              }}
              className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container-highest"
              aria-label="Close share sheet"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="flex items-center gap-2 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-on-surface">
                {meetUrl}
              </span>
              <button
                type="button"
                onClick={handleCopyMeetLink}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-stitch-primary px-2.5 py-1 text-[11px] font-semibold text-on-primary"
              >
                {copiedLink ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>{copiedLink ? "Copied" : "Copy Link"}</span>
              </button>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCopyCode}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container py-2 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
              >
                {copiedCode ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>Code: {activeCall.roomCode}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleNativeShare()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
              >
                <Share2 className="h-3.5 w-3.5" />
                <span>Share</span>
              </button>
            </div>

            {isHost && (
              <label className="flex items-center justify-between rounded-xl bg-surface-container px-3 py-2">
                <span className="font-medium text-on-surface">Lock room (invited only)</span>
                <input
                  type="checkbox"
                  checked={Boolean(activeCall.isLocked)}
                  onChange={() => void toggleRoomLock()}
                  className="h-4 w-4 accent-stitch-primary"
                />
              </label>
            )}

            <div className="pt-1">
              <p className="mb-1.5 text-[11px] font-semibold text-on-surface-variant">
                Send Invite Directly to a Chat or Group
              </p>

              {/* Search Input with Search icon & clear button */}
              <div className="relative mb-2">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-on-surface-variant" />
                <input
                  type="text"
                  value={shareSearchQuery}
                  onChange={(e) => setShareSearchQuery(e.target.value)}
                  placeholder="Search people, chats, or groups..."
                  className="w-full rounded-xl border border-outline-variant/60 bg-surface-container py-1.5 pl-8 pr-7 text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                />
                {shareSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setShareSearchQuery("")}
                    aria-label="Clear share search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              {!shareSearchQuery.trim() ? (
                <p className="rounded-xl bg-surface-container px-3 py-3 text-center text-[11px] text-on-surface-variant">
                  Type a chat or group name to find recipients.
                </p>
              ) : filteredShareConversations.length === 0 ? (
                <p className="rounded-xl bg-surface-container px-3 py-3 text-center text-[11px] text-on-surface-variant">
                  No chats or groups match &ldquo;{shareSearchQuery.trim()}&rdquo;.
                </p>
              ) : (
                <div className="max-h-52 space-y-1 overflow-y-auto pr-0.5">
                  {filteredShareConversations.map((c) => {
                    const peer =
                      c.type === "direct"
                        ? c.participants.find((p) => p.userId !== currentUser.id)
                        : undefined;
                    return (
                      <div
                        key={c.id}
                        className="flex items-center justify-between gap-2 rounded-xl bg-surface-container px-2.5 py-1.5"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <CommAvatar
                            name={c.name}
                            userId={peer?.userId || c.id}
                            avatarUrl={peer?.avatarUrl}
                            isGroup={c.type === "group"}
                            size="xs"
                          />
                          <span className="truncate font-medium text-on-surface">{c.name}</span>
                          <span className="shrink-0 rounded-full border border-outline-variant/50 bg-surface-container-high px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-on-surface-variant">
                            {c.type === "group" ? "Group" : "DM"}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(sharedToIds[c.id])}
                          onClick={() => void handleShareToConversation(c.id)}
                          className="shrink-0 rounded-lg bg-stitch-primary px-2.5 py-1 text-[11px] font-semibold text-on-primary disabled:bg-emerald-600 disabled:text-white"
                        >
                          {sharedToIds[c.id] ? "Sent" : "Send"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area + Side Drawer */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Call Stage */}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-3 md:p-5">
          {reactions.length > 0 && (
            <div className="pointer-events-none absolute bottom-6 left-6 z-20 flex flex-wrap gap-2">
              {reactions.map((r) => (
                <div
                  key={r.id}
                  className="animate-bounce rounded-full border border-outline-variant/50 bg-surface-container-high/90 px-3 py-1.5 text-sm shadow-lg backdrop-blur-md"
                >
                  <span className="mr-1.5 text-base">{r.emoji}</span>
                  <span className="text-xs font-medium text-on-surface">{r.userName}</span>
                </div>
              ))}
            </div>
          )}

          {!isProfessionalMode ? (
            /* DIRECT / PERSONAL CALL STAGE */
            useSpotlight ? (
              <div className="flex h-full min-h-0 flex-col gap-3">
                <div className="min-h-0 flex-1">
                  {localScreenStream ? (
                    <VideoTile
                      participant={{
                        userId: currentUser.id,
                        name: `${currentUser.name} (Screen)`,
                        avatarUrl: currentUser.avatarUrl,
                        joinedAt: activeCall.startedAt,
                        media: { ...localMedia, screenSharing: true, videoEnabled: true },
                      }}
                      stream={localScreenStream}
                      isLocal={true}
                      isScreenSpotlight={true}
                    />
                  ) : remotePresenter ? (
                    <VideoTile
                      participant={remotePresenter}
                      stream={remoteStreams[remotePresenter.userId] || null}
                      isLocal={false}
                      isScreenSpotlight={true}
                    />
                  ) : null}
                </div>

                <div className="flex gap-3 overflow-x-auto pb-1">
                  {participantsList.map((p) => {
                    const isMe = p.userId === currentUser.id;
                    return (
                      <VideoTile
                        key={p.userId}
                        participant={p}
                        stream={isMe ? localStream : remoteStreams[p.userId] || null}
                        isLocal={isMe}
                        compact={true}
                      />
                    );
                  })}
                </div>
              </div>
            ) : activeCall.mode === "audio" && !anyVideoActive ? (
              /* Personal Voice-Call Hero Card */
              <div className="flex h-full w-full items-center justify-center p-4">
                <div className="flex w-full max-w-md flex-col items-center rounded-[32px] border border-outline-variant/50 bg-gradient-to-b from-stitch-primary/10 via-surface-container-low/95 to-surface-container-low/95 px-8 py-10 text-center shadow-2xl backdrop-blur-xl">
                  <div className="relative mb-6 flex h-32 w-32 items-center justify-center">
                    <span
                      className={`absolute inset-0 rounded-full ${
                        callStatus.showTimer
                          ? "animate-pulse bg-emerald-500/15 ring-2 ring-emerald-500/30"
                          : "animate-ping bg-stitch-primary/15"
                      }`}
                    />
                    <span className="absolute inset-2 animate-pulse rounded-full bg-stitch-primary/10" />
                    <CommAvatar
                      name={directPeerName}
                      userId={remotePeer?.userId || invitedPeer?.userId || activeCall.hostId}
                      avatarUrl={resolvedDirectPeerAvatar}
                      size="xl"
                      shape="circle"
                      className="relative"
                    />
                  </div>

                  <h3
                    translate="no"
                    className="notranslate text-xl font-bold tracking-tight text-on-surface"
                  >
                    {directPeerName}
                  </h3>
                  <span
                    className={`mt-2 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold tabular-nums ${
                      callStatus.showTimer
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-primary-container/60 text-on-primary-container"
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        callStatus.showTimer
                          ? "bg-emerald-500"
                          : "animate-pulse bg-stitch-primary"
                      }`}
                    />
                    <span>
                      {callStatus.showTimer
                        ? `Connected · ${formatCallDuration(displayElapsed)}`
                        : callStatus.label}
                    </span>
                  </span>

                  <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border border-outline-variant/40 px-3 py-1 text-xs font-medium ${
                        localMedia.audioEnabled
                          ? "bg-surface-container text-emerald-600 dark:text-emerald-400"
                          : "bg-error-container text-on-error-container"
                      }`}
                    >
                      {localMedia.audioEnabled ? (
                        <Mic className="h-3.5 w-3.5" />
                      ) : (
                        <MicOff className="h-3.5 w-3.5" />
                      )}
                      <span>{localMedia.audioEnabled ? "Your mic is on" : "You are muted"}</span>
                    </span>

                    {remotePeer && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant/40 bg-surface-container px-3 py-1 text-xs font-medium text-on-surface-variant">
                        {normalizeCallParticipantMedia(remotePeer).audioEnabled ? (
                          <Mic className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <MicOff className="h-3.5 w-3.5 text-error" />
                        )}
                        <span>
                          {normalizeCallParticipantMedia(remotePeer).audioEnabled
                            ? "Peer mic on"
                            : "Peer muted"}
                        </span>
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              /* Direct Video Full-Bleed Peer Canvas + Floating Self-Preview PiP */
              <div className="relative flex h-full min-h-[280px] w-full items-center justify-center">
                {remotePeer ? (
                  <VideoTile
                    participant={remotePeer}
                    stream={remoteStreams[remotePeer.userId] || null}
                    isLocal={false}
                    fullBleed={true}
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center rounded-2xl border border-outline-variant/50 bg-surface-container-low p-6 text-center">
                    <div className="relative mb-4 flex h-28 w-28 items-center justify-center">
                      <span className="absolute inset-0 animate-ping rounded-full bg-stitch-primary/15" />
                      <CommAvatar
                        name={directPeerName}
                        userId={invitedPeer?.userId || activeCall.hostId}
                        avatarUrl={resolvedDirectPeerAvatar}
                        size="xl"
                        shape="circle"
                        className="relative"
                      />
                    </div>
                    <p className="text-base font-semibold text-on-surface">{directPeerName}</p>
                    <p className="mt-1 text-xs text-on-surface-variant">
                      {callStatus.showTimer ? "Waiting for peer video..." : callStatus.label}
                    </p>
                  </div>
                )}

                <SelfPreviewPip participant={meParticipant} stream={localStream} />
              </div>
            )
          ) : useSpotlight ? (
            /* PROFESSIONAL MEETING SPOTLIGHT STAGE */
            <div className="flex h-full min-h-0 flex-col gap-3">
              <div className="min-h-0 flex-1">
                {localScreenStream ? (
                  <VideoTile
                    participant={{
                      userId: currentUser.id,
                      name: `${currentUser.name} (Screen)`,
                      avatarUrl: currentUser.avatarUrl,
                      joinedAt: activeCall.startedAt,
                      media: { ...localMedia, screenSharing: true, videoEnabled: true },
                    }}
                    stream={localScreenStream}
                    isLocal={true}
                    isScreenSpotlight={true}
                  />
                ) : remotePresenter ? (
                  <VideoTile
                    participant={remotePresenter}
                    stream={remoteStreams[remotePresenter.userId] || null}
                    isLocal={false}
                    isScreenSpotlight={true}
                  />
                ) : null}
              </div>

              <div className="flex gap-3 overflow-x-auto pb-1">
                {participantsList.map((p) => {
                  const isMe = p.userId === currentUser.id;
                  return (
                    <VideoTile
                      key={p.userId}
                      participant={p}
                      stream={isMe ? localStream : remoteStreams[p.userId] || null}
                      isLocal={isMe}
                      compact={true}
                    />
                  );
                })}
              </div>
            </div>
          ) : (
            /* PROFESSIONAL MEETING GALLERY STAGE */
            <div className={`grid h-full w-full auto-rows-fr gap-3 ${gridColsClass}`}>
              {participantsList.map((p) => {
                const isMe = p.userId === currentUser.id;
                return (
                  <VideoTile
                    key={p.userId}
                    participant={p}
                    stream={isMe ? localStream : remoteStreams[p.userId] || null}
                    isLocal={isMe}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Right Side Drawer: Participants, Meeting Notes & Agenda, or In-Call Chat */}
        {isProfessionalMode && drawerTab !== "closed" && (
          <aside className="absolute inset-0 z-30 flex w-full shrink-0 flex-col border-l border-outline-variant/40 bg-surface-container-low sm:static sm:inset-auto sm:w-80 lg:w-96">
            <div className="flex items-center justify-between border-b border-outline-variant/40 px-4 py-3">
              <div className="flex items-center gap-1 rounded-xl bg-surface-container p-1">
                <button
                  type="button"
                  onClick={() => setDrawerTab("participants")}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                    drawerTab === "participants"
                      ? "bg-stitch-primary text-on-primary"
                      : "text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  People ({participantsList.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerTab("notes")}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                    drawerTab === "notes"
                      ? "bg-stitch-primary text-on-primary"
                      : "text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  Notes
                </button>
                {activeCall.conversationId && (
                  <button
                    type="button"
                    onClick={() => setDrawerTab("chat")}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      drawerTab === "chat"
                        ? "bg-stitch-primary text-on-primary"
                        : "text-on-surface-variant hover:text-on-surface"
                    }`}
                  >
                    Chat
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDrawerTab("closed")}
                className="rounded-lg p-1.5 text-on-surface-variant hover:bg-surface-container-high"
                aria-label="Close side drawer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {drawerTab === "participants" ? (
              <div className="flex-1 space-y-2 overflow-y-auto p-3">
                {isHost && participantsList.length > 1 && (
                  <button
                    type="button"
                    onClick={() => void muteAllParticipants()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-error/40 bg-error-container/60 px-3 py-2 text-xs font-semibold text-on-error-container transition hover:opacity-90"
                  >
                    <MicOff className="h-3.5 w-3.5" />
                    <span>Mute All Participants</span>
                  </button>
                )}
                {participantsList.map((p) => (
                  <div
                    key={p.userId}
                    className="flex items-center justify-between rounded-xl border border-outline-variant/40 bg-surface-container px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <CommAvatar
                        name={p.name}
                        userId={p.userId}
                        avatarUrl={p.avatarUrl}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-on-surface">
                          {p.userId === currentUser.id ? `${p.name} (You)` : p.name}
                        </p>
                        <p className="text-[11px] text-on-surface-variant">
                          {p.userId === activeCall.hostId ? "Host" : "Participant"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 text-on-surface-variant">
                      {p.media.handRaised && <Hand className="h-3.5 w-3.5 text-amber-500" />}
                      {p.media.audioEnabled ? (
                        <Mic className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <MicOff className="h-3.5 w-3.5 text-error" />
                      )}
                      {p.media.videoEnabled ? (
                        <Video className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <VideoOff className="h-3.5 w-3.5" />
                      )}
                      {isHost && p.userId !== currentUser.id && (
                        <button
                          type="button"
                          onClick={() => void kickParticipant(p.userId)}
                          className="ml-1 rounded-lg p-1 text-error hover:bg-surface-container-highest"
                          title={`Remove ${p.name}`}
                        >
                          <UserX className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : drawerTab === "notes" ? (
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3.5">
                <div className="rounded-2xl border border-outline-variant/50 bg-surface-container p-3 text-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-stitch-primary">
                    Meeting Agenda
                  </p>
                  <p className="mt-1 text-on-surface">
                    {activeCall.agenda?.trim() || "No formal agenda provided for this meeting."}
                  </p>
                </div>

                <div className="flex min-h-0 flex-1 flex-col">
                  <label
                    htmlFor="meeting-notes-textarea"
                    className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant"
                  >
                    Minutes & Action Items
                  </label>
                  <textarea
                    id="meeting-notes-textarea"
                    translate="no"
                    value={meetingNotes}
                    onChange={(e) => setMeetingNotes(e.target.value)}
                    placeholder={"Capture key decisions, notes, and action items...\nEach line turns into a bullet when posted."}
                    className="notranslate min-h-[200px] flex-1 resize-none rounded-2xl border border-outline-variant/60 bg-surface-container p-3 text-xs leading-relaxed text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                  />
                </div>

                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={handleCopyMinutes}
                    disabled={!meetingNotes.trim() && !activeCall.agenda?.trim()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface transition hover:bg-surface-container-high disabled:opacity-45"
                  >
                    {copiedMinutes ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <ClipboardCopy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedMinutes ? "Minutes Copied" : "Copy Minutes"}</span>
                  </button>

                  {activeCall.conversationId && (
                    <button
                      type="button"
                      onClick={() => void handlePostMinutesToChat()}
                      disabled={
                        postingMinutes || (!meetingNotes.trim() && !activeCall.agenda?.trim())
                      }
                      className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-stitch-primary px-3 py-2 text-xs font-semibold text-on-primary transition hover:opacity-90 disabled:opacity-45"
                    >
                      {postedMinutes ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {postingMinutes
                          ? "Posting..."
                          : postedMinutes
                            ? "Posted to Chat"
                            : "Post Minutes to Chat"}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
                <div
                  translate="no"
                  className="notranslate flex-1 space-y-2 overflow-y-auto p-3"
                >
                  {inCallMessages.length === 0 ? (
                    <p className="py-6 text-center text-xs text-on-surface-variant">
                      No messages yet.
                    </p>
                  ) : (
                    inCallMessages.map((m) => (
                      <div
                        key={m.id}
                        className={`rounded-xl px-3 py-2 text-xs ${
                          m.senderId === currentUser.id
                            ? "ml-6 bg-stitch-primary text-on-primary"
                            : "mr-6 bg-surface-container text-on-surface"
                        }`}
                      >
                        <p className="mb-0.5 text-[10px] font-semibold opacity-75">
                          {m.senderName}
                        </p>
                        <p className="whitespace-pre-wrap break-words">
                          {m.isDeleted ? "Message deleted" : m.content}
                        </p>
                      </div>
                    ))
                  )}
                </div>

                <form
                  onSubmit={handleSendInCallChat}
                  className="flex items-center gap-2 border-t border-outline-variant/40 p-3"
                >
                  <input
                    type="text"
                    translate="no"
                    value={chatDraft}
                    onChange={(e) => setChatDraft(e.target.value)}
                    placeholder="Send message to call..."
                    className="notranslate min-w-0 flex-1 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!chatDraft.trim() || sendingChat}
                    className="flex h-8 w-8 items-center justify-center rounded-xl bg-stitch-primary text-on-primary disabled:opacity-50"
                    aria-label="Send in-call message"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                </form>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Bottom Floating Pill Controls Dock */}
      <footer className="relative flex shrink-0 justify-center px-3 pb-[calc(1rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] pt-2">
        {/* Speaker & Audio Output Popover */}
        {showSpeakerMenu && (
          <div className="absolute bottom-full mb-2 left-1/2 z-40 max-h-[70dvh] w-[min(92vw,340px)] -translate-x-1/2 overflow-y-auto rounded-2xl border border-outline-variant/60 bg-surface-container-high p-4 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Volume2 className="h-4 w-4 text-stitch-primary" />
                <span className="text-xs font-semibold text-on-surface">
                  Speaker &amp; Audio Output
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowSpeakerMenu(false)}
                className="rounded p-1 text-on-surface-variant hover:bg-surface-container-highest"
                aria-label="Close speaker menu"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleSelectSpeakerMode("loudspeaker")}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 font-semibold transition ${
                    speakerMode === "loudspeaker" && !speakerMuted
                      ? "border-stitch-primary bg-primary-container text-on-primary-container"
                      : "border-outline-variant/60 bg-surface-container text-on-surface hover:bg-surface-container-highest"
                  }`}
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  <span>Loudspeaker</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectSpeakerMode("earpiece")}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 font-semibold transition ${
                    speakerMode === "earpiece" && !speakerMuted
                      ? "border-stitch-primary bg-primary-container text-on-primary-container"
                      : "border-outline-variant/60 bg-surface-container text-on-surface hover:bg-surface-container-highest"
                  }`}
                >
                  <Volume1 className="h-3.5 w-3.5" />
                  <span>Earpiece (Small)</span>
                </button>
              </div>

              {speakerNotice && (
                <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-snug text-on-surface">
                  {speakerNotice}
                </p>
              )}

              <div>
                <div className="mb-1 flex items-center justify-between text-on-surface-variant">
                  <span>Speaker Volume</span>
                  <span className="tabular-nums font-semibold text-on-surface">
                    {speakerMuted ? "Muted" : `${Math.round(speakerVolume * 100)}%`}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSpeakerMuted((m) => !m)}
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition ${
                      speakerMuted
                        ? "border-error/40 bg-error-container text-on-error-container"
                        : "border-outline-variant/60 bg-surface-container text-on-surface"
                    }`}
                    title={speakerMuted ? "Unmute speaker" : "Mute speaker"}
                  >
                    {speakerMuted ? (
                      <VolumeX className="h-3.5 w-3.5" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={speakerMuted ? 0 : Math.round(speakerVolume * 100)}
                    onChange={(e) => {
                      const next = clampSpeakerVolume(Number(e.target.value) / 100);
                      setSpeakerVolume(next);
                      if (next > 0 && speakerMuted) setSpeakerMuted(false);
                    }}
                    className="h-1.5 flex-1 cursor-pointer accent-stitch-primary"
                    aria-label="Speaker volume"
                  />
                </div>
              </div>

              <div>
                <p className="mb-1.5 text-on-surface-variant">Output Devices</p>
                <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
                  <button
                    type="button"
                    onClick={() => handleSelectOutputDevice(null)}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                      selectedOutputId === ""
                        ? "bg-primary-container/70 text-on-primary-container"
                        : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Volume2 className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate font-medium">System Default Speaker</span>
                    </span>
                    {selectedOutputId === "" && <Check className="h-3.5 w-3.5 shrink-0" />}
                  </button>
                  {audioOutputDevices.map((dev) => {
                    const RouteIcon =
                      dev.route === "bluetooth"
                        ? Bluetooth
                        : dev.route === "headphones"
                          ? Headphones
                          : dev.route === "earpiece"
                            ? Volume1
                            : Volume2;
                    return (
                      <button
                        key={dev.deviceId}
                        type="button"
                        onClick={() => handleSelectOutputDevice(dev)}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                          selectedOutputId === dev.deviceId
                            ? "bg-primary-container/70 text-on-primary-container"
                            : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <RouteIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate font-medium">{dev.label}</span>
                        </span>
                        {selectedOutputId === dev.deviceId && (
                          <Check className="h-3.5 w-3.5 shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {supportsSelectAudioOutput() && (
                <button
                  type="button"
                  onClick={() => void handlePickSystemSpeaker()}
                  className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 font-medium text-on-surface transition hover:bg-surface-container-highest"
                >
                  Choose System Speaker...
                </button>
              )}
            </div>
          </div>
        )}

        {/* Device Settings Popover */}
        {showDeviceMenu && (
          <div className="absolute bottom-full mb-2 left-1/2 z-40 max-h-[70dvh] overflow-y-auto w-[min(92vw,320px)] -translate-x-1/2 rounded-2xl border border-outline-variant/60 bg-surface-container-high p-4 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-semibold text-on-surface">Audio & Video Devices</span>
              <button
                type="button"
                onClick={() => setShowDeviceMenu(false)}
                className="rounded p-1 text-on-surface-variant hover:bg-surface-container-highest"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-on-surface-variant">Microphone</label>
                <select
                  value={selectedAudioId}
                  onChange={(e) => {
                    setSelectedAudioId(e.target.value);
                    void switchAudioDevice(e.target.value);
                  }}
                  className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-2 text-on-surface"
                >
                  <option value="">System default microphone</option>
                  {audioDevices.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || `Microphone ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-on-surface-variant">Speaker / Output</label>
                <select
                  value={selectedOutputId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const found = audioOutputDevices.find((d) => d.deviceId === nextId) || null;
                    handleSelectOutputDevice(found);
                  }}
                  className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-2 text-on-surface"
                >
                  <option value="">System default speaker</option>
                  {audioOutputDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-on-surface-variant">Camera</label>
                <select
                  value={selectedVideoId}
                  onChange={(e) => {
                    setSelectedVideoId(e.target.value);
                    void switchVideoDevice(e.target.value);
                  }}
                  className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-2 text-on-surface"
                >
                  <option value="">System default camera</option>
                  {videoDevices.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || `Camera ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}

        {/* Reaction Picker Popover */}
        {showEmojiPicker && (
          <div className="absolute bottom-full mb-2 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1 rounded-full border border-outline-variant/60 bg-surface-container-high px-3 py-1.5 shadow-2xl">
            {CALL_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => {
                  void sendCallReaction(emoji);
                  setShowEmojiPicker(false);
                }}
                className="rounded-full p-1.5 text-lg transition hover:scale-125 hover:bg-surface-container-highest"
              >
                {emoji}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-center gap-1.5 rounded-3xl border border-outline-variant/60 bg-surface-container-high/95 px-2.5 py-2 shadow-2xl backdrop-blur-xl sm:gap-2 sm:rounded-full sm:px-3">
          <button
            type="button"
            onClick={() => void toggleAudio()}
            className={`flex h-11 items-center justify-center gap-2 rounded-full px-3.5 text-xs font-semibold transition ${
              localMedia.audioEnabled
                ? "bg-surface-container text-on-surface hover:bg-surface-container-highest"
                : "bg-error text-on-error"
            }`}
            title={localMedia.audioEnabled ? "Mute microphone" : "Unmute microphone"}
            aria-label={localMedia.audioEnabled ? "Mute microphone" : "Unmute microphone"}
          >
            {localMedia.audioEnabled ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
            <span className="hidden md:inline">{localMedia.audioEnabled ? "Mute" : "Unmute"}</span>
          </button>

          <button
            type="button"
            onClick={() => void toggleVideo()}
            className={`flex h-11 items-center justify-center gap-2 rounded-full px-3.5 text-xs font-semibold transition ${
              localMedia.videoEnabled
                ? "bg-surface-container text-on-surface hover:bg-surface-container-highest"
                : "bg-error text-on-error"
            }`}
            title={localMedia.videoEnabled ? "Turn camera off" : "Turn camera on"}
            aria-label={localMedia.videoEnabled ? "Turn camera off" : "Turn camera on"}
          >
            {localMedia.videoEnabled ? (
              <Video className="h-4 w-4" />
            ) : (
              <VideoOff className="h-4 w-4" />
            )}
            <span className="hidden md:inline">
              {localMedia.videoEnabled ? "Video On" : "Video Off"}
            </span>
          </button>

          <div className="inline-flex h-11 items-center overflow-hidden rounded-full border border-outline-variant/50 bg-surface-container">
            <button
              type="button"
              onClick={() =>
                handleSelectSpeakerMode(
                  speakerMode === "earpiece" ? "loudspeaker" : "earpiece"
                )
              }
              className={`flex h-full items-center justify-center gap-2 px-3 text-xs font-semibold transition ${
                speakerMuted
                  ? "bg-error text-on-error"
                  : speakerMode === "earpiece"
                    ? "bg-primary-container text-on-primary-container"
                    : "text-on-surface hover:bg-surface-container-highest"
              }`}
              title={
                speakerMode === "earpiece"
                  ? "Switch to Loudspeaker"
                  : "Switch to Earpiece (small ear speaker)"
              }
              aria-label="Toggle earpiece or loudspeaker"
            >
              {speakerMuted ? (
                <VolumeX className="h-4 w-4" />
              ) : selectedOutputDevice?.route === "bluetooth" ? (
                <Bluetooth className="h-4 w-4" />
              ) : selectedOutputDevice?.route === "headphones" ? (
                <Headphones className="h-4 w-4" />
              ) : speakerMode === "earpiece" ? (
                <Volume1 className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
              <span className="hidden md:inline">
                {speakerMuted
                  ? "Muted"
                  : selectedOutputDevice?.route === "bluetooth"
                    ? "Bluetooth"
                    : selectedOutputDevice?.route === "headphones"
                      ? "Headset"
                      : speakerMode === "earpiece"
                        ? "Earpiece"
                        : "Speaker"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowSpeakerMenu((v) => !v);
                setShowDeviceMenu(false);
                setShowEmojiPicker(false);
              }}
              className={`flex h-full items-center justify-center border-l border-outline-variant/50 px-2 transition ${
                showSpeakerMenu
                  ? "bg-stitch-primary text-on-primary"
                  : "text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
              }`}
              title="Select call speaker output (Loudspeaker, Earpiece, Bluetooth)"
              aria-label="Speaker & audio output"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => void toggleScreenShare()}
            className={`flex h-11 items-center justify-center gap-2 rounded-full px-3.5 text-xs font-semibold transition ${
              localMedia.screenSharing
                ? "bg-stitch-primary text-on-primary"
                : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
            }`}
            title={localMedia.screenSharing ? "Stop sharing screen" : "Share your screen"}
            aria-label={localMedia.screenSharing ? "Stop sharing screen" : "Share your screen"}
          >
            <MonitorUp className="h-4 w-4" />
            <span className="hidden md:inline">
              {localMedia.screenSharing ? "Stop Share" : "Share"}
            </span>
          </button>

          {isProfessionalMode && (
            <button
              type="button"
              onClick={() => void toggleHandRaise()}
              className={`flex h-11 w-11 items-center justify-center rounded-full text-xs font-semibold transition ${
                localMedia.handRaised
                  ? "bg-amber-500 text-slate-950"
                  : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
              }`}
              title="Raise or lower hand"
              aria-label="Raise or lower hand"
            >
              <Hand className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setShowEmojiPicker((v) => !v);
              setShowDeviceMenu(false);
              setShowSpeakerMenu(false);
            }}
            className={`flex h-11 w-11 items-center justify-center rounded-full transition ${
              showEmojiPicker
                ? "bg-stitch-primary text-on-primary"
                : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
            }`}
            title="Send reaction"
            aria-label="Send call reaction"
          >
            <Smile className="h-4 w-4" />
          </button>

          {isProfessionalMode && (
            <>
              <button
                type="button"
                onClick={() =>
                  setDrawerTab((t) => (t === "participants" ? "closed" : "participants"))
                }
                className={`flex h-11 items-center justify-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition ${
                  drawerTab === "participants"
                    ? "bg-stitch-primary text-on-primary"
                    : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
                }`}
                title="Participants"
                aria-label="Toggle participants"
              >
                <Users className="h-4 w-4" />
                <span>{participantsList.length}</span>
              </button>

              <button
                type="button"
                onClick={() => setDrawerTab((t) => (t === "notes" ? "closed" : "notes"))}
                className={`flex h-11 w-11 items-center justify-center rounded-full transition ${
                  drawerTab === "notes"
                    ? "bg-stitch-primary text-on-primary"
                    : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
                }`}
                title="Meeting Notes & Agenda"
                aria-label="Meeting Notes"
              >
                <FileText className="h-4 w-4" />
              </button>

              {activeCall.conversationId && (
                <button
                  type="button"
                  onClick={() => setDrawerTab((t) => (t === "chat" ? "closed" : "chat"))}
                  className={`flex h-11 w-11 items-center justify-center rounded-full transition ${
                    drawerTab === "chat"
                      ? "bg-stitch-primary text-on-primary"
                      : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
                  }`}
                  title="In-call chat"
                  aria-label="In-call chat"
                >
                  <MessageSquare className="h-4 w-4" />
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={() => {
              setShowDeviceMenu((v) => !v);
              setShowSpeakerMenu(false);
              setShowEmojiPicker(false);
            }}
            className={`flex h-11 w-11 items-center justify-center rounded-full transition ${
              showDeviceMenu
                ? "bg-stitch-primary text-on-primary"
                : "bg-surface-container text-on-surface hover:bg-surface-container-highest"
            }`}
            title="Microphone & camera settings"
            aria-label="Device settings"
          >
            <Settings2 className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => void leaveActiveCall()}
            className="flex h-11 items-center justify-center gap-2 rounded-full bg-error px-5 text-xs font-semibold text-on-error shadow-sm transition hover:opacity-90"
            title={activeCall.isGroup ? "Leave this group call" : "End call"}
          >
            <PhoneOff className="h-4 w-4" />
            <span>{activeCall.isGroup ? "Leave" : "End Call"}</span>
          </button>

          {isProfessionalMode && isHost && activeCall.isGroup && participantsList.length > 1 && (
            <button
              type="button"
              onClick={() => void endActiveCallForEveryone()}
              className="inline-flex h-11 items-center rounded-full border border-error/50 bg-error-container px-3.5 text-xs font-semibold text-on-error-container transition hover:opacity-90"
              title="End call for everyone"
            >
              End for All
            </button>
          )}
        </div>
      </footer>
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(stageMarkup, document.body);
  }
  return stageMarkup;
}

export function CallStageModal() {
  const { activeCall } = useComm();
  if (!activeCall) return null;
  return <CallStageModalInner key={activeCall.callId} activeCall={activeCall} />;
}
