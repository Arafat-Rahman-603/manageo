"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Logo } from "@/components/Logo";
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Clock,
  Copy,
  Download,
  Flame,
  KeyRound,
  Lock,
  MessageSquareLock,
  Plus,
  Radio,
  Send,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Timer,
  Trash2,
  Unlock,
  UserCheck,
  X,
} from "lucide-react";
import {
  decryptLocalVault,
  encryptLocalVault,
  pruneExpiredOfflineMessages,
  randomOfflineId,
  type OfflineBurnPolicy,
  type OfflineSafetyFingerprint,
} from "@/lib/offline-chat/crypto";
import {
  buildOfflineSmsUri,
  computeSmsPacketSafetyNumber,
  decryptOfflineSmsPacket,
  encryptOfflineSmsPacket,
} from "@/lib/offline-chat/long-range";
import {
  decodeHandshakeSignal,
  MAX_OFFLINE_TEXT_CHARS,
  OfflinePeerSession,
  type OfflineConnectionState,
} from "@/lib/offline-chat/p2p-transport";

const OFFLINE_VAULT_KEY = "manageo_offline_chat_vault_v1";
const OFFLINE_IDENTITY_KEY = "manageo_offline_identity_v1";
const LOCAL_DISCOVERY_CHANNEL = "manageo_offline_lan_discovery_v1";

interface OfflineMessageRecord {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  createdAt: number;
  isMine: boolean;
  acked?: boolean;
  pending?: boolean;
  hops?: number;
  viaSms?: boolean;
  smsPacket?: string;
}

interface OfflineRoomRecord {
  id: string;
  name: string;
  peerName: string;
  burnPolicy: OfflineBurnPolicy;
  requiresPin: boolean;
  safetyFingerprint?: OfflineSafetyFingerprint | null;
  safetyVerified?: boolean;
  updatedAt: number;
  messages: OfflineMessageRecord[];
  smsRoomCode?: string;
  smsPassphrase?: string;
  smsOutSeq?: number;
  smsMaxInSeq?: number;
}

interface StoredVaultShape {
  locked: boolean;
  cipherBlob?: string;
  rooms?: OfflineRoomRecord[];
}

interface DiscoveryBeacon {
  type: "offer_beacon" | "answer_beacon";
  roomId: string;
  roomName: string;
  senderId: string;
  senderName: string;
  code: string;
  requiresPin: boolean;
  ts: number;
}

const BURN_LABELS: Record<OfflineBurnPolicy, string> = {
  off: "Keep locally",
  on_disconnect: "Burn on disconnect",
  "1h": "Auto-burn 1h",
  "24h": "Auto-burn 24h",
};

function getOrCreateLocalIdentity(): { peerId: string; displayName: string } {
  if (typeof window === "undefined") {
    return { peerId: "off_local", displayName: "Local Device" };
  }
  try {
    const raw = window.localStorage.getItem(OFFLINE_IDENTITY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { peerId?: string; displayName?: string };
      if (parsed.peerId && parsed.displayName) {
        return { peerId: parsed.peerId, displayName: parsed.displayName };
      }
    }
  } catch {
    // Ignore storage read issue
  }
  const fresh = {
    peerId: `peer_${Math.random().toString(36).slice(2, 10)}`,
    displayName: "My Device",
  };
  try {
    window.localStorage.setItem(OFFLINE_IDENTITY_KEY, JSON.stringify(fresh));
  } catch {
    // Ignore storage write issue
  }
  return fresh;
}

