"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  ActiveCallDTO,
  AiIncidentCallDTO,
  CallParticipantMediaState,
  CallReactionBurst,
  CommRealtimeEvent,
  CommSettingsDTO,
} from "@/lib/comm/types";
import {
  fetchIceServers,
  getFreeIceServers,
  WebRTCMeshManager,
} from "@/lib/comm/webrtc-engine";
import { commRingtone } from "@/lib/comm/ringtone";
import {
  normalizeActiveCall,
  normalizeCallParticipantMedia,
} from "@/lib/comm/call-normalize";
import {
  broadcastCrossTabCallControl,
  subscribeToCommEvents,
} from "@/lib/notifications/notification-events";
import {
  dispatchClientNotification,
  getEffectiveNotificationPermission,
  isNativeManageoApp,
  requestEffectiveNotificationPermission,
} from "@/lib/notifications/dispatch-client-notification";

export interface CommCurrentUser {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
}

export interface IncomingMessageToastItem {
  id: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  senderAvatarUrl?: string;
  preview: string;
  createdAt: string;
}

export interface ChatHeadPeer {
  conversationId: string;
  senderId: string;
  senderName: string;
  senderAvatarUrl?: string;
  preview: string;
  createdAt: string;
}

interface QueuedRtcSignal {
  fromUserId: string;
  signalType: "offer" | "answer" | "ice";
  payload: unknown;
  receivedAt: number;
}

interface CommContextValue {
  currentUser: CommCurrentUser;
  incomingCall: ActiveCallDTO | null;
  activeCall: ActiveCallDTO | null;
  isMinimized: boolean;
  setIsMinimized: (value: boolean) => void;
  isJoiningCall: boolean;
  localStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  peerConnectionStates: Record<string, RTCPeerConnectionState>;
  callConnectedAt: number | null;
  localMedia: CallParticipantMediaState;
  callError: string | null;
  clearCallError: () => void;
  reactions: CallReactionBurst[];
  presenceOverrides: Record<string, boolean>;
  unreadMessagesCount: number;
  setUnreadMessagesCount: React.Dispatch<React.SetStateAction<number>>;
  incomingMessageToasts: IncomingMessageToastItem[];
  dismissMessageToast: (id: string) => void;
  pinMessageToast: (id: string) => void;
  setActiveConversationId: (id: string | null) => void;
  chatHeadPeer: ChatHeadPeer | null;
  dismissChatHead: () => void;
  autoPopChatHeadEnabled: boolean;
  setAutoPopChatHeadEnabled: (enabled: boolean) => void;
  floatingChatEnabled: boolean;
  setFloatingChatEnabled: (enabled: boolean) => void;
  floatingChatPosition: "right" | "left";
  setFloatingChatPosition: (pos: "right" | "left") => void;
  floatingChatHideOnMobile: boolean;
  setFloatingChatHideOnMobile: (hide: boolean) => void;
  miniChatOpen: boolean;
  miniChatConversationId: string | null;
  openMiniChat: (conversationId?: string | null) => void;
  closeMiniChat: () => void;
  browserNotificationPermission: NotificationPermission | "unsupported";
  requestBrowserNotificationPermission: () => Promise<NotificationPermission | "unsupported">;
  commSettings: CommSettingsDTO;
  updateCommSettings: (patch: Partial<CommSettingsDTO>) => Promise<void>;
  setCommSettingsLocal: (next: CommSettingsDTO) => void;
  activeIncidentCall: AiIncidentCallDTO | null;
  acknowledgeIncident: (incidentId: string) => Promise<void>;
  resolveIncident: (incidentId: string) => Promise<void>;
  dismissIncidentCall: () => void;
  refreshUnreadCount: () => Promise<void>;
  startConversationCall: (
    conversationId: string,
    mode: "audio" | "video",
    options?: {
      callCategory?: "direct" | "professional";
      agenda?: string;
      workspaceId?: string;
      title?: string;
    }
  ) => Promise<ActiveCallDTO | null>;
  startInstantMeet: (options?: {
    title?: string;
    agenda?: string;
    callCategory?: "direct" | "professional";
    workspaceId?: string;
    mode?: "audio" | "video";
    invitedUserIds?: string[];
    isLocked?: boolean;
  }) => Promise<ActiveCallDTO | null>;
  createMeetLinkOnly: (options?: {
    title?: string;
    agenda?: string;
    callCategory?: "direct" | "professional";
    workspaceId?: string;
    mode?: "audio" | "video";
    isLocked?: boolean;
    conversationId?: string;
  }) => Promise<{ call: ActiveCallDTO; meetPath: string } | null>;
  toggleRoomLock: () => Promise<void>;
  kickParticipant: (targetUserId: string) => Promise<void>;
  muteAllParticipants: () => Promise<void>;
  joinCallRoomById: (
    callIdOrCode: string,
    options?: {
      audioEnabled?: boolean;
      videoEnabled?: boolean;
      audioDeviceId?: string;
      videoDeviceId?: string;
    }
  ) => Promise<ActiveCallDTO | null>;
  acceptIncomingCall: (modeOverride?: "audio" | "video") => Promise<void>;
  declineIncomingCall: () => Promise<void>;
  leaveActiveCall: () => Promise<void>;
  endActiveCallForEveryone: () => Promise<void>;
  toggleAudio: () => Promise<void>;
  toggleVideo: () => Promise<void>;
  toggleScreenShare: () => Promise<void>;
  toggleHandRaise: () => Promise<void>;
  sendCallReaction: (emoji: string) => Promise<void>;
  switchAudioDevice: (deviceId: string) => Promise<void>;
  switchVideoDevice: (deviceId: string) => Promise<void>;
}

const CommContext = createContext<CommContextValue | null>(null);

const DEFAULT_MEDIA: CallParticipantMediaState = {
  audioEnabled: true,
  videoEnabled: false,
  screenSharing: false,
  handRaised: false,
};

export function CommProvider({
  currentUser,
  children,
}: {
  currentUser: CommCurrentUser;
  children: React.ReactNode;
}) {
  const [incomingCall, setIncomingCall] = useState<ActiveCallDTO | null>(null);
  const [activeCall, setActiveCall] = useState<ActiveCallDTO | null>(null);
  const [isMinimized, setIsMinimized] = useState(false);
  const [isJoiningCall, setIsJoiningCall] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [peerConnectionStates, setPeerConnectionStates] = useState<
    Record<string, RTCPeerConnectionState>
  >({});
  const [callConnectedAt, setCallConnectedAt] = useState<number | null>(null);
  const [localMedia, setLocalMedia] = useState<CallParticipantMediaState>(DEFAULT_MEDIA);
  const [callError, setCallError] = useState<string | null>(null);
  const [reactions, setReactions] = useState<CallReactionBurst[]>([]);
  const [presenceOverrides, setPresenceOverrides] = useState<Record<string, boolean>>({});
  const [unreadMessagesCount, setUnreadMessagesCount] = useState(0);
  const [incomingMessageToasts, setIncomingMessageToasts] = useState<
    IncomingMessageToastItem[]
  >([]);
  const [miniChatOpen, setMiniChatOpen] = useState(false);
  const [miniChatConversationId, setMiniChatConversationId] = useState<string | null>(
    null
  );
  const [chatHeadPeer, setChatHeadPeer] = useState<ChatHeadPeer | null>(null);
  const [autoPopChatHeadEnabled, setAutoPopChatHeadEnabledState] = useState<boolean>(true);
  const autoPopChatHeadRef = useRef(true);
  const [floatingChatEnabled, setFloatingChatEnabledState] = useState<boolean>(true);
  const floatingChatEnabledRef = useRef(true);
  const [floatingChatPosition, setFloatingChatPositionState] = useState<"right" | "left">("right");
  const [floatingChatHideOnMobile, setFloatingChatHideOnMobileState] = useState<boolean>(false);

  const FLOATING_CHAT_PREFS_KEY = "manageo_floating_chat_prefs_v1";

  const persistFloatingPrefs = useCallback(
    (patch: {
      enabled?: boolean;
      position?: "right" | "left";
      hideOnMobile?: boolean;
    }) => {
      if (typeof window === "undefined") return;
      try {
        const curRaw = window.localStorage.getItem(FLOATING_CHAT_PREFS_KEY);
        const cur = curRaw ? (JSON.parse(curRaw) as Record<string, unknown>) : {};
        const next = {
          enabled: patch.enabled ?? cur.enabled ?? true,
          position: patch.position ?? cur.position ?? "right",
          hideOnMobile: patch.hideOnMobile ?? cur.hideOnMobile ?? false,
        };
        window.localStorage.setItem(FLOATING_CHAT_PREFS_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
    },
    []
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const applyFromStorage = () => {
      try {
        const savedAuto = window.localStorage.getItem("manageo_chat_head_autopop") !== "0";
        autoPopChatHeadRef.current = savedAuto;
        const rawPrefs = window.localStorage.getItem(FLOATING_CHAT_PREFS_KEY);
        const parsed = rawPrefs
          ? (JSON.parse(rawPrefs) as {
              enabled?: boolean;
              position?: string;
              hideOnMobile?: boolean;
            })
          : {};
        const nextEnabled = parsed.enabled !== undefined ? Boolean(parsed.enabled) : true;
        const nextPos = parsed.position === "left" ? "left" : "right";
        const nextHideMob = Boolean(parsed.hideOnMobile);
        floatingChatEnabledRef.current = nextEnabled;
        setAutoPopChatHeadEnabledState(savedAuto);
        setFloatingChatEnabledState(nextEnabled);
        setFloatingChatPositionState(nextPos);
        setFloatingChatHideOnMobileState(nextHideMob);
        if (!nextEnabled) {
          setMiniChatOpen(false);
          setChatHeadPeer(null);
        }
      } catch {
        // Ignore storage access errors
      }
    };
    const timer = window.setTimeout(applyFromStorage, 0);
    const onStorage = (ev: StorageEvent) => {
      if (
        ev.key === FLOATING_CHAT_PREFS_KEY ||
        ev.key === "manageo_chat_head_autopop"
      ) {
        applyFromStorage();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  const [browserNotificationPermission, setBrowserNotificationPermission] = useState<
    NotificationPermission | "unsupported"
  >(() => getEffectiveNotificationPermission());

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncPerm = () => {
      setBrowserNotificationPermission(getEffectiveNotificationPermission());
    };
    const timer = window.setTimeout(syncPerm, 0);
    window.addEventListener("manageo-native-perm-change", syncPerm);
    window.addEventListener("focus", syncPerm);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("manageo-native-perm-change", syncPerm);
      window.removeEventListener("focus", syncPerm);
    };
  }, []);
  const [commSettings, setCommSettings] = useState<CommSettingsDTO>(() =>
    commRingtone.getConfig()
  );
  const [activeIncidentCall, setActiveIncidentCall] =
    useState<AiIncidentCallDTO | null>(null);

  const rtcRef = useRef<WebRTCMeshManager | null>(null);
  const activeCallRef = useRef<ActiveCallDTO | null>(null);
  const incomingCallRef = useRef<ActiveCallDTO | null>(null);
  const activeIncidentRef = useRef<AiIncidentCallDTO | null>(null);
  const localMediaRef = useRef<CallParticipantMediaState>(DEFAULT_MEDIA);
  const joiningCallRef = useRef(false);
  const reportedConnectedCallIdRef = useRef<string | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const pendingSignalsRef = useRef<Map<string, QueuedRtcSignal[]>>(new Map());
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const activeOsCallNotificationsRef = useRef<Map<string, Notification>>(new Map());
  const iceServersRef = useRef<RTCIceServer[] | null>(null);

  const setActiveConversationId = useCallback((id: string | null) => {
    activeConversationIdRef.current = id;
  }, []);

  const openMiniChat = useCallback((conversationId?: string | null) => {
    setMiniChatOpen(true);
    if (conversationId !== undefined) {
      setMiniChatConversationId(conversationId);
      if (conversationId) {
        setChatHeadPeer((cur) =>
          cur && cur.conversationId === conversationId ? null : cur
        );
      }
    }
  }, []);

  const closeMiniChat = useCallback(() => {
    setMiniChatOpen(false);
  }, []);

  const dismissChatHead = useCallback(() => {
    setChatHeadPeer(null);
  }, []);

  const setAutoPopChatHeadEnabled = useCallback((enabled: boolean) => {
    autoPopChatHeadRef.current = enabled;
    setAutoPopChatHeadEnabledState(enabled);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem("manageo_chat_head_autopop", enabled ? "1" : "0");
      } catch {
        // Ignore storage quota errors
      }
    }
  }, []);

  const setFloatingChatEnabled = useCallback(
    (enabled: boolean) => {
      floatingChatEnabledRef.current = enabled;
      setFloatingChatEnabledState(enabled);
      if (!enabled) {
        setMiniChatOpen(false);
        setChatHeadPeer(null);
      }
      persistFloatingPrefs({ enabled });
    },
    [persistFloatingPrefs]
  );

  const setFloatingChatPosition = useCallback(
    (pos: "right" | "left") => {
      setFloatingChatPositionState(pos);
      persistFloatingPrefs({ position: pos });
    },
    [persistFloatingPrefs]
  );

  const setFloatingChatHideOnMobile = useCallback(
    (hide: boolean) => {
      setFloatingChatHideOnMobileState(hide);
      persistFloatingPrefs({ hideOnMobile: hide });
    },
    [persistFloatingPrefs]
  );

  const dismissMessageToast = useCallback((id: string) => {
    const existingTimer = toastTimersRef.current.get(id);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      toastTimersRef.current.delete(id);
    }
    setIncomingMessageToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pinMessageToast = useCallback((id: string) => {
    const existingTimer = toastTimersRef.current.get(id);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      toastTimersRef.current.delete(id);
    }
  }, []);

  const requestBrowserNotificationPermission = useCallback(async (): Promise<
    NotificationPermission | "unsupported"
  > => {
    const perm = await requestEffectiveNotificationPermission();
    setBrowserNotificationPermission(perm);
    return perm;
  }, []);

  const closeOsCallNotification = useCallback((callId: string) => {
    const existing = activeOsCallNotificationsRef.current.get(callId);
    if (existing) {
      try {
        existing.close();
      } catch {
        // Ignore already closed notification
      }
      activeOsCallNotificationsRef.current.delete(callId);
    }
    if (typeof navigator !== "undefined" && navigator.serviceWorker?.getRegistration) {
      void navigator.serviceWorker
        .getRegistration()
        .then((reg) => reg?.getNotifications({ tag: `manageo-call-${callId}` }))
        .then((notifs) => {
          notifs?.forEach((n) => {
            try {
              n.close();
            } catch {
              // Ignore
            }
          });
        })
        .catch(() => {});
    }
  }, []);

  const showOsNotification = useCallback(
    (
      title: string,
      options: NotificationOptions & { url?: string; conversationId?: string },
      callIdKey?: string
    ) => {
      if (getEffectiveNotificationPermission() !== "granted") {
        return;
      }
      const { url, body, tag, conversationId, requireInteraction, renotify, silent } =
        options as NotificationOptions & {
          url?: string;
          conversationId?: string;
          renotify?: boolean;
        };
      void dispatchClientNotification({
        title,
        body,
        url,
        tag,
        conversationId,
        channel: callIdKey ? "calls" : "messages",
        requireInteraction,
        renotify,
        silent: silent ?? undefined,
      });
    },
    []
  );

  const flushPendingSignals = useCallback(
    (callId: string, manager: WebRTCMeshManager) => {
      const queued = pendingSignalsRef.current.get(callId);
      if (!queued || queued.length === 0) return;
      pendingSignalsRef.current.delete(callId);

      const now = Date.now();
      const fresh = queued.filter((s) => now - s.receivedAt <= 20_000);
      // Apply SDP offers/answers before buffered ICE candidates
      fresh.sort((a, b) => {
        const aIsIce = a.signalType === "ice" ? 1 : 0;
        const bIsIce = b.signalType === "ice" ? 1 : 0;
        return aIsIce - bIsIce;
      });
      for (const sig of fresh) {
        void manager.handleIncomingSignal(sig.fromUserId, sig.signalType, sig.payload);
      }
    },
    []
  );

  useEffect(() => {
    activeCallRef.current = activeCall;
    incomingCallRef.current = incomingCall;
    activeIncidentRef.current = activeIncidentCall;
    localMediaRef.current = localMedia;
  }, [activeCall, incomingCall, activeIncidentCall, localMedia]);

  const clearCallError = useCallback(() => setCallError(null), []);

  const refreshUnreadCount = useCallback(async () => {
    try {
      const res = await fetch("/api/comm/conversations", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        conversations?: Array<{ unreadCount?: number }>;
      };
      const total = (data.conversations || []).reduce(
        (sum, c) => sum + (c.unreadCount || 0),
        0
      );
      setUnreadMessagesCount(total);
    } catch {
      // Ignore transient network errors
    }
  }, []);

  const syncServerMedia = useCallback(
    async (callId: string, nextMedia: CallParticipantMediaState) => {
      try {
        await fetch(`/api/comm/calls/${encodeURIComponent(callId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "media", media: nextMedia }),
        });
      } catch {
        // Non-critical
      }
    },
    []
  );

  const cleanupRtcResources = useCallback(() => {
    commRingtone.stopAllTones();
    if (rtcRef.current) {
      rtcRef.current.destroy();
      rtcRef.current = null;
    }
    setLocalStream(null);
    setLocalScreenStream(null);
    setRemoteStreams({});
    setPeerConnectionStates({});
    setCallConnectedAt(null);
    reportedConnectedCallIdRef.current = null;
    pendingSignalsRef.current.clear();
    setLocalMedia(DEFAULT_MEDIA);
    setIsMinimized(false);
    setReactions([]);
  }, []);

  const ensureIceServers = useCallback(async (): Promise<RTCIceServer[]> => {
    if (iceServersRef.current && iceServersRef.current.length > 0) {
      return iceServersRef.current;
    }
    const timeoutFallback = new Promise<RTCIceServer[]>((resolve) => {
      window.setTimeout(() => resolve(getFreeIceServers()), 650);
    });
    const servers = await Promise.race([fetchIceServers(), timeoutFallback]);
    if (servers.length > 0) {
      iceServersRef.current = servers;
    }
    return servers;
  }, []);

  const createRtcManager = useCallback(
    (callId: string, iceServers?: RTCIceServer[]) => {
      if (rtcRef.current) {
        rtcRef.current.destroy();
        rtcRef.current = null;
      }

      const manager = new WebRTCMeshManager(
        currentUser.id,
        {
          onSendSignal: async (targetUserId, signalType, payload) => {
          try {
            await fetch(`/api/comm/calls/${encodeURIComponent(callId)}/signal`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ targetUserId, signalType, payload }),
            });
          } catch (err) {
            console.warn("Signal send failed:", err);
          }
        },
        onLocalStreamChange: (stream) => {
          setLocalStream(stream);
        },
        onLocalScreenStreamChange: (stream) => {
          setLocalScreenStream(stream);
        },
        onRemoteStreamChange: (remoteUserId, stream) => {
          setRemoteStreams((prev) => {
            if (!stream) {
              if (!(remoteUserId in prev)) return prev;
              const copy = { ...prev };
              delete copy[remoteUserId];
              return copy;
            }
            return { ...prev, [remoteUserId]: stream };
          });
        },
        onPeerConnectionStateChange: (remoteUserId, state) => {
          setPeerConnectionStates((prev) => {
            if (state === "closed") {
              if (!(remoteUserId in prev)) return prev;
              const copy = { ...prev };
              delete copy[remoteUserId];
              return copy;
            }
            if (prev[remoteUserId] === state) return prev;
            return { ...prev, [remoteUserId]: state };
          });

          if (state === "connected" && activeCallRef.current?.callId === callId) {
            commRingtone.stopAllTones();
            setCallConnectedAt((prev) => prev ?? Date.now());
            if (reportedConnectedCallIdRef.current !== callId) {
              reportedConnectedCallIdRef.current = callId;
              void fetch(`/api/comm/calls/${encodeURIComponent(callId)}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "connected" }),
              })
                .then((res) => (res.ok ? res.json() : null))
                .then((data: { call?: ActiveCallDTO; connectedAt?: number } | null) => {
                  if (data?.call && activeCallRef.current?.callId === callId) {
                    setActiveCall(normalizeActiveCall(data.call));
                    if (typeof data.call.connectedAt === "number") {
                      setCallConnectedAt(data.call.connectedAt);
                    }
                  }
                })
                .catch(() => {});
            }
          }
        },
        onScreenShareStoppedByBrowser: () => {
          const updated: CallParticipantMediaState = {
            ...localMediaRef.current,
            screenSharing: false,
          };
          setLocalMedia(updated);
          void syncServerMedia(callId, updated);
        },
        onError: (msg) => {
          setCallError(msg);
        },
      },
      iceServers
      );

      rtcRef.current = manager;
      return manager;
    },
    [currentUser.id, syncServerMedia]
  );

  // Initial unread count & comm preferences sync + audio autoplay unlock
  useEffect(() => {
    if (typeof window !== "undefined") {
      const handleFirstGesture = () => {
        commRingtone.unlockAudio();
      };
      window.addEventListener("pointerdown", handleFirstGesture, { once: true, passive: true });
      window.addEventListener("keydown", handleFirstGesture, { once: true, passive: true });
    }
    let cancelled = false;
    void fetch("/api/comm/conversations", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { conversations?: Array<{ unreadCount?: number }> } | null) => {
        if (cancelled || !data?.conversations) return;
        const total = data.conversations.reduce(
          (sum, c) => sum + (c.unreadCount || 0),
          0
        );
        setUnreadMessagesCount(total);
      })
      .catch(() => {});

    void fetch("/api/comm/preferences", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { commSettings?: CommSettingsDTO } | null) => {
        if (cancelled || !data?.commSettings) return;
        const synced = commRingtone.setConfig(data.commSettings);
        setCommSettings(synced);
      })
      .catch(() => {});

    void fetchIceServers()
      .then((servers) => {
        if (!cancelled && servers.length > 0) {
          iceServersRef.current = servers;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  // Reconcile active call state & participants periodically so timer/state never stays stuck on Ringing
  const activeCallIdForPoll = activeCall?.callId ?? null;
  const hasConnectedTimestampForPoll = callConnectedAt !== null;
  useEffect(() => {
    if (!activeCallIdForPoll) return;
    let cancelled = false;
    const pollIntervalMs = hasConnectedTimestampForPoll ? 10_000 : 2_500;

    const reconcile = async () => {
      try {
        const res = await fetch(
          `/api/comm/calls/${encodeURIComponent(activeCallIdForPoll)}`,
          { cache: "no-store" }
        );
        if (cancelled || activeCallRef.current?.callId !== activeCallIdForPoll) {
          return;
        }
        if (res.status === 404) {
          activeCallRef.current = null;
          setActiveCall(null);
          cleanupRtcResources();
          return;
        }
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as {
          call?: ActiveCallDTO | null;
        } | null;
        if (cancelled || activeCallRef.current?.callId !== activeCallIdForPoll) {
          return;
        }
        const serverCall = data?.call;
        const serverStatus = serverCall ? String(serverCall.status) : "";
        if (
          !serverCall ||
          serverStatus === "ended" ||
          serverStatus === "missed" ||
          serverStatus === "declined"
        ) {
          activeCallRef.current = null;
          setActiveCall(null);
          cleanupRtcResources();
          return;
        }
        const safeCall = normalizeActiveCall(serverCall);
        activeCallRef.current = safeCall;
        setActiveCall(safeCall);
        if (
          safeCall.participants.length >= 2 ||
          safeCall.status === "active"
        ) {
          commRingtone.stopAllTones();
        }
        if (typeof safeCall.connectedAt === "number") {
          setCallConnectedAt((prev) => prev ?? safeCall.connectedAt!);
        }
        rtcRef.current?.syncPeers(safeCall.participants.map((p) => p.userId));
      } catch {
        // Ignore transient network errors
      }
    };

    const interval = window.setInterval(() => {
      void reconcile();
    }, pollIntervalMs);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [activeCallIdForPoll, hasConnectedTimestampForPoll, cleanupRtcResources]);

  // Periodically prune expired call reaction bursts (> 4.5s)
  useEffect(() => {
    if (reactions.length === 0) return;
    const timer = window.setTimeout(() => {
      const cutoff = Date.now() - 4200;
      setReactions((prev) => prev.filter((r) => r.timestamp > cutoff));
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [reactions]);

  // Subscribe to singleton SSE comm channel
  useEffect(() => {
    const unsubscribe = subscribeToCommEvents((ev: CommRealtimeEvent) => {
      switch (ev.type) {
        case "presence:update": {
          if (ev.userId === "__self_reconnected__") {
            void refreshUnreadCount();
            void fetch("/api/comm/calls", { cache: "no-store" })
              .then((res) => (res.ok ? res.json() : null))
              .then((data: { activeCalls?: ActiveCallDTO[] } | null) => {
                if (!data?.activeCalls || activeCallRef.current || incomingCallRef.current) {
                  return;
                }
                const ringing = data.activeCalls.find(
                  (c) =>
                    c.status === "ringing" &&
                    c.hostId !== currentUser.id &&
                    c.invitedUserIds.includes(currentUser.id)
                );
                if (ringing) {
                  setIncomingCall(normalizeActiveCall(ringing));
                  commRingtone.startIncomingRingtone();
                }
              })
              .catch(() => {});
            break;
          }
          setPresenceOverrides((prev) => ({ ...prev, [ev.userId]: ev.online }));
          break;
        }
        case "chat:message": {
          if (ev.message.senderId !== currentUser.id) {
            setUnreadMessagesCount((prev) => prev + 1);
            const isTabHidden =
              typeof document !== "undefined" ? document.hidden : false;
            const isWindowBlurred =
              typeof document !== "undefined" && typeof document.hasFocus === "function"
                ? !document.hasFocus()
                : false;
            const isViewingThisThread =
              !isTabHidden && activeConversationIdRef.current === ev.conversationId;

            if (!isViewingThisThread) {
              if (!activeCallRef.current) {
                commRingtone.playMessageChime();
              }
              const previewText =
                ev.message.content ||
                (ev.message.viewOnce
                  ? "Sent a view-once photo"
                  : ev.message.attachments?.length
                    ? "Sent an attachment"
                    : "New message");

              const toastItem: IncomingMessageToastItem = {
                id: ev.message.id,
                conversationId: ev.conversationId,
                senderId: ev.message.senderId,
                senderName: ev.message.senderName,
                senderAvatarUrl: ev.message.senderAvatarUrl,
                preview: previewText,
                createdAt: ev.message.createdAt,
              };
              setIncomingMessageToasts((prev) => {
                const withoutDup = prev.filter((t) => t.id !== toastItem.id);
                return [toastItem, ...withoutDup].slice(0, 3);
              });
              if (floatingChatEnabledRef.current && autoPopChatHeadRef.current) {
                setChatHeadPeer({
                  conversationId: ev.conversationId,
                  senderId: ev.message.senderId,
                  senderName: ev.message.senderName,
                  senderAvatarUrl: ev.message.senderAvatarUrl,
                  preview: previewText,
                  createdAt: ev.message.createdAt,
                });
              }
              const prevTimer = toastTimersRef.current.get(toastItem.id);
              if (prevTimer !== undefined) {
                window.clearTimeout(prevTimer);
              }
              const timerId = window.setTimeout(() => {
                toastTimersRef.current.delete(toastItem.id);
                setIncomingMessageToasts((prev) =>
                  prev.filter((t) => t.id !== toastItem.id)
                );
              }, 10000);
              toastTimersRef.current.set(toastItem.id, timerId);

              if (isTabHidden || isWindowBlurred || isNativeManageoApp()) {
                showOsNotification(ev.message.senderName, {
                  body: previewText,
                  tag: `manageo-msg-${ev.conversationId}`,
                  conversationId: ev.conversationId,
                  url: `/dashboard/messages?chat=${encodeURIComponent(ev.conversationId)}`,
                });
              }
            }
          }
          break;
        }
        case "chat:read": {
          if (ev.userId === currentUser.id) {
            void refreshUnreadCount();
          }
          break;
        }
        case "call:incoming": {
          const curActive = activeCallRef.current;
          if (curActive && curActive.callId === ev.call.callId) break;
          if (ev.call.hostId === currentUser.id) break;
          // Ignore incoming ring if already in another active call
          if (curActive) break;
          setIncomingCall(normalizeActiveCall(ev.call));
          commRingtone.startIncomingRingtone();
          if (
            typeof document !== "undefined" &&
            (document.hidden ||
              (typeof document.hasFocus === "function" && !document.hasFocus()))
          ) {
            showOsNotification(
              `Incoming ${ev.call.mode === "video" ? "Video" : "Voice"} Call`,
              {
                body: `${ev.call.hostName} is calling you on Manageo`,
                tag: `manageo-call-${ev.call.callId}`,
                requireInteraction: true,
                url: "/dashboard/messages",
              },
              ev.call.callId
            );
          }
          break;
        }
        case "call:accepted": {
          closeOsCallNotification(ev.callId);
          if (incomingCallRef.current?.callId === ev.callId) {
            // Accepted from another tab or accepted by host's view
            setIncomingCall(null);
            if (!activeCallRef.current || activeCallRef.current.callId !== ev.callId) {
              commRingtone.stopAllTones();
            }
          }
          if (activeCallRef.current?.callId === ev.callId) {
            commRingtone.stopAllTones();
            setActiveCall(normalizeActiveCall(ev.call));
            if (typeof ev.call.connectedAt === "number") {
              setCallConnectedAt((prev) => prev ?? ev.call.connectedAt!);
            }
            rtcRef.current?.syncPeers(
              (ev.call.participants || []).map((p) => p.userId)
            );
          }
          break;
        }
        case "call:connected": {
          if (activeCallRef.current?.callId === ev.callId) {
            commRingtone.stopAllTones();
            setActiveCall(normalizeActiveCall(ev.call));
            setCallConnectedAt((prev) => prev ?? ev.connectedAt);
          }
          break;
        }
        case "call:declined": {
          closeOsCallNotification(ev.callId);
          if (incomingCallRef.current?.callId === ev.callId) {
            setIncomingCall(null);
            commRingtone.stopAllTones();
          }
          if (activeCallRef.current?.callId === ev.callId && ev.ended) {
            setCallError("Call was declined.");
            setActiveCall(null);
            cleanupRtcResources();
          }
          break;
        }
        case "call:participant_joined": {
          if (activeCallRef.current?.callId === ev.callId) {
            commRingtone.stopAllTones();
            const safeCall = normalizeActiveCall(ev.call);
            setActiveCall(safeCall);
            if (typeof safeCall.connectedAt === "number") {
              setCallConnectedAt((prev) => prev ?? safeCall.connectedAt!);
            }
            rtcRef.current?.syncPeers(safeCall.participants.map((p) => p.userId));
          }
          break;
        }
        case "call:participant_left": {
          if (activeCallRef.current?.callId === ev.callId) {
            const safeCall = normalizeActiveCall(ev.call);
            setActiveCall(safeCall);
            rtcRef.current?.syncPeers(safeCall.participants.map((p) => p.userId));
          }
          break;
        }
        case "call:media_updated": {
          if (activeCallRef.current?.callId === ev.callId) {
            setActiveCall((prev) =>
              prev && prev.callId === ev.callId
                ? {
                    ...prev,
                    participants: (prev.participants || []).map((p) =>
                      p.userId === ev.userId
                        ? {
                            ...p,
                            media: {
                              ...normalizeCallParticipantMedia(p),
                              ...(ev.media || {}),
                            },
                          }
                        : p
                    ),
                  }
                : prev
            );
          }
          break;
        }
        case "call:reaction": {
          if (activeCallRef.current?.callId === ev.callId) {
            setReactions((prev) => [...prev.slice(-14), ev.reaction]);
          }
          break;
        }
        case "call:ended": {
          closeOsCallNotification(ev.callId);
          if (incomingCallRef.current?.callId === ev.callId) {
            incomingCallRef.current = null;
            setIncomingCall(null);
            commRingtone.stopAllTones();
          }
          if (activeCallRef.current?.callId === ev.callId) {
            if (ev.reason === "declined") {
              setCallError("Call was declined.");
            } else if (ev.reason === "missed" || ev.reason === "timeout") {
              setCallError("No answer.");
            }
            activeCallRef.current = null;
            setActiveCall(null);
            cleanupRtcResources();
          }
          break;
        }
        case "call:force_mute": {
          if (
            activeCallRef.current?.callId === ev.callId &&
            ev.byUserId !== currentUser.id
          ) {
            void rtcRef.current?.toggleAudio(false);
            const mutedMedia: CallParticipantMediaState = {
              ...localMediaRef.current,
              audioEnabled: false,
            };
            localMediaRef.current = mutedMedia;
            setLocalMedia(mutedMedia);
            setCallError("The host muted all participants.");
            void syncServerMedia(ev.callId, mutedMedia);
          }
          break;
        }
        case "call:room_locked": {
          if (activeCallRef.current?.callId === ev.callId) {
            setActiveCall((prev) =>
              prev && prev.callId === ev.callId
                ? { ...prev, isLocked: ev.isLocked }
                : prev
            );
          }
          break;
        }
        case "call:kicked": {
          if (activeCallRef.current?.callId === ev.callId) {
            setCallError(ev.reason || "You were removed from the call by the host.");
            setActiveCall(null);
            cleanupRtcResources();
          }
          break;
        }
        case "ai:incident_call": {
          setActiveIncidentCall(ev.incident);
          commRingtone.startIncidentRingtone();
          break;
        }
        case "ai:incident_resolved": {
          if (activeIncidentRef.current?.incidentId === ev.incidentId) {
            setActiveIncidentCall(null);
            commRingtone.stopAllTones();
          }
          break;
        }
        case "rtc:signal": {
          if (ev.targetUserId === currentUser.id) {
            if (
              activeCallRef.current?.callId === ev.callId &&
              rtcRef.current
            ) {
              void rtcRef.current.handleIncomingSignal(
                ev.fromUserId,
                ev.signalType,
                ev.payload
              );
            } else {
              const now = Date.now();
              const existing = (pendingSignalsRef.current.get(ev.callId) || []).filter(
                (s) => now - s.receivedAt <= 20_000
              );
              existing.push({
                fromUserId: ev.fromUserId,
                signalType: ev.signalType,
                payload: ev.payload,
                receivedAt: now,
              });
              pendingSignalsRef.current.set(ev.callId, existing.slice(-40));
            }
          }
          break;
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [
    cleanupRtcResources,
    closeOsCallNotification,
    currentUser.id,
    refreshUnreadCount,
    showOsNotification,
    syncServerMedia,
  ]);

  // Guaranteed cleanup on tab close / unload / unmount
  useEffect(() => {
    const handleUnload = () => {
      const call = activeCallRef.current;
      if (call) {
        try {
          void fetch(`/api/comm/calls/${encodeURIComponent(call.callId)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "leave" }),
            keepalive: true,
          });
        } catch {
          // Ignore unload error
        }
      }
      commRingtone.stopAllTones();
      rtcRef.current?.destroy();
    };

    window.addEventListener("pagehide", handleUnload);
    window.addEventListener("beforeunload", handleUnload);
    return () => {
      window.removeEventListener("pagehide", handleUnload);
      window.removeEventListener("beforeunload", handleUnload);
      handleUnload();
    };
  }, []);

  const enterCallRoom = useCallback(
    async (
      call: ActiveCallDTO,
      options?: {
        audioEnabled?: boolean;
        videoEnabled?: boolean;
        audioDeviceId?: string;
        videoDeviceId?: string;
        playOutgoingTone?: boolean;
      }
    ) => {
      // Update refs and UI stage SYNCHRONOUSLY before awaiting hardware permissions so
      // 1-click join opens the stage immediately and incoming WebRTC offers never drop.
      setCallError(null);
      incomingCallRef.current = null;
      setIncomingCall(null);
      setIsMinimized(false);
      const safeCall = normalizeActiveCall(call);
      setCallConnectedAt(safeCall.connectedAt ?? null);
      activeCallRef.current = safeCall;
      setActiveCall(safeCall);

      const resolvedIceServers = await ensureIceServers();
      if (!activeCallRef.current || activeCallRef.current.callId !== call.callId) {
        return;
      }
      const manager = createRtcManager(call.callId, resolvedIceServers);
      const wantAudio = options?.audioEnabled ?? true;
      const wantVideo = options?.videoEnabled ?? call.mode === "video";

      const initialMedia: CallParticipantMediaState = {
        audioEnabled: wantAudio,
        videoEnabled: wantVideo,
        screenSharing: false,
        handRaised: false,
      };
      localMediaRef.current = initialMedia;
      setLocalMedia(initialMedia);

      if (options?.playOutgoingTone && call.participants.length <= 1 && call.invitedUserIds.length > 0) {
        commRingtone.startOutgoingRingtone();
      } else {
        commRingtone.stopAllTones();
      }

      const actual = await manager.initLocalMedia({
        audio: wantAudio,
        video: wantVideo,
        audioDeviceId: options?.audioDeviceId,
        videoDeviceId: options?.videoDeviceId,
      });

      // Bail out cleanly if user hung up while permission dialog was open
      if (!activeCallRef.current || activeCallRef.current.callId !== call.callId) {
        manager.destroy();
        return;
      }

      const nextMedia: CallParticipantMediaState = {
        audioEnabled: actual.audioEnabled,
        videoEnabled: actual.videoEnabled,
        screenSharing: false,
        handRaised: false,
      };
      localMediaRef.current = nextMedia;
      setLocalMedia(nextMedia);

      const latestParticipants = activeCallRef.current.participants || call.participants;
      manager.syncPeers(latestParticipants.map((p) => p.userId));
      flushPendingSignals(call.callId, manager);
      void syncServerMedia(call.callId, nextMedia);
    },
    [createRtcManager, ensureIceServers, flushPendingSignals, syncServerMedia]
  );

  const startConversationCall = useCallback(
    async (
      conversationId: string,
      mode: "audio" | "video",
      options?: {
        callCategory?: "direct" | "professional";
        agenda?: string;
        workspaceId?: string;
        title?: string;
      }
    ): Promise<ActiveCallDTO | null> => {
      if (activeCallRef.current || joiningCallRef.current) {
        setCallError("You are already in or joining an active call.");
        return null;
      }
      joiningCallRef.current = true;
      setIsJoiningCall(true);
      try {
        const res = await fetch("/api/comm/calls", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationId,
            mode,
            callCategory: options?.callCategory,
            agenda: options?.agenda,
            workspaceId: options?.workspaceId,
            title: options?.title,
          }),
        });
        const data = (await res.json()) as {
          call?: ActiveCallDTO;
          reused?: boolean;
          error?: string;
        };
        if (!res.ok || !data.call) {
          setCallError(data.error || "Unable to start call");
          return null;
        }
        await enterCallRoom(data.call, {
          audioEnabled: true,
          videoEnabled: mode === "video",
          playOutgoingTone: !data.reused,
        });
        return data.call;
      } catch {
        setCallError("Network error while starting call.");
        return null;
      } finally {
        joiningCallRef.current = false;
        setIsJoiningCall(false);
      }
    },
    [enterCallRoom]
  );

  const startInstantMeet = useCallback(
    async (options?: {
      title?: string;
      agenda?: string;
      callCategory?: "direct" | "professional";
      workspaceId?: string;
      mode?: "audio" | "video";
      invitedUserIds?: string[];
      isLocked?: boolean;
    }): Promise<ActiveCallDTO | null> => {
      if (activeCallRef.current || joiningCallRef.current) {
        setCallError("Leave your current call before starting a new Meet.");
        return null;
      }
      joiningCallRef.current = true;
      setIsJoiningCall(true);
      try {
        const mode = options?.mode || "video";
        const res = await fetch("/api/comm/calls", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            isInstantMeet: true,
            mode,
            title: options?.title,
            agenda: options?.agenda,
            callCategory: options?.callCategory || "professional",
            workspaceId: options?.workspaceId,
            invitedUserIds: options?.invitedUserIds || [],
            isLocked: Boolean(options?.isLocked),
          }),
        });
        const data = (await res.json()) as { call?: ActiveCallDTO; error?: string };
        if (!res.ok || !data.call) {
          setCallError(data.error || "Failed to create Meet room");
          return null;
        }
        await enterCallRoom(data.call, {
          audioEnabled: true,
          videoEnabled: mode === "video",
          playOutgoingTone: false,
        });
        return data.call;
      } catch {
        setCallError("Network error creating Meet room.");
        return null;
      } finally {
        joiningCallRef.current = false;
        setIsJoiningCall(false);
      }
    },
    [enterCallRoom]
  );

  const createMeetLinkOnly = useCallback(
    async (options?: {
      title?: string;
      agenda?: string;
      callCategory?: "direct" | "professional";
      workspaceId?: string;
      mode?: "audio" | "video";
      isLocked?: boolean;
      conversationId?: string;
    }): Promise<{ call: ActiveCallDTO; meetPath: string } | null> => {
      try {
        const res = await fetch("/api/comm/calls", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            isInstantMeet: !options?.conversationId,
            conversationId: options?.conversationId,
            mode: options?.mode || "video",
            title: options?.title,
            agenda: options?.agenda,
            callCategory: options?.callCategory || "professional",
            workspaceId: options?.workspaceId,
            isLocked: Boolean(options?.isLocked),
            createLinkOnly: true,
          }),
        });
        const data = (await res.json()) as {
          call?: ActiveCallDTO;
          meetPath?: string;
          error?: string;
        };
        if (!res.ok || !data.call || !data.meetPath) {
          setCallError(data.error || "Failed to generate Meet link");
          return null;
        }
        return { call: data.call, meetPath: data.meetPath };
      } catch {
        setCallError("Network error generating Meet link.");
        return null;
      }
    },
    []
  );

  const toggleRoomLock = useCallback(async () => {
    const call = activeCallRef.current;
    if (!call || call.hostId !== currentUser.id) return;
    const nextLocked = !Boolean(call.isLocked);
    try {
      const res = await fetch(`/api/comm/calls/${encodeURIComponent(call.callId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "lock", locked: nextLocked }),
      });
      if (res.ok) {
        setActiveCall((prev) =>
          prev && prev.callId === call.callId ? { ...prev, isLocked: nextLocked } : prev
        );
      }
    } catch {
      // ignore
    }
  }, [currentUser.id]);

  const kickParticipant = useCallback(
    async (targetUserId: string) => {
      const call = activeCallRef.current;
      if (!call || call.hostId !== currentUser.id) return;
      try {
        const res = await fetch(`/api/comm/calls/${encodeURIComponent(call.callId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "kick", targetUserId }),
        });
        if (res.ok) {
          const data = (await res.json()) as { call?: ActiveCallDTO | null };
          if (data.call) {
            const safeCall = normalizeActiveCall(data.call);
            setActiveCall(safeCall);
            rtcRef.current?.syncPeers(safeCall.participants.map((p) => p.userId));
          }
        }
      } catch {
        // ignore
      }
    },
    [currentUser.id]
  );

  const muteAllParticipants = useCallback(async () => {
    const call = activeCallRef.current;
    if (!call || call.hostId !== currentUser.id) return;
    try {
      const res = await fetch(`/api/comm/calls/${encodeURIComponent(call.callId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mute_all" }),
      });
      if (res.ok) {
        const data = (await res.json()) as { call?: ActiveCallDTO | null };
        if (data.call) {
          setActiveCall(normalizeActiveCall(data.call));
        }
      }
    } catch {
      // ignore
    }
  }, [currentUser.id]);

  const setCommSettingsLocal = useCallback((next: CommSettingsDTO) => {
    const confirmed = commRingtone.setConfig(next);
    setCommSettings(confirmed);
  }, []);

  const updateCommSettings = useCallback(async (patch: Partial<CommSettingsDTO>) => {
    const merged = commRingtone.setConfig(patch);
    setCommSettings(merged);
    try {
      const res = await fetch("/api/comm/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(merged),
      });
      if (res.ok) {
        const data = (await res.json()) as { commSettings?: CommSettingsDTO };
        if (data.commSettings) {
          const confirmed = commRingtone.setConfig(data.commSettings);
          setCommSettings(confirmed);
        }
      }
    } catch {
      // LocalStorage config still retained
    }
  }, []);

  const acknowledgeIncident = useCallback(async (incidentId: string) => {
    commRingtone.stopAllTones();
    try {
      await fetch(`/api/incidents/${encodeURIComponent(incidentId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "acknowledge" }),
      });
    } catch {
      // ignore
    }
    setActiveIncidentCall(null);
  }, []);

  const resolveIncident = useCallback(async (incidentId: string) => {
    commRingtone.stopAllTones();
    try {
      await fetch(`/api/incidents/${encodeURIComponent(incidentId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resolve" }),
      });
    } catch {
      // ignore
    }
    setActiveIncidentCall(null);
  }, []);

  const dismissIncidentCall = useCallback(() => {
    commRingtone.stopAllTones();
    setActiveIncidentCall(null);
  }, []);

  const joinCallRoomById = useCallback(
    async (
      callIdOrCode: string,
      options?: {
        audioEnabled?: boolean;
        videoEnabled?: boolean;
        audioDeviceId?: string;
        videoDeviceId?: string;
      }
    ): Promise<ActiveCallDTO | null> => {
      const cur = activeCallRef.current;
      if (cur && (cur.callId === callIdOrCode || cur.roomCode === callIdOrCode)) {
        setIsMinimized(false);
        return cur;
      }
      if (cur) {
        setCallError("Please leave your current call first.");
        return null;
      }
      if (joiningCallRef.current) return null;

      joiningCallRef.current = true;
      setIsJoiningCall(true);
      commRingtone.stopAllTones();

      try {
        const res = await fetch(`/api/comm/calls/${encodeURIComponent(callIdOrCode)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "join",
            media: {
              audioEnabled: options?.audioEnabled ?? true,
              videoEnabled: options?.videoEnabled ?? true,
            },
          }),
        });
        const data = (await res.json()) as { call?: ActiveCallDTO; error?: string };
        if (!res.ok || !data.call) {
          setCallError(data.error || "Unable to join call");
          return null;
        }
        await enterCallRoom(data.call, {
          audioEnabled: options?.audioEnabled ?? true,
          videoEnabled: options?.videoEnabled ?? data.call.mode === "video",
          audioDeviceId: options?.audioDeviceId,
          videoDeviceId: options?.videoDeviceId,
          playOutgoingTone: false,
        });
        return data.call;
      } catch {
        setCallError("Network error joining call.");
        return null;
      } finally {
        joiningCallRef.current = false;
        setIsJoiningCall(false);
      }
    },
    [enterCallRoom]
  );

  const acceptIncomingCall = useCallback(
    async (modeOverride?: "audio" | "video") => {
      const incoming = incomingCallRef.current;
      if (!incoming || joiningCallRef.current) return;

      joiningCallRef.current = true;
      setIsJoiningCall(true);
      setCallError(null);
      commRingtone.stopAllTones();
      closeOsCallNotification(incoming.callId);
      incomingCallRef.current = null;
      setIncomingCall(null);
      broadcastCrossTabCallControl({ type: "call:accepted", callId: incoming.callId });

      const wantVideo = modeOverride ? modeOverride === "video" : incoming.mode === "video";
      const initialMedia: CallParticipantMediaState = {
        audioEnabled: true,
        videoEnabled: wantVideo,
        screenSharing: false,
        handRaised: false,
      };

      // Open stage and start hardware acquisition in parallel with POST /accept so WebRTC connects fast
      setIsMinimized(false);
      const safeIncoming = normalizeActiveCall(incoming);
      setCallConnectedAt(safeIncoming.connectedAt ?? null);
      activeCallRef.current = safeIncoming;
      setActiveCall(safeIncoming);
      localMediaRef.current = initialMedia;
      setLocalMedia(initialMedia);
      const resolvedIceServers = await ensureIceServers();
      if (!activeCallRef.current || activeCallRef.current.callId !== incoming.callId) {
        joiningCallRef.current = false;
        setIsJoiningCall(false);
        return;
      }
      const manager = createRtcManager(incoming.callId, resolvedIceServers);

      try {
        const [acceptOutcome, actualMedia] = await Promise.all([
          fetch(`/api/comm/calls/${encodeURIComponent(incoming.callId)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "accept",
              media: { audioEnabled: true, videoEnabled: wantVideo },
            }),
          })
            .then(async (res) => {
              const data = (await res.json().catch(() => ({}))) as {
                call?: ActiveCallDTO;
                error?: string;
              };
              return { ok: res.ok, data };
            })
            .catch(() => ({ ok: false, data: { error: "Failed to accept call." } as { call?: ActiveCallDTO; error?: string } })),
          manager.initLocalMedia({ audio: true, video: wantVideo }),
        ]);

        if (!activeCallRef.current || activeCallRef.current.callId !== incoming.callId) {
          manager.destroy();
          return;
        }

        if (!acceptOutcome.ok || !acceptOutcome.data.call) {
          activeCallRef.current = null;
          setActiveCall(null);
          cleanupRtcResources();
          setCallError(acceptOutcome.data.error || "Call is no longer available.");
          return;
        }

        const confirmedCall = normalizeActiveCall(acceptOutcome.data.call);
        activeCallRef.current = confirmedCall;
        setActiveCall(confirmedCall);
        if (typeof confirmedCall.connectedAt === "number") {
          setCallConnectedAt((prev) => prev ?? confirmedCall.connectedAt!);
        }

        const nextMedia: CallParticipantMediaState = {
          audioEnabled: actualMedia.audioEnabled,
          videoEnabled: actualMedia.videoEnabled,
          screenSharing: false,
          handRaised: false,
        };
        localMediaRef.current = nextMedia;
        setLocalMedia(nextMedia);

        manager.syncPeers(confirmedCall.participants.map((p) => p.userId));
        flushPendingSignals(confirmedCall.callId, manager);
        void syncServerMedia(confirmedCall.callId, nextMedia);
      } catch {
        activeCallRef.current = null;
        setActiveCall(null);
        cleanupRtcResources();
        setCallError("Failed to accept call.");
      } finally {
        joiningCallRef.current = false;
        setIsJoiningCall(false);
      }
    },
    [
      cleanupRtcResources,
      closeOsCallNotification,
      createRtcManager,
      ensureIceServers,
      flushPendingSignals,
      syncServerMedia,
    ]
  );

  const declineIncomingCall = useCallback(async () => {
    const incoming = incomingCallRef.current;
    if (!incoming) return;
    commRingtone.stopAllTones();
    closeOsCallNotification(incoming.callId);
    incomingCallRef.current = null;
    setIncomingCall(null);
    broadcastCrossTabCallControl({ type: "call:declined", callId: incoming.callId });
    try {
      await fetch(`/api/comm/calls/${encodeURIComponent(incoming.callId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "decline" }),
      });
    } catch {
      // Ignore
    }
  }, [closeOsCallNotification]);

  const leaveActiveCall = useCallback(async () => {
    const call = activeCallRef.current;
    activeCallRef.current = null;
    setActiveCall(null);
    commRingtone.stopAllTones();
    cleanupRtcResources();
    if (!call) {
      return;
    }

    broadcastCrossTabCallControl({ type: "call:ended", callId: call.callId });
    // If 1-on-1 call OR solo host canceling a ringing/empty room, end cleanly for all peers
    const action =
      !call.isGroup || (call.hostId === currentUser.id && call.participants.length <= 1)
        ? "end"
        : "leave";
    try {
      await fetch(`/api/comm/calls/${encodeURIComponent(call.callId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
    } catch {
      // Ignore
    }
  }, [cleanupRtcResources, currentUser.id]);

  const endActiveCallForEveryone = useCallback(async () => {
    const call = activeCallRef.current;
    activeCallRef.current = null;
    setActiveCall(null);
    commRingtone.stopAllTones();
    cleanupRtcResources();
    if (!call) {
      return;
    }
    broadcastCrossTabCallControl({ type: "call:ended", callId: call.callId });
    try {
      await fetch(`/api/comm/calls/${encodeURIComponent(call.callId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "end" }),
      });
    } catch {
      // Ignore
    }
  }, [cleanupRtcResources]);

  const toggleAudio = useCallback(async () => {
    const call = activeCallRef.current;
    const manager = rtcRef.current;
    if (!call || !manager) return;
    const desired = !localMediaRef.current.audioEnabled;
    const actual = await manager.toggleAudio(desired);
    const updated: CallParticipantMediaState = {
      ...localMediaRef.current,
      audioEnabled: actual,
    };
    setLocalMedia(updated);
    await syncServerMedia(call.callId, updated);
  }, [syncServerMedia]);

  const toggleVideo = useCallback(async () => {
    const call = activeCallRef.current;
    const manager = rtcRef.current;
    if (!call || !manager) return;
    const desired = !localMediaRef.current.videoEnabled;
    const actual = await manager.toggleVideo(desired);
    const updated: CallParticipantMediaState = {
      ...localMediaRef.current,
      videoEnabled: actual,
    };
    setLocalMedia(updated);
    await syncServerMedia(call.callId, updated);
  }, [syncServerMedia]);

  const toggleScreenShare = useCallback(async () => {
    const call = activeCallRef.current;
    const manager = rtcRef.current;
    if (!call || !manager) return;

    if (localMediaRef.current.screenSharing) {
      await manager.stopScreenShare(false);
      const updated: CallParticipantMediaState = {
        ...localMediaRef.current,
        screenSharing: false,
      };
      setLocalMedia(updated);
      await syncServerMedia(call.callId, updated);
    } else {
      const started = await manager.startScreenShare();
      if (started) {
        const updated: CallParticipantMediaState = {
          ...localMediaRef.current,
          screenSharing: true,
        };
        setLocalMedia(updated);
        await syncServerMedia(call.callId, updated);
      }
    }
  }, [syncServerMedia]);

  const toggleHandRaise = useCallback(async () => {
    const call = activeCallRef.current;
    if (!call) return;
    const updated: CallParticipantMediaState = {
      ...localMediaRef.current,
      handRaised: !localMediaRef.current.handRaised,
    };
    setLocalMedia(updated);
    await syncServerMedia(call.callId, updated);
  }, [syncServerMedia]);

  const sendCallReaction = useCallback(async (emoji: string) => {
    const call = activeCallRef.current;
    if (!call) return;
    try {
      await fetch(`/api/comm/calls/${encodeURIComponent(call.callId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reaction", emoji }),
      });
    } catch {
      // Ignore
    }
  }, []);

  const switchAudioDevice = useCallback(async (deviceId: string) => {
    await rtcRef.current?.switchAudioDevice(deviceId);
  }, []);

  const switchVideoDevice = useCallback(async (deviceId: string) => {
    await rtcRef.current?.switchVideoDevice(deviceId);
  }, []);

  return (
    <CommContext.Provider
      value={{
        currentUser,
        incomingCall,
        activeCall,
        isMinimized,
        setIsMinimized,
        isJoiningCall,
        localStream,
        localScreenStream,
        remoteStreams,
        peerConnectionStates,
        callConnectedAt,
        localMedia,
        callError,
        clearCallError,
        reactions,
        presenceOverrides,
        unreadMessagesCount,
        setUnreadMessagesCount,
        incomingMessageToasts,
        dismissMessageToast,
        pinMessageToast,
        setActiveConversationId,
        chatHeadPeer,
        dismissChatHead,
        autoPopChatHeadEnabled,
        setAutoPopChatHeadEnabled,
        floatingChatEnabled,
        setFloatingChatEnabled,
        floatingChatPosition,
        setFloatingChatPosition,
        floatingChatHideOnMobile,
        setFloatingChatHideOnMobile,
        miniChatOpen,
        miniChatConversationId,
        openMiniChat,
        closeMiniChat,
        browserNotificationPermission,
        requestBrowserNotificationPermission,
        commSettings,
        updateCommSettings,
        setCommSettingsLocal,
        activeIncidentCall,
        acknowledgeIncident,
        resolveIncident,
        dismissIncidentCall,
        refreshUnreadCount,
        startConversationCall,
        startInstantMeet,
        createMeetLinkOnly,
        toggleRoomLock,
        kickParticipant,
        muteAllParticipants,
        joinCallRoomById,
        acceptIncomingCall,
        declineIncomingCall,
        leaveActiveCall,
        endActiveCallForEveryone,
        toggleAudio,
        toggleVideo,
        toggleScreenShare,
        toggleHandRaise,
        sendCallReaction,
        switchAudioDevice,
        switchVideoDevice,
      }}
    >
      {children}
    </CommContext.Provider>
  );
}

export function useComm(): CommContextValue {
  const ctx = useContext(CommContext);
  if (!ctx) {
    throw new Error("useComm must be used within CommProvider");
  }
  return ctx;
}