export function OfflineChatWorkspace() {
  const [identity, setIdentity] = useState<{ peerId: string; displayName: string }>(() => ({
    peerId: "peer_boot",
    displayName: "My Device",
  }));
  const [rooms, setRooms] = useState<OfflineRoomRecord[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  // Vault Security state
  const [vaultLocked, setVaultLocked] = useState(false);
  const [vaultHasPasscode, setVaultHasPasscode] = useState(false);
  const [vaultPasscode, setVaultPasscode] = useState<string | null>(null);
  const [vaultCipherBlob, setVaultCipherBlob] = useState<string | null>(null);
  const [unlockInput, setUnlockInput] = useState("");
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [showVaultModal, setShowVaultModal] = useState(false);
  const [newVaultPin, setNewVaultPin] = useState("");
  const [vaultActionNotice, setVaultActionNotice] = useState<string | null>(null);

  // Live P2P Session state
  const sessionRef = useRef<OfflinePeerSession | null>(null);
  const [connState, setConnState] = useState<OfflineConnectionState>("idle");
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [peerTyping, setPeerTyping] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [liveSafety, setLiveSafety] = useState<OfflineSafetyFingerprint | null>(null);

  // Pair / Host / Join Modal state
  const [pairModalMode, setPairModalMode] = useState<"host" | "join" | null>(null);
  const [draftRoomName, setDraftRoomName] = useState("Private Local Chat");
  const [draftPin, setDraftPin] = useState("");
  const [draftBurn, setDraftBurn] = useState<OfflineBurnPolicy>("on_disconnect");
  const [generatedOffer, setGeneratedOffer] = useState("");
  const [generatedAnswer, setGeneratedAnswer] = useState("");
  const [pastedCode, setPastedCode] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairNotice, setPairNotice] = useState<string | null>(null);
  const [copiedFlag, setCopiedFlag] = useState<string | null>(null);

  // Store-and-forward + Long-Range Offline SMS (MOE1) state
  const [rangeMode, setRangeMode] = useState<"p2p" | "sms">("p2p");
  const [smsModalOpen, setSmsModalOpen] = useState(false);
  const [smsPhone, setSmsPhone] = useState("");
  const [smsRoomCodeInput, setSmsRoomCodeInput] = useState("SMS-7042");
  const [smsPassInput, setSmsPassInput] = useState("");
  const [smsIncomingPacket, setSmsIncomingPacket] = useState("");
  const [smsNotice, setSmsNotice] = useState<string | null>(null);

  // Nearby same-device discovery beacons
  const [nearbyOffers, setNearbyOffers] = useState<DiscoveryBeacon[]>([]);

  // Composer & Info state
  const [draftText, setDraftText] = useState("");
  const [sending, setSending] = useState(false);
  const [showSafetyPanel, setShowSafetyPanel] = useState(false);
  const [confirmBurnAll, setConfirmBurnAll] = useState(false);
  const [mobileShowThread, setMobileShowThread] = useState(false);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Hydrate isolated local identity + offline vault
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const id = getOrCreateLocalIdentity();
      setIdentity(id);

      try {
        const rawVault = window.localStorage.getItem(OFFLINE_VAULT_KEY);
        if (rawVault) {
          const parsed = JSON.parse(rawVault) as StoredVaultShape;
          if (parsed.locked && parsed.cipherBlob) {
            setVaultLocked(true);
            setVaultHasPasscode(true);
            setVaultCipherBlob(parsed.cipherBlob);
          } else if (Array.isArray(parsed.rooms)) {
            const cleaned = parsed.rooms.map((r) => ({
              ...r,
              messages: pruneExpiredOfflineMessages(
                r.messages || [],
                r.burnPolicy,
                Date.now(),
                true
              ),
            }));
            setRooms(cleaned);
            if (cleaned[0]) setActiveRoomId(cleaned[0].id);
          }
        }
      } catch {
        // Corrupt vault starts empty rather than crashing
      } finally {
        setHydrated(true);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  // Persist offline vault whenever rooms or lock passcode change
  useEffect(() => {
    if (typeof window === "undefined" || !hydrated || vaultLocked) return;
    let active = true;
    const persist = async () => {
      try {
        if (vaultPasscode) {
          const cipherBlob = await encryptLocalVault(JSON.stringify(rooms), vaultPasscode);
          if (!active) return;
          setVaultCipherBlob(cipherBlob);
          const stored: StoredVaultShape = { locked: true, cipherBlob };
          window.localStorage.setItem(OFFLINE_VAULT_KEY, JSON.stringify(stored));
        } else {
          const stored: StoredVaultShape = { locked: false, rooms };
          window.localStorage.setItem(OFFLINE_VAULT_KEY, JSON.stringify(stored));
        }
      } catch {
        // Ignore quota error
      }
    };
    void persist();
    return () => {
      active = false;
    };
  }, [rooms, vaultPasscode, vaultLocked, hydrated]);

  // Listen to same-device BroadcastChannel discovery beacons (no server)
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(LOCAL_DISCOVERY_CHANNEL);
    ch.onmessage = (ev: MessageEvent<DiscoveryBeacon>) => {
      const msg = ev.data;
      if (!msg || msg.senderId === identity.peerId) return;
      if (msg.type === "offer_beacon") {
        setNearbyOffers((prev) => {
          const filtered = prev.filter((b) => b.roomId !== msg.roomId);
          return [msg, ...filtered].slice(0, 6);
        });
      }
    };
    return () => {
      ch.close();
    };
  }, [identity.peerId]);

  // Periodic auto-burn cleanup for 1h / 24h messages
  useEffect(() => {
    const t = setInterval(() => {
      const now = Date.now();
      setRooms((prev) =>
        prev.map((r) => ({
          ...r,
          messages: pruneExpiredOfflineMessages(r.messages, r.burnPolicy, now, false),
        }))
      );
    }, 30_000);
    return () => clearInterval(t);
  }, []);

  // Clean up WebRTC peer link on unmount
  useEffect(() => {
    return () => {
      sessionRef.current?.close();
    };
  }, []);

  const activeRoom = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) || null,
    [rooms, activeRoomId]
  );

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeRoom?.messages.length]);

  const attachSession = useCallback(
    (roomId: string) => {
      sessionRef.current?.close();
      setSessionError(null);
      setPeerTyping(false);
      setLatencyMs(null);
      const sess = new OfflinePeerSession(identity.peerId, identity.displayName, {
        onStateChange: (nextState) => {
          setConnState(nextState);
          if (nextState === "disconnected") {
            setPeerTyping(false);
            setRooms((prev) =>
              prev.map((r) =>
                r.id === roomId
                  ? {
                      ...r,
                      messages: pruneExpiredOfflineMessages(
                        r.messages,
                        r.burnPolicy,
                        Date.now(),
                        true
                      ),
                    }
                  : r
              )
            );
          }
          if (nextState === "connected") {
            setPairModalMode(null);
            setMobileShowThread(true);
          }
        },
        onSafetyFingerprint: (fp, peerName) => {
          setLiveSafety(fp);
          setRooms((prev) =>
            prev.map((r) =>
              r.id === roomId
                ? {
                    ...r,
                    peerName,
                    safetyFingerprint: fp,
                  }
                : r
            )
          );
        },
        onDecryptedMessage: (msg) => {
          setPeerTyping(false);
          setRooms((prev) =>
            prev.map((r) => {
              if (r.id !== roomId) return r;
              if (r.messages.some((m) => m.id === msg.msgId)) return r;
              return {
                ...r,
                peerName: msg.senderName || r.peerName,
                updatedAt: msg.receivedAt,
                messages: [
                  ...r.messages,
                  {
                    id: msg.msgId,
                    senderId: msg.senderId,
                    senderName: msg.senderName,
                    text: msg.text,
                    createdAt: msg.receivedAt,
                    isMine: false,
                    hops: msg.hops,
                  },
                ],
              };
            })
          );
        },
        onTyping: (_senderId, active) => setPeerTyping(active),
        onAck: (msgId) => {
          setRooms((prev) =>
            prev.map((r) =>
              r.id === roomId
                ? {
                    ...r,
                    messages: r.messages.map((m) =>
                      m.id === msgId ? { ...m, acked: true } : m
                    ),
                  }
                : r
            )
          );
        },
        onPeerBurn: () => {
          setRooms((prev) =>
            prev.map((r) =>
              r.id === roomId ? { ...r, messages: [], updatedAt: Date.now() } : r
            )
          );
        },
        onLatency: (rtt) => setLatencyMs(rtt),
        onError: (errText) => setSessionError(errText),
      });
      sessionRef.current = sess;
      return sess;
    },
    [identity.peerId, identity.displayName]
  );

  const handleCopyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedFlag(key);
      setTimeout(() => setCopiedFlag(null), 1800);
    } catch {
      setPairNotice("Clipboard write failed — please copy manually.");
    }
  };

  const handleShareCode = async (title: string, code: string) => {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title, text: code });
        return;
      } catch {
        // Fallback to copy
      }
    }
    await handleCopyText("share", code);
  };

  const handleCreateHostRoom = async () => {
    setPairingBusy(true);
    setPairNotice(null);
    setGeneratedOffer("");
    setPastedCode("");
    try {
      const roomId = randomOfflineId("room");
      const cleanName = draftRoomName.trim().slice(0, 60) || "Private Offline Room";
      const newRoom: OfflineRoomRecord = {
        id: roomId,
        name: cleanName,
        peerName: "Waiting for peer...",
        burnPolicy: draftBurn,
        requiresPin: Boolean(draftPin.trim()),
        updatedAt: Date.now(),
        messages: [],
      };
      setRooms((prev) => [newRoom, ...prev]);
      setActiveRoomId(roomId);
      setLiveSafety(null);

      const sess = attachSession(roomId);
      const offerCode = await sess.createHostOffer({
        roomId,
        roomName: cleanName,
        pin: draftPin,
        burnPolicy: draftBurn,
      });
      setGeneratedOffer(offerCode);

      if (typeof BroadcastChannel !== "undefined") {
        const ch = new BroadcastChannel(LOCAL_DISCOVERY_CHANNEL);
        ch.postMessage({
          type: "offer_beacon",
          roomId,
          roomName: cleanName,
          senderId: identity.peerId,
          senderName: identity.displayName,
          code: offerCode,
          requiresPin: Boolean(draftPin.trim()),
          ts: Date.now(),
        } satisfies DiscoveryBeacon);
        ch.close();
      }
    } catch (err) {
      setPairNotice(
        err instanceof Error ? err.message : "Could not generate offline room offer"
      );
    } finally {
      setPairingBusy(false);
    }
  };

  const handleHostCompleteAnswer = async () => {
    if (!sessionRef.current || !pastedCode.trim()) return;
    setPairingBusy(true);
    setPairNotice(null);
    try {
      await sessionRef.current.completeHostWithAnswer(pastedCode.trim(), draftPin);
    } catch (err) {
      setPairNotice(
        err instanceof Error ? err.message : "Failed to connect with answer code"
      );
    } finally {
      setPairingBusy(false);
    }
  };

  const handleJoinOffer = async (overrideOffer?: string) => {
    const code = (overrideOffer ?? pastedCode).trim();
    if (!code) {
      setPairNotice("Paste the Host Offer code (MO1:...) first.");
      return;
    }
    setPairingBusy(true);
    setPairNotice(null);
    setGeneratedAnswer("");
    try {
      const decoded = decodeHandshakeSignal(code);
      if (decoded.kind !== "offer") {
        throw new Error("Expected an offline Room Offer code (kind=offer)");
      }
      const room: OfflineRoomRecord = {
        id: decoded.roomId,
        name: decoded.roomName,
        peerName: decoded.displayName,
        burnPolicy: decoded.burnPolicy,
        requiresPin: decoded.requiresPin,
        updatedAt: Date.now(),
        messages: [],
      };
      setRooms((prev) => [
        room,
        ...prev.filter((r) => r.id !== decoded.roomId),
      ]);
      setActiveRoomId(decoded.roomId);

      const sess = attachSession(decoded.roomId);
      const { answerCode } = await sess.acceptOfferAndCreateAnswer(code, draftPin);
      setGeneratedAnswer(answerCode);
    } catch (err) {
      setPairNotice(
        err instanceof Error ? err.message : "Invalid offline offer code or PIN mismatch"
      );
    } finally {
      setPairingBusy(false);
    }
  };

  // Automatically flush Store-and-Forward queued messages whenever P2P link connects
  useEffect(() => {
    if (connState !== "connected" || !activeRoom || !sessionRef.current?.isConnected()) {
      return;
    }
    const pendingList = activeRoom.messages.filter((m) => m.isMine && m.pending);
    if (pendingList.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const pendingMsg of pendingList) {
        if (cancelled || !sessionRef.current?.isConnected()) break;
        try {
          const sent = await sessionRef.current.sendEncryptedMessage(pendingMsg.text);
          setRooms((prev) =>
            prev.map((r) =>
              r.id === activeRoom.id
                ? {
                    ...r,
                    messages: r.messages.map((m) =>
                      m.id === pendingMsg.id
                        ? { ...m, id: sent.msgId, pending: false, acked: false }
                        : m
                    ),
                  }
                : r
            )
          );
        } catch {
          break;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connState, activeRoom]);

  const handleCreateSmsRoom = () => {
    const cleanCode =
      smsRoomCodeInput.trim().toUpperCase() ||
      `SMS-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    if (smsPassInput.trim().length < 4) {
      setSmsNotice("Passphrase must be at least 4 characters (same on both phones).");
      return;
    }
    const newRoom: OfflineRoomRecord = {
      id: randomOfflineId("smsroom"),
      name: `${cleanCode} (Long-Range SMS)`,
      peerName: smsPhone.trim() || "Offline SMS Peer",
      burnPolicy: draftBurn,
      requiresPin: true,
      updatedAt: Date.now(),
      messages: [],
      smsRoomCode: cleanCode,
      smsPassphrase: smsPassInput.trim(),
      smsOutSeq: 0,
      smsMaxInSeq: 0,
    };
    setRooms((prev) => [newRoom, ...prev]);
    setActiveRoomId(newRoom.id);
    setRangeMode("sms");
    setSmsModalOpen(false);
    setSmsNotice(null);
    setMobileShowThread(true);
  };

  const handleDecryptSmsPacket = () => {
    if (!activeRoom) return;
    const rCode = activeRoom.smsRoomCode || smsRoomCodeInput.trim().toUpperCase();
    const pass = activeRoom.smsPassphrase || smsPassInput.trim();
    if (!rCode || pass.length < 4) {
      setSmsNotice("Set a Room Code & Passphrase (min 4 chars) first.");
      return;
    }
    try {
      const dec = decryptOfflineSmsPacket({
        packet: smsIncomingPacket.trim(),
        expectedRoomCode: rCode,
        passphrase: pass,
        minExpectedSeq: activeRoom.smsMaxInSeq || 0,
      });
      const rec: OfflineMessageRecord = {
        id: randomOfflineId("smsin"),
        senderId: "sms_peer",
        senderName: dec.senderName,
        text: dec.text,
        createdAt: dec.sentAt,
        isMine: false,
        viaSms: true,
      };
      setRooms((prev) =>
        prev.map((r) =>
          r.id === activeRoom.id
            ? {
                ...r,
                peerName: dec.senderName,
                smsMaxInSeq: dec.seq,
                updatedAt: Date.now(),
                messages: [...r.messages, rec],
              }
            : r
        )
      );
      setSmsIncomingPacket("");
      setSmsNotice(null);
    } catch (err) {
      setSmsNotice(
        err instanceof Error ? err.message : "Could not verify MOE1 packet"
      );
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRoom) return;
    const clean = draftText.trim().slice(0, MAX_OFFLINE_TEXT_CHARS);
    if (!clean) return;
    setSending(true);
    setSessionError(null);
    try {
      if (rangeMode === "sms" || activeRoom.smsRoomCode) {
        const rCode = activeRoom.smsRoomCode || smsRoomCodeInput.trim().toUpperCase();
        const pass = activeRoom.smsPassphrase || smsPassInput.trim();
        if (!rCode || pass.length < 4) {
          setSmsModalOpen(true);
          return;
        }
        const nextSeq = (activeRoom.smsOutSeq || 0) + 1;
        const packet = encryptOfflineSmsPacket({
          roomCode: rCode,
          passphrase: pass,
          senderName: identity.displayName,
          seq: nextSeq,
          text: clean,
        });
        const createdAt = Date.now();
        setDraftText("");
        setRooms((prev) =>
          prev.map((r) =>
            r.id === activeRoom.id
              ? {
                  ...r,
                  smsRoomCode: rCode,
                  smsPassphrase: pass,
                  smsOutSeq: nextSeq,
                  updatedAt: createdAt,
                  messages: [
                    ...r.messages,
                    {
                      id: randomOfflineId("smsout"),
                      senderId: identity.peerId,
                      senderName: identity.displayName,
                      text: clean,
                      createdAt,
                      isMine: true,
                      viaSms: true,
                      smsPacket: packet,
                    },
                  ],
                }
              : r
          )
        );
        return;
      }

      if (sessionRef.current?.isConnected()) {
        const sent = await sessionRef.current.sendEncryptedMessage(clean);
        sessionRef.current.sendTyping(false);
        setDraftText("");
        setRooms((prev) =>
          prev.map((r) =>
            r.id === activeRoom.id
              ? {
                  ...r,
                  updatedAt: sent.createdAt,
                  messages: [
                    ...r.messages,
                    {
                      id: sent.msgId,
                      senderId: identity.peerId,
                      senderName: identity.displayName,
                      text: sent.text,
                      createdAt: sent.createdAt,
                      isMine: true,
                      acked: false,
                    },
                  ],
                }
              : r
          )
        );
      } else {
        // Store-and-Forward: queue locally and auto-deliver when peer connects on LAN/Mesh
        const queuedAt = Date.now();
        setDraftText("");
        setRooms((prev) =>
          prev.map((r) =>
            r.id === activeRoom.id
              ? {
                  ...r,
                  updatedAt: queuedAt,
                  messages: [
                    ...r.messages,
                    {
                      id: randomOfflineId("pending"),
                      senderId: identity.peerId,
                      senderName: identity.displayName,
                      text: clean,
                      createdAt: queuedAt,
                      isMine: true,
                      pending: true,
                    },
                  ],
                }
              : r
          )
        );
      }
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : "Failed to encrypt message");
    } finally {
      setSending(false);
    }
  };

  const handleUnlockVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vaultCipherBlob || !unlockInput) return;
    setUnlockError(null);
    try {
      const plainJson = await decryptLocalVault(vaultCipherBlob, unlockInput);
      const loaded = JSON.parse(plainJson) as OfflineRoomRecord[];
      const cleaned = (Array.isArray(loaded) ? loaded : []).map((r) => ({
        ...r,
        messages: pruneExpiredOfflineMessages(
          r.messages || [],
          r.burnPolicy,
          Date.now(),
          true
        ),
      }));
      setRooms(cleaned);
      if (cleaned[0]) setActiveRoomId(cleaned[0].id);
      setVaultPasscode(unlockInput);
      setVaultLocked(false);
      setUnlockInput("");
    } catch {
      setUnlockError("Incorrect vault passcode.");
    }
  };

  const handleSaveVaultPasscode = async () => {
    if (newVaultPin.trim().length < 4) {
      setVaultActionNotice("Passcode must be at least 4 characters.");
      return;
    }
    const clean = newVaultPin.trim();
    setVaultPasscode(clean);
    setVaultHasPasscode(true);
    setNewVaultPin("");
    setShowVaultModal(false);
    setVaultActionNotice(null);
  };

  const handleBurnAllData = () => {
    sessionRef.current?.sendBurnSignal();
    sessionRef.current?.close();
    setRooms([]);
    setActiveRoomId(null);
    setLiveSafety(null);
    setVaultLocked(false);
    setVaultHasPasscode(false);
    setVaultPasscode(null);
    setVaultCipherBlob(null);
    setConfirmBurnAll(false);
    try {
      window.localStorage.removeItem(OFFLINE_VAULT_KEY);
    } catch {
      // Ignore
    }
  };

  const handleUpdateDisplayName = (nextName: string) => {
    const clean = nextName.slice(0, 40);
    const updated = { ...identity, displayName: clean || "My Device" };
    setIdentity(updated);
    try {
      window.localStorage.setItem(OFFLINE_IDENTITY_KEY, JSON.stringify(updated));
    } catch {
      // Ignore
    }
  };

  if (vaultLocked) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background p-4 text-on-surface">
        <form
          onSubmit={(e) => void handleUnlockVault(e)}
          className="w-full max-w-md rounded-3xl border border-outline-variant/60 bg-surface-container-low p-6 shadow-2xl"
        >
          <div className="mb-4 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary-container text-on-primary-container">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-on-surface">Offline Chat Vault Locked</h1>
              <p className="text-xs text-on-surface-variant">
                Encrypted locally with AES-256-GCM · PBKDF2-SHA256
              </p>
            </div>
          </div>

          <input
            type="password"
            value={unlockInput}
            onChange={(e) => setUnlockInput(e.target.value)}
            placeholder="Enter vault passcode..."
            autoFocus
            className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3.5 py-2.5 text-sm text-on-surface focus:border-stitch-primary focus:outline-none"
          />

          {unlockError && (
            <p className="mt-2 text-xs font-medium text-error">{unlockError}</p>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleBurnAllData}
              className="inline-flex items-center gap-1.5 rounded-xl border border-error/40 bg-error-container px-3 py-2 text-xs font-semibold text-on-error-container hover:opacity-90"
            >
              <Flame className="h-3.5 w-3.5" />
              <span>Wipe Vault</span>
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl bg-stitch-primary px-4 py-2 text-xs font-semibold text-on-primary hover:opacity-90"
            >
              <Unlock className="h-3.5 w-3.5" />
              <span>Unlock Offline Chat</span>
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col bg-background text-on-surface">
      {/* Top Security & Mode Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-outline-variant/50 bg-surface-container-low px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <Logo variant="icon" href="/dashboard" priority />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-sm font-bold text-on-surface sm:text-base">
                Manageo Offline Chat
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                <ShieldCheck className="h-3 w-3" />
                <span>Zero-Server · Long-Range E2EE</span>
              </span>
            </div>
            <p className="truncate text-[11px] text-on-surface-variant">
              Direct LAN/Hotspot P2P, Multi-Hop Mesh &amp; Unlimited-Range Encrypted Offline SMS
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setVaultActionNotice(null);
              setShowVaultModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-container-high"
            title="Encrypt local storage with Vault Passcode"
          >
            {vaultHasPasscode ? (
              <Lock className="h-3.5 w-3.5 text-emerald-500" />
            ) : (
              <KeyRound className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {vaultHasPasscode ? "Lock Vault" : "Set Vault PIN"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setConfirmBurnAll(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-error/40 bg-error-container px-2.5 py-1.5 text-xs font-semibold text-on-error-container hover:opacity-90"
            title="Immediately wipe all offline chats & keys"
          >
            <Flame className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Panic Wipe</span>
          </button>

          <Link
            href="/dashboard/messages"
            className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-container-high"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Online Chats</span>
          </Link>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar: Isolated Offline Rooms */}
        <aside
          className={`flex w-full shrink-0 flex-col border-r border-outline-variant/40 bg-surface-container-low md:w-80 ${
            mobileShowThread && activeRoom ? "hidden md:flex" : "flex"
          }`}
        >
          <div className="space-y-2.5 border-b border-outline-variant/40 p-3.5">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-on-surface-variant">
                Device Alias (Local Only)
              </label>
              <input
                type="text"
                translate="no"
                value={identity.displayName}
                onChange={(e) => handleUpdateDisplayName(e.target.value)}
                className="notranslate w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 text-xs text-on-surface focus:border-stitch-primary focus:outline-none"
                placeholder="My Device"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setPairNotice(null);
                  setGeneratedOffer("");
                  setGeneratedAnswer("");
                  setPastedCode("");
                  setRangeMode("p2p");
                  setPairModalMode("host");
                }}
                className="flex items-center justify-center gap-1.5 rounded-xl bg-stitch-primary px-3 py-2 text-xs font-semibold text-on-primary transition hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Host LAN/Mesh</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPairNotice(null);
                  setGeneratedOffer("");
                  setGeneratedAnswer("");
                  setPastedCode("");
                  setRangeMode("p2p");
                  setPairModalMode("join");
                }}
                className="flex items-center justify-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface transition hover:bg-surface-container-high"
              >
                <Radio className="h-3.5 w-3.5 text-stitch-primary" />
                <span>Join Room</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setSmsNotice(null);
                setSmsModalOpen(true);
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-stitch-primary/40 bg-primary-container/45 px-3 py-2 text-xs font-semibold text-on-primary-container transition hover:opacity-90"
            >
              <Smartphone className="h-3.5 w-3.5" />
              <span>Long-Range Encrypted SMS (Unlimited Range)</span>
            </button>
          </div>

          {nearbyOffers.length > 0 && (
            <div className="border-b border-outline-variant/40 bg-primary-container/25 p-2.5">
              <p className="mb-1.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-stitch-primary">
                <Radio className="h-3 w-3 animate-pulse" />
                <span>Same-Device Local Broadcast Detected</span>
              </p>
              <div className="space-y-1">
                {nearbyOffers.map((b) => (
                  <button
                    key={b.roomId}
                    type="button"
                    onClick={() => {
                      setPairModalMode("join");
                      setPastedCode(b.code);
                    }}
                    className="flex w-full items-center justify-between rounded-xl border border-outline-variant/50 bg-surface-container px-2.5 py-1.5 text-left text-xs hover:bg-surface-container-high"
                  >
                    <span className="truncate font-medium text-on-surface">
                      {b.roomName} ({b.senderName})
                    </span>
                    <span className="shrink-0 font-semibold text-stitch-primary">Pair</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex-1 space-y-1 overflow-y-auto p-2">
            {rooms.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-outline-variant/60 bg-surface-container/60 p-5 text-center">
                <MessageSquareLock className="mx-auto mb-2 h-8 w-8 text-stitch-primary opacity-80" />
                <p className="text-xs font-semibold text-on-surface">
                  No Offline Rooms Yet
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-on-surface-variant">
                  Host a local room or join a peer on your Wi-Fi / Hotspot without internet or Manageo servers.
                </p>
              </div>
            ) : (
              rooms.map((room) => {
                const last = room.messages[room.messages.length - 1];
                const isSelected = room.id === activeRoomId;
                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => {
                      setActiveRoomId(room.id);
                      setMobileShowThread(true);
                    }}
                    className={`flex w-full flex-col gap-1 rounded-2xl border p-3 text-left transition ${
                      isSelected
                        ? "border-stitch-primary/60 bg-primary-container/40"
                        : "border-transparent bg-surface-container/60 hover:bg-surface-container"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        translate="no"
                        className="notranslate truncate text-xs font-bold text-on-surface"
                      >
                        {room.name}
                      </span>
                      <span className="shrink-0 rounded-full bg-surface-container-high px-1.5 py-0.5 text-[9px] font-semibold text-on-surface-variant">
                        {BURN_LABELS[room.burnPolicy]}
                      </span>
                    </div>
                    <p
                      translate="no"
                      className="notranslate truncate text-[11px] text-on-surface-variant"
                    >
                      {last ? last.text : `Peer: ${room.peerName}`}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Main Offline Encrypted Thread */}
        <section
          className={`flex min-w-0 flex-1 flex-col bg-stitch-surface ${
            !mobileShowThread && activeRoom ? "hidden md:flex" : "flex"
          }`}
        >
          {!activeRoom ? (
            <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-3xl border border-outline-variant/60 bg-surface-container-low shadow-lg">
                <ShieldCheck className="h-8 w-8 text-stitch-primary" />
              </div>
              <h2 className="text-lg font-bold text-on-surface">
                Isolated End-to-End Encrypted Offline Chat
              </h2>
              <p className="mt-2 max-w-md text-xs leading-relaxed text-on-surface-variant">
                Zero cloud servers, zero accounts, zero internet required. Connect two devices over local Wi-Fi, hotspot, or browser tabs with ECDH P-256 + AES-256-GCM encryption and Safety Number verification.
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setPairModalMode("host")}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-stitch-primary px-4 py-2.5 text-xs font-semibold text-on-primary hover:opacity-90"
                >
                  <Plus className="h-4 w-4" />
                  <span>Host Offline Room</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPairModalMode("join")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant/60 bg-surface-container px-4 py-2.5 text-xs font-semibold text-on-surface hover:bg-surface-container-high"
                >
                  <Radio className="h-4 w-4 text-stitch-primary" />
                  <span>Join Peer Room</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-outline-variant/40 bg-surface-container-low px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setMobileShowThread(false)}
                    className="rounded-xl p-1.5 text-on-surface-variant hover:bg-surface-container-high md:hidden"
                    aria-label="Back to offline rooms"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2
                        translate="no"
                        className="notranslate truncate text-sm font-bold text-on-surface"
                      >
                        {activeRoom.name}
                      </h2>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          connState === "connected"
                            ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                            : "bg-surface-container-high text-on-surface-variant"
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            connState === "connected"
                              ? "bg-emerald-500"
                              : "bg-amber-500"
                          }`}
                        />
                        <span>
                          {connState === "connected"
                            ? `Connected${latencyMs !== null ? ` · ${latencyMs}ms` : ""}`
                            : connState.replace("_", " ")}
                        </span>
                      </span>
                    </div>
                    <p
                      translate="no"
                      className="notranslate truncate text-[11px] text-on-surface-variant"
                    >
                      Peer: {activeRoom.peerName} ·{" "}
                      {peerTyping ? "Typing..." : BURN_LABELS[activeRoom.burnPolicy]}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(liveSafety || activeRoom.safetyFingerprint) && (
                    <button
                      type="button"
                      onClick={() => setShowSafetyPanel((s) => !s)}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
                        activeRoom.safetyVerified
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : "border-stitch-primary/40 bg-primary-container/50 text-on-primary-container"
                      }`}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span className="font-mono">
                        {(liveSafety || activeRoom.safetyFingerprint)?.digits}
                      </span>
                    </button>
                  )}

                  <select
                    value={activeRoom.burnPolicy}
                    onChange={(e) => {
                      const nextPolicy = e.target.value as OfflineBurnPolicy;
                      setRooms((prev) =>
                        prev.map((r) =>
                          r.id === activeRoom.id ? { ...r, burnPolicy: nextPolicy } : r
                        )
                      );
                    }}
                    className="rounded-xl border border-outline-variant/60 bg-surface-container px-2 py-1.5 text-[11px] font-medium text-on-surface"
                    aria-label="Auto-burn message timer"
                  >
                    <option value="off">Keep locally</option>
                    <option value="on_disconnect">Burn on disconnect</option>
                    <option value="1h">Burn after 1h</option>
                    <option value="24h">Burn after 24h</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => {
                      sessionRef.current?.close();
                      setRooms((prev) => prev.filter((r) => r.id !== activeRoom.id));
                      setActiveRoomId(null);
                      setMobileShowThread(false);
                    }}
                    className="rounded-xl border border-outline-variant/60 bg-surface-container p-1.5 text-on-surface-variant hover:bg-error-container hover:text-on-error-container"
                    title="Delete this offline room"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Safety Number Verification Drawer */}
              {showSafetyPanel && (liveSafety || activeRoom.safetyFingerprint) && (
                <div className="border-b border-outline-variant/40 bg-primary-container/25 px-4 py-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-bold text-on-surface">
                        End-to-End Safety Fingerprint Verification
                      </p>
                      <p className="text-[11px] text-on-surface-variant">
                        Compare this 6-digit code &amp; tags with {activeRoom.peerName} directly to confirm zero man-in-the-middle interception:
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="rounded-xl bg-surface-container px-3 py-1 font-mono text-sm font-bold tracking-widest text-on-surface">
                          {(liveSafety || activeRoom.safetyFingerprint)?.digits}
                        </span>
                        {(liveSafety || activeRoom.safetyFingerprint)?.badges.map((b, i) => (
                          <span
                            key={`${b}-${i}`}
                            className="rounded-full border border-outline-variant/60 bg-surface-container px-2.5 py-0.5 text-[11px] font-medium text-on-surface"
                          >
                            {b}
                          </span>
                        ))}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setRooms((prev) =>
                          prev.map((r) =>
                            r.id === activeRoom.id
                              ? { ...r, safetyVerified: !r.safetyVerified }
                              : r
                          )
                        );
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold ${
                        activeRoom.safetyVerified
                          ? "bg-emerald-600 text-white"
                          : "bg-stitch-primary text-on-primary"
                      }`}
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      <span>
                        {activeRoom.safetyVerified ? "Peer Verified" : "Mark Verified"}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {sessionError && (
                <div className="flex items-center justify-between gap-2 border-b border-error/30 bg-error-container px-4 py-2 text-xs text-on-error-container">
                  <span className="flex items-center gap-1.5">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>{sessionError}</span>
                  </span>
                  <button type="button" onClick={() => setSessionError(null)}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Messages List */}
              <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
                {activeRoom.messages.length === 0 ? (
                  <div className="mx-auto my-8 max-w-sm rounded-2xl border border-outline-variant/50 bg-surface-container-low p-4 text-center text-xs text-on-surface-variant">
                    <Timer className="mx-auto mb-1.5 h-5 w-5 text-stitch-primary" />
                    Messages stay only in local device memory/encrypted vault and travel strictly over the direct P2P encrypted channel.
                  </div>
                ) : (
                  activeRoom.messages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex flex-col ${m.isMine ? "items-end" : "items-start"}`}
                    >
                      <div
                        translate="no"
                        className={`notranslate max-w-[82%] rounded-2xl px-3.5 py-2 text-xs shadow-xs sm:text-sm ${
                          m.isMine
                            ? "rounded-br-sm bg-stitch-primary text-on-primary"
                            : "rounded-bl-sm border border-outline-variant/50 bg-surface-container text-on-surface"
                        }`}
                      >
                        <p className="whitespace-pre-wrap break-words">{m.text}</p>
                        {m.smsPacket && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <a
                              href={buildOfflineSmsUri(m.smsPacket, smsPhone)}
                              className="inline-flex items-center gap-1 rounded-lg bg-black/20 px-2 py-1 text-[10px] font-semibold underline"
                            >
                              <Smartphone className="h-3 w-3" />
                              <span>Send Offline SMS</span>
                            </a>
                            <button
                              type="button"
                              onClick={() => void handleCopyText(m.id, m.smsPacket!)}
                              className="inline-flex items-center gap-1 rounded-lg bg-black/20 px-2 py-1 text-[10px] font-semibold"
                            >
                              <Copy className="h-3 w-3" />
                              <span>{copiedFlag === m.id ? "Copied MOE1" : "Copy MOE1"}</span>
                            </button>
                          </div>
                        )}
                        <div className="mt-1 flex items-center justify-end gap-1 text-[10px] opacity-80">
                          {m.pending && (
                            <span className="inline-flex items-center gap-0.5 font-semibold">
                              <Clock className="h-2.5 w-2.5" />
                              Queued ·
                            </span>
                          )}
                          <span>
                            {new Date(m.createdAt).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                          {m.isMine &&
                            !m.pending &&
                            (m.acked ? (
                              <CheckCheck className="h-3 w-3" />
                            ) : (
                              <Check className="h-3 w-3" />
                            ))}
                        </div>
                      </div>
                    </div>
                  ))
                )}
                <div ref={threadEndRef} />
              </div>

              {/* Long-Range Offline SMS Decrypt Bar when room uses MOE1 */}
              {(activeRoom.smsRoomCode || rangeMode === "sms") && (
                <div className="flex flex-wrap items-center gap-2 border-t border-outline-variant/40 bg-primary-container/25 px-4 py-2 text-xs">
                  <span className="font-mono font-bold text-on-surface">
                    Room {activeRoom.smsRoomCode || smsRoomCodeInput}
                    {activeRoom.smsPassphrase
                      ? ` · Safety ${computeSmsPacketSafetyNumber(
                          activeRoom.smsRoomCode || smsRoomCodeInput,
                          activeRoom.smsPassphrase
                        )}`
                      : ""}
                  </span>
                  <input
                    type="text"
                    translate="no"
                    value={smsIncomingPacket}
                    onChange={(e) => setSmsIncomingPacket(e.target.value)}
                    placeholder="Paste received MOE1:... packet from SMS/Nearby..."
                    className="notranslate min-w-[200px] flex-1 rounded-xl border border-outline-variant/60 bg-surface-container px-2.5 py-1 text-xs text-on-surface"
                  />
                  <button
                    type="button"
                    disabled={!smsIncomingPacket.trim()}
                    onClick={handleDecryptSmsPacket}
                    className="inline-flex items-center gap-1 rounded-xl bg-stitch-primary px-3 py-1 font-semibold text-on-primary disabled:opacity-40"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Decrypt</span>
                  </button>
                </div>
              )}

              {/* Composer (Supports P2P Live + Store-and-Forward Queue + Long-Range SMS) */}
              <form
                onSubmit={(e) => void handleSend(e)}
                className="flex shrink-0 items-center gap-2 border-t border-outline-variant/40 bg-surface-container-low px-4 py-3"
              >
                <input
                  type="text"
                  translate="no"
                  value={draftText}
                  maxLength={MAX_OFFLINE_TEXT_CHARS}
                  onChange={(e) => {
                    setDraftText(e.target.value);
                    if (sessionRef.current?.isConnected()) {
                      sessionRef.current.sendTyping(true);
                      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
                      typingTimerRef.current = setTimeout(() => {
                        sessionRef.current?.sendTyping(false);
                      }, 1500);
                    }
                  }}
                  placeholder={
                    activeRoom.smsRoomCode
                      ? "Write encrypted Unlimited-Range SMS (MOE1)..."
                      : connState === "connected"
                        ? "Write encrypted offline message..."
                        : "Write message (auto-queues & delivers when peer connects)..."
                  }
                  className="notranslate min-w-0 flex-1 rounded-2xl border border-outline-variant/60 bg-surface-container px-4 py-2.5 text-sm text-on-surface placeholder:text-on-surface-variant focus:border-stitch-primary focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!draftText.trim() || sending}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-stitch-primary text-on-primary transition hover:opacity-90 disabled:opacity-50"
                  aria-label="Send encrypted offline message"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            </>
          )}
        </section>
      </div>

      {/* Host / Join Zero-Server Handshake Modal */}
      {pairModalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-5 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                {pairModalMode === "host" ? (
                  <Plus className="h-5 w-5 text-stitch-primary" />
                ) : (
                  <Radio className="h-5 w-5 text-stitch-primary" />
                )}
                <h3 className="text-sm font-bold text-on-surface">
                  {pairModalMode === "host"
                    ? "Host Offline Encrypted Room"
                    : "Join Peer Offline Room"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPairModalMode(null)}
                className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {pairModalMode === "host" && (
                <div>
                  <label className="mb-1 block text-on-surface-variant">Room Name</label>
                  <input
                    type="text"
                    translate="no"
                    value={draftRoomName}
                    onChange={(e) => setDraftRoomName(e.target.value)}
                    className="notranslate w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-on-surface"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-on-surface-variant">
                    Shared Room PIN (Optional E2EE boost)
                  </label>
                  <input
                    type="password"
                    value={draftPin}
                    onChange={(e) => setDraftPin(e.target.value)}
                    placeholder="Same PIN on both devices"
                    className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-on-surface"
                  />
                </div>

                {pairModalMode === "host" && (
                  <div>
                    <label className="mb-1 block text-on-surface-variant">Auto-Burn Timer</label>
                    <select
                      value={draftBurn}
                      onChange={(e) => setDraftBurn(e.target.value as OfflineBurnPolicy)}
                      className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-on-surface"
                    >
                      <option value="on_disconnect">Burn on disconnect</option>
                      <option value="1h">Auto-burn after 1h</option>
                      <option value="24h">Auto-burn after 24h</option>
                      <option value="off">Keep locally</option>
                    </select>
                  </div>
                )}
              </div>

              {pairModalMode === "host" ? (
                <>
                  {!generatedOffer ? (
                    <button
                      type="button"
                      disabled={pairingBusy}
                      onClick={() => void handleCreateHostRoom()}
                      className="w-full rounded-xl bg-stitch-primary py-2.5 font-semibold text-on-primary hover:opacity-90 disabled:opacity-50"
                    >
                      {pairingBusy ? "Generating E2EE Offer..." : "1. Generate Offline Offer Code"}
                    </button>
                  ) : (
                    <div className="space-y-3">
                      <div>
                        <p className="mb-1 font-semibold text-on-surface">
                          Step 1: Send this Offer Code to your peer (Bluetooth / AirDrop / LAN):
                        </p>
                        <textarea
                          readOnly
                          translate="no"
                          value={generatedOffer}
                          rows={3}
                          className="notranslate w-full rounded-xl border border-outline-variant/60 bg-surface-container p-2.5 font-mono text-[11px] text-on-surface"
                        />
                        <div className="mt-1.5 flex gap-2">
                          <button
                            type="button"
                            onClick={() => void handleCopyText("offer", generatedOffer)}
                            className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 font-medium text-on-surface"
                          >
                            {copiedFlag === "offer" ? (
                              <Check className="h-3.5 w-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>{copiedFlag === "offer" ? "Copied" : "Copy Offer"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleShareCode("Manageo Offline Chat Offer", generatedOffer)
                            }
                            className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 font-medium text-on-surface"
                          >
                            <Share2 className="h-3.5 w-3.5" />
                            <span>Share</span>
                          </button>
                        </div>
                      </div>

                      <div>
                        <p className="mb-1 font-semibold text-on-surface">
                          Step 2: Paste Peer Answer Code (`MO1:...`) to connect directly:
                        </p>
                        <textarea
                          translate="no"
                          value={pastedCode}
                          onChange={(e) => setPastedCode(e.target.value)}
                          rows={3}
                          placeholder="Paste peer MO1:... answer code"
                          className="notranslate w-full rounded-xl border border-outline-variant/60 bg-surface-container p-2.5 font-mono text-[11px] text-on-surface"
                        />
                        <button
                          type="button"
                          disabled={pairingBusy || !pastedCode.trim()}
                          onClick={() => void handleHostCompleteAnswer()}
                          className="mt-2 w-full rounded-xl bg-stitch-primary py-2.5 font-semibold text-on-primary hover:opacity-90 disabled:opacity-50"
                        >
                          {pairingBusy ? "Connecting..." : "Connect Offline E2EE Link"}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="space-y-3">
                  <div>
                    <p className="mb-1 font-semibold text-on-surface">
                      Step 1: Paste Host Offer Code (`MO1:...`):
                    </p>
                    <textarea
                      translate="no"
                      value={pastedCode}
                      onChange={(e) => setPastedCode(e.target.value)}
                      rows={3}
                      placeholder="Paste host MO1:... offer code"
                      className="notranslate w-full rounded-xl border border-outline-variant/60 bg-surface-container p-2.5 font-mono text-[11px] text-on-surface"
                    />
                    <button
                      type="button"
                      disabled={pairingBusy || !pastedCode.trim()}
                      onClick={() => void handleJoinOffer()}
                      className="mt-2 w-full rounded-xl bg-stitch-primary py-2.5 font-semibold text-on-primary hover:opacity-90 disabled:opacity-50"
                    >
                      {pairingBusy ? "Generating Answer..." : "Generate Offline Answer Code"}
                    </button>
                  </div>

                  {generatedAnswer && (
                    <div>
                      <p className="mb-1 font-semibold text-emerald-500">
                        Step 2: Send this Answer Code back to the Host:
                      </p>
                      <textarea
                        readOnly
                        translate="no"
                        value={generatedAnswer}
                        rows={3}
                        className="notranslate w-full rounded-xl border border-outline-variant/60 bg-surface-container p-2.5 font-mono text-[11px] text-on-surface"
                      />
                      <div className="mt-1.5 flex gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyText("answer", generatedAnswer)}
                          className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 font-medium text-on-surface"
                        >
                          {copiedFlag === "answer" ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          <span>{copiedFlag === "answer" ? "Copied" : "Copy Answer"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleShareCode("Manageo Offline Answer", generatedAnswer)
                          }
                          className="inline-flex items-center gap-1 rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-1.5 font-medium text-on-surface"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                          <span>Share</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {pairNotice && (
                <p className="rounded-xl border border-error/40 bg-error-container px-3 py-2 text-on-error-container">
                  {pairNotice}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Long-Range Offline Encrypted SMS Setup Modal */}
      {smsModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-3xl border border-outline-variant/60 bg-surface-container-high p-5 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Smartphone className="h-5 w-5 text-stitch-primary" />
                <h3 className="text-sm font-bold text-on-surface">
                  Long-Range Offline SMS Room (MOE1)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSmsModalOpen(false)}
                className="rounded p-1 text-on-surface-variant hover:bg-surface-container"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mb-3 text-xs text-on-surface-variant">
              Chat across unlimited distance without internet by sending AES/HMAC encrypted MOE1 packets over standard cellular SMS or Android Manageo App.
            </p>
            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-on-surface-variant">
                  Shared Room Code (same on both devices)
                </label>
                <input
                  type="text"
                  translate="no"
                  value={smsRoomCodeInput}
                  onChange={(e) => setSmsRoomCodeInput(e.target.value.toUpperCase())}
                  className="notranslate w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 font-mono text-on-surface"
                />
              </div>
              <div>
                <label className="mb-1 block text-on-surface-variant">
                  Shared Secret Passphrase (min 4 chars)
                </label>
                <input
                  type="password"
                  value={smsPassInput}
                  onChange={(e) => setSmsPassInput(e.target.value)}
                  placeholder="Enter shared passphrase..."
                  className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-on-surface"
                />
              </div>
              <div>
                <label className="mb-1 block text-on-surface-variant">
                  Peer Phone Number (Optional — pre-fills SMS)
                </label>
                <input
                  type="tel"
                  value={smsPhone}
                  onChange={(e) => setSmsPhone(e.target.value)}
                  placeholder="+8801XXXXXXXXX"
                  className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-on-surface"
                />
              </div>
              {smsNotice && (
                <p className="rounded-xl bg-error-container px-3 py-2 text-on-error-container">
                  {smsNotice}
                </p>
              )}
              <button
                type="button"
                onClick={handleCreateSmsRoom}
                className="w-full rounded-xl bg-stitch-primary py-2.5 font-semibold text-on-primary hover:opacity-90"
              >
                Launch Unlimited-Range SMS Room
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Local Vault Encryption Passcode Modal */}
      {showVaultModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-3xl border border-outline-variant/60 bg-surface-container-high p-5 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-bold text-on-surface">Local Offline Vault Lock</h3>
              <button
                type="button"
                onClick={() => setShowVaultModal(false)}
                className="rounded p-1 text-on-surface-variant hover:bg-surface-container"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mb-3 text-xs text-on-surface-variant">
              Protect local offline chat history with PBKDF2-SHA256 + AES-256-GCM encryption at rest.
            </p>
            <input
              type="password"
              value={newVaultPin}
              onChange={(e) => setNewVaultPin(e.target.value)}
              placeholder="New passcode (min 4 chars)..."
              className="w-full rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs text-on-surface"
            />
            {vaultActionNotice && (
              <p className="mt-2 text-xs text-error">{vaultActionNotice}</p>
            )}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              {vaultHasPasscode && (
                <button
                  type="button"
                  onClick={() => {
                    setShowVaultModal(false);
                    setVaultLocked(true);
                  }}
                  className="rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface"
                >
                  Lock Now
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleSaveVaultPasscode()}
                className="rounded-xl bg-stitch-primary px-4 py-2 text-xs font-semibold text-on-primary"
              >
                Save Vault PIN
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Panic Wipe Confirmation Modal */}
      {confirmBurnAll && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-3xl border border-error/40 bg-surface-container-high p-5 shadow-2xl">
            <h3 className="text-sm font-bold text-on-surface">
              Burn All Offline Chats &amp; Keys?
            </h3>
            <p className="mt-1.5 text-xs text-on-surface-variant">
              This permanently erases all local offline rooms, messages, and vault ciphertext on this device. Online Manageo chats are untouched.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmBurnAll(false)}
                className="rounded-xl border border-outline-variant/60 bg-surface-container px-3 py-2 text-xs font-medium text-on-surface"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleBurnAllData}
                className="rounded-xl bg-error px-4 py-2 text-xs font-semibold text-on-error"
              >
                Burn Everything
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
