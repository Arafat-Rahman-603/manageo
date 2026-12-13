import {
  base64UrlToBytes,
  bytesToBase64Url,
  computeSafetyFingerprint,
  createReplayGuard,
  decryptOfflinePacket,
  deriveSessionKey,
  encryptOfflinePacket,
  generateEphemeralKeyPair,
  randomOfflineId,
  type OfflineBurnPolicy,
  type OfflineCipherEnvelope,
  type OfflineSafetyFingerprint,
} from "./crypto";
import {
  createMeshDeduper,
  forwardMeshRelayFrame,
  MAX_MESH_HOPS,
  type MeshRelayEnvelope,
} from "./long-range";

export const OFFLINE_HANDSHAKE_PREFIX = "MO1:";
export const MAX_HANDSHAKE_SIGNAL_CHARS = 16 * 1024;
export const MAX_OFFLINE_FRAME_BYTES = 64 * 1024;
export const MAX_OFFLINE_TEXT_CHARS = 4000;

export interface OfflineHandshakePayload {
  v: 1;
  kind: "offer" | "answer";
  roomId: string;
  roomName: string;
  peerId: string;
  displayName: string;
  pubJwk: JsonWebKey;
  sdp: string;
  requiresPin: boolean;
  burnPolicy: OfflineBurnPolicy;
  createdAt: number;
}

export type OfflineWireFrame =
  | { type: "msg"; envelope: OfflineCipherEnvelope }
  | MeshRelayEnvelope
  | { type: "typing"; senderId: string; active: boolean }
  | { type: "ack"; senderId: string; msgId: string }
  | { type: "burn"; senderId: string }
  | { type: "ping"; ts: number }
  | { type: "pong"; ts: number };

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasForbiddenPrototypeKeys(obj: unknown): boolean {
  if (!obj || typeof obj !== "object") return false;
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
  }
  return false;
}

export function encodeHandshakeSignal(payload: OfflineHandshakePayload): string {
  const json = JSON.stringify(payload);
  const encoded = bytesToBase64Url(new TextEncoder().encode(json));
  return `${OFFLINE_HANDSHAKE_PREFIX}${encoded}`;
}

export function decodeHandshakeSignal(raw: string): OfflineHandshakePayload {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(OFFLINE_HANDSHAKE_PREFIX)) {
    throw new Error("Handshake code must start with MO1:");
  }
  if (trimmed.length > MAX_HANDSHAKE_SIGNAL_CHARS) {
    throw new Error("Handshake code exceeds maximum allowed size");
  }
  const b64 = trimmed.slice(OFFLINE_HANDSHAKE_PREFIX.length);
  const jsonText = new TextDecoder().decode(base64UrlToBytes(b64));
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  if (hasForbiddenPrototypeKeys(parsed)) {
    throw new Error("Unsafe handshake payload rejected");
  }
  const kind = parsed.kind;
  const pubJwk = parsed.pubJwk as JsonWebKey | undefined;
  if (
    parsed.v !== 1 ||
    (kind !== "offer" && kind !== "answer") ||
    typeof parsed.roomId !== "string" ||
    !parsed.roomId.trim() ||
    typeof parsed.roomName !== "string" ||
    typeof parsed.peerId !== "string" ||
    !parsed.peerId.trim() ||
    typeof parsed.displayName !== "string" ||
    typeof parsed.sdp !== "string" ||
    !parsed.sdp.trim() ||
    !pubJwk ||
    pubJwk.kty !== "EC" ||
    pubJwk.crv !== "P-256" ||
    typeof pubJwk.x !== "string" ||
    typeof pubJwk.y !== "string"
  ) {
    throw new Error("Invalid offline handshake payload fields");
  }
  const burn = parsed.burnPolicy;
  const burnPolicy: OfflineBurnPolicy =
    burn === "on_disconnect" || burn === "1h" || burn === "24h" ? burn : "off";

  return {
    v: 1,
    kind,
    roomId: parsed.roomId.slice(0, 80),
    roomName: String(parsed.roomName || "Offline Room").slice(0, 80),
    peerId: parsed.peerId.slice(0, 80),
    displayName: String(parsed.displayName || "Peer").slice(0, 60),
    pubJwk: {
      kty: pubJwk.kty,
      crv: pubJwk.crv,
      x: pubJwk.x,
      y: pubJwk.y,
    },
    sdp: parsed.sdp,
    requiresPin: Boolean(parsed.requiresPin),
    burnPolicy,
    createdAt:
      typeof parsed.createdAt === "number" && Number.isFinite(parsed.createdAt)
        ? parsed.createdAt
        : Date.now(),
  };
}

export function createRateLimiter(maxEvents = 20, windowMs = 5000) {
  const timestamps: number[] = [];
  return {
    allow(nowMs = Date.now()): boolean {
      while (timestamps.length > 0 && nowMs - timestamps[0] > windowMs) {
        timestamps.shift();
      }
      if (timestamps.length >= maxEvents) {
        return false;
      }
      timestamps.push(nowMs);
      return true;
    },
  };
}

export function validateOfflineWireFrame(raw: string): OfflineWireFrame | null {
  if (typeof raw !== "string") return null;
  if (new TextEncoder().encode(raw).byteLength > MAX_OFFLINE_FRAME_BYTES) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || hasForbiddenPrototypeKeys(parsed)) {
    return null;
  }
  const rec = parsed as Record<string, unknown>;
  switch (rec.type) {
    case "msg": {
      const env = rec.envelope as Record<string, unknown> | undefined;
      if (
        !env ||
        typeof env !== "object" ||
        hasForbiddenPrototypeKeys(env) ||
        env.v !== 1 ||
        typeof env.roomId !== "string" ||
        typeof env.senderId !== "string" ||
        typeof env.seq !== "number" ||
        !Number.isInteger(env.seq) ||
        env.seq < 1 ||
        typeof env.msgId !== "string" ||
        typeof env.iv !== "string" ||
        typeof env.ct !== "string"
      ) {
        return null;
      }
      return {
        type: "msg",
        envelope: {
          v: 1,
          roomId: env.roomId,
          senderId: env.senderId,
          seq: env.seq,
          msgId: env.msgId,
          iv: env.iv,
          ct: env.ct,
        },
      };
    }
    case "mesh_relay": {
      const env = rec.envelope as Record<string, unknown> | undefined;
      if (
        !env ||
        typeof env !== "object" ||
        hasForbiddenPrototypeKeys(env) ||
        env.v !== 1 ||
        typeof env.roomId !== "string" ||
        typeof env.senderId !== "string" ||
        typeof env.seq !== "number" ||
        !Number.isInteger(env.seq) ||
        env.seq < 1 ||
        typeof env.msgId !== "string" ||
        typeof env.iv !== "string" ||
        typeof env.ct !== "string" ||
        typeof rec.ttl !== "number" ||
        !Number.isInteger(rec.ttl) ||
        rec.ttl < 1 ||
        rec.ttl > MAX_MESH_HOPS ||
        typeof rec.hops !== "number" ||
        !Number.isInteger(rec.hops) ||
        rec.hops < 0 ||
        typeof rec.originId !== "string" ||
        typeof rec.originName !== "string"
      ) {
        return null;
      }
      return {
        type: "mesh_relay",
        ttl: rec.ttl,
        hops: rec.hops,
        originId: rec.originId.slice(0, 80),
        originName: rec.originName.slice(0, 60),
        envelope: {
          v: 1,
          roomId: env.roomId,
          senderId: env.senderId,
          seq: env.seq,
          msgId: env.msgId,
          iv: env.iv,
          ct: env.ct,
        },
      };
    }
    case "typing":
      if (typeof rec.senderId !== "string" || typeof rec.active !== "boolean") {
        return null;
      }
      return { type: "typing", senderId: rec.senderId, active: rec.active };
    case "ack":
      if (typeof rec.senderId !== "string" || typeof rec.msgId !== "string") {
        return null;
      }
      return { type: "ack", senderId: rec.senderId, msgId: rec.msgId };
    case "burn":
      if (typeof rec.senderId !== "string") return null;
      return { type: "burn", senderId: rec.senderId };
    case "ping":
      if (typeof rec.ts !== "number") return null;
      return { type: "ping", ts: rec.ts };
    case "pong":
      if (typeof rec.ts !== "number") return null;
      return { type: "pong", ts: rec.ts };
    default:
      return null;
  }
}

export type OfflineConnectionState =
  | "idle"
  | "gathering"
  | "waiting_answer"
  | "connecting"
  | "connected"
  | "disconnected"
  | "failed";

export interface OfflineSessionCallbacks {
  onStateChange?: (state: OfflineConnectionState) => void;
  onSafetyFingerprint?: (fp: OfflineSafetyFingerprint, peerName: string, peerId: string) => void;
  onDecryptedMessage?: (msg: {
    msgId: string;
    senderId: string;
    senderName: string;
    seq: number;
    text: string;
    hops?: number;
    receivedAt: number;
  }) => void;
  onMeshRelayForward?: (relay: MeshRelayEnvelope) => void;
  onTyping?: (senderId: string, active: boolean) => void;
  onAck?: (msgId: string) => void;
  onPeerBurn?: () => void;
  onLatency?: (rttMs: number) => void;
  onError?: (reason: string) => void;
}

async function waitForIceGathering(
  pc: RTCPeerConnection,
  timeoutMs = 2500
): Promise<void> {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      pc.removeEventListener("icegatheringstatechange", onChange);
      clearTimeout(timer);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    pc.addEventListener("icegatheringstatechange", onChange);
    const timer = setTimeout(finish, timeoutMs);
  });
}

/**
 * Zero-server WebRTC DataChannel peer session (`iceServers: []` — no STUN/TURN/Internet needed).
 * All messages are end-to-end encrypted with ECDH P-256 + HKDF-SHA256 + AES-256-GCM.
 */
export class OfflinePeerSession {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private keyPair: { publicJwk: JsonWebKey; privateKey: CryptoKey } | null = null;
  private aesKey: CryptoKey | null = null;
  private seqOut = 0;
  private replayGuard = createReplayGuard();
  private meshDeduper = createMeshDeduper();
  private rateLimiter = createRateLimiter(25, 5000);
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private peerName = "Offline Peer";
  private peerId = "";
  private roomId = "";
  private localPeerId: string;
  private localDisplayName: string;
  private callbacks: OfflineSessionCallbacks;

  constructor(
    localPeerId: string,
    localDisplayName: string,
    callbacks: OfflineSessionCallbacks = {}
  ) {
    this.localPeerId = localPeerId;
    this.localDisplayName = localDisplayName;
    this.callbacks = callbacks;
  }

  private setupPeerConnection(): RTCPeerConnection {
    if (typeof RTCPeerConnection === "undefined") {
      throw new Error("WebRTC DataChannel is not supported in this browser");
    }
    // Strict zero-server configuration: iceServers = [] ensures host/mDNS LAN candidates only.
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.oniceconnectionstatechange = () => {
      const s = pc.iceConnectionState;
      if (s === "failed") {
        this.callbacks.onStateChange?.("failed");
        this.callbacks.onError?.("Direct offline link could not reach peer on local network.");
      } else if (s === "disconnected" || s === "closed") {
        this.callbacks.onStateChange?.("disconnected");
      }
    };
    this.pc = pc;
    return pc;
  }

  private attachDataChannel(channel: RTCDataChannel) {
    this.dc = channel;
    channel.onopen = () => {
      this.callbacks.onStateChange?.("connected");
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.dc?.readyState === "open") {
          try {
            this.dc.send(JSON.stringify({ type: "ping", ts: Date.now() }));
          } catch {
            // Ignore transient send error
          }
        }
      }, 4000);
    };
    channel.onclose = () => {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.callbacks.onStateChange?.("disconnected");
    };
    channel.onmessage = (event) => {
      void this.handleIncomingRaw(String(event.data || ""));
    };
  }

  private async handleIncomingRaw(raw: string) {
    if (!this.rateLimiter.allow()) {
      this.callbacks.onError?.("Rate limit exceeded on offline peer link");
      return;
    }
    const frame = validateOfflineWireFrame(raw);
    if (!frame) return;

    if (frame.type === "ping") {
      if (this.dc?.readyState === "open") {
        this.dc.send(JSON.stringify({ type: "pong", ts: frame.ts }));
      }
      return;
    }
    if (frame.type === "pong") {
      this.callbacks.onLatency?.(Math.max(0, Date.now() - frame.ts));
      return;
    }
    if (frame.type === "typing") {
      this.callbacks.onTyping?.(frame.senderId, frame.active);
      return;
    }
    if (frame.type === "ack") {
      this.callbacks.onAck?.(frame.msgId);
      return;
    }
    if (frame.type === "burn") {
      this.callbacks.onPeerBurn?.();
      return;
    }
    if (frame.type === "msg" || frame.type === "mesh_relay") {
      if (!this.aesKey) {
        this.callbacks.onError?.("Missing encryption key for incoming offline message");
        return;
      }
      const env = frame.envelope;
      if (env.roomId !== this.roomId) return;
      if (!this.meshDeduper.markAndCheckNew(env.msgId)) return;
      if (!this.replayGuard.accept(env.senderId, env.seq, env.msgId)) {
        return;
      }
      try {
        const text = await decryptOfflinePacket(this.aesKey, env);
        this.callbacks.onDecryptedMessage?.({
          msgId: env.msgId,
          senderId: env.senderId,
          senderName: frame.type === "mesh_relay" ? frame.originName : this.peerName,
          seq: env.seq,
          text: text.slice(0, MAX_OFFLINE_TEXT_CHARS),
          hops: frame.type === "mesh_relay" ? frame.hops : 0,
          receivedAt: Date.now(),
        });
        if (frame.type === "mesh_relay") {
          const nextRelay = forwardMeshRelayFrame(frame);
          if (nextRelay) {
            this.callbacks.onMeshRelayForward?.(nextRelay);
          }
        }
        if (this.dc?.readyState === "open") {
          this.dc.send(
            JSON.stringify({
              type: "ack",
              senderId: this.localPeerId,
              msgId: env.msgId,
            })
          );
        }
      } catch {
        this.callbacks.onError?.(
          "Decryption failed — confirm both peers entered the exact same Room PIN."
        );
      }
    }
  }

  async createHostOffer(opts: {
    roomId: string;
    roomName: string;
    pin?: string;
    burnPolicy: OfflineBurnPolicy;
  }): Promise<string> {
    this.roomId = opts.roomId;
    this.callbacks.onStateChange?.("gathering");
    this.keyPair = await generateEphemeralKeyPair();
    const pc = this.setupPeerConnection();
    const dc = pc.createDataChannel("manageo-offline-e2ee-v1", { ordered: true });
    this.attachDataChannel(dc);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc);

    const sdp = pc.localDescription?.sdp || offer.sdp || "";
    this.callbacks.onStateChange?.("waiting_answer");
    return encodeHandshakeSignal({
      v: 1,
      kind: "offer",
      roomId: opts.roomId,
      roomName: opts.roomName,
      peerId: this.localPeerId,
      displayName: this.localDisplayName,
      pubJwk: this.keyPair.publicJwk,
      sdp,
      requiresPin: Boolean(opts.pin?.trim()),
      burnPolicy: opts.burnPolicy,
      createdAt: Date.now(),
    });
  }

  async completeHostWithAnswer(answerCode: string, pin = ""): Promise<void> {
    if (!this.pc || !this.keyPair) {
      throw new Error("Host offer must be created first");
    }
    const payload = decodeHandshakeSignal(answerCode);
    if (payload.kind !== "answer" || payload.roomId !== this.roomId) {
      throw new Error("Answer code does not match this offline room");
    }
    this.peerName = payload.displayName;
    this.peerId = payload.peerId;
    this.aesKey = await deriveSessionKey(
      this.keyPair.privateKey,
      payload.pubJwk,
      this.roomId,
      pin
    );
    const fp = await computeSafetyFingerprint(
      this.keyPair.publicJwk,
      payload.pubJwk,
      this.roomId
    );
    this.callbacks.onSafetyFingerprint?.(fp, this.peerName, this.peerId);
    this.callbacks.onStateChange?.("connecting");
    await this.pc.setRemoteDescription({ type: "answer", sdp: payload.sdp });
  }

  async acceptOfferAndCreateAnswer(
    offerCode: string,
    pin = ""
  ): Promise<{ answerCode: string; offer: OfflineHandshakePayload }> {
    const offer = decodeHandshakeSignal(offerCode);
    if (offer.kind !== "offer") {
      throw new Error("Expected an offline Room Offer code (kind=offer)");
    }
    this.roomId = offer.roomId;
    this.peerName = offer.displayName;
    this.peerId = offer.peerId;
    this.callbacks.onStateChange?.("gathering");

    this.keyPair = await generateEphemeralKeyPair();
    this.aesKey = await deriveSessionKey(
      this.keyPair.privateKey,
      offer.pubJwk,
      this.roomId,
      pin
    );
    const fp = await computeSafetyFingerprint(
      this.keyPair.publicJwk,
      offer.pubJwk,
      this.roomId
    );
    this.callbacks.onSafetyFingerprint?.(fp, this.peerName, this.peerId);

    const pc = this.setupPeerConnection();
    pc.ondatachannel = (ev) => {
      this.attachDataChannel(ev.channel);
    };
    await pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceGathering(pc);

    const sdp = pc.localDescription?.sdp || answer.sdp || "";
    this.callbacks.onStateChange?.("connecting");

    const answerCode = encodeHandshakeSignal({
      v: 1,
      kind: "answer",
      roomId: offer.roomId,
      roomName: offer.roomName,
      peerId: this.localPeerId,
      displayName: this.localDisplayName,
      pubJwk: this.keyPair.publicJwk,
      sdp,
      requiresPin: offer.requiresPin,
      burnPolicy: offer.burnPolicy,
      createdAt: Date.now(),
    });
    return { answerCode, offer };
  }

  isConnected(): boolean {
    return this.dc?.readyState === "open" && Boolean(this.aesKey);
  }

  async sendEncryptedMessage(text: string): Promise<{
    msgId: string;
    seq: number;
    text: string;
    createdAt: number;
  }> {
    if (!this.dc || this.dc.readyState !== "open" || !this.aesKey) {
      throw new Error("Offline peer link is not connected yet");
    }
    const clean = text.trim().slice(0, MAX_OFFLINE_TEXT_CHARS);
    if (!clean) {
      throw new Error("Message cannot be empty");
    }
    this.seqOut += 1;
    const msgId = randomOfflineId("msg");
    const envelope = await encryptOfflinePacket(this.aesKey, clean, {
      roomId: this.roomId,
      senderId: this.localPeerId,
      seq: this.seqOut,
      msgId,
    });
    this.dc.send(JSON.stringify({ type: "msg", envelope }));
    return {
      msgId,
      seq: this.seqOut,
      text: clean,
      createdAt: Date.now(),
    };
  }

  sendRawRelayFrame(relay: MeshRelayEnvelope) {
    if (this.dc?.readyState !== "open") return;
    try {
      this.dc.send(JSON.stringify(relay));
    } catch {
      // Ignore relay forward error
    }
  }

  sendTyping(active: boolean) {
    if (this.dc?.readyState !== "open") return;
    try {
      this.dc.send(
        JSON.stringify({ type: "typing", senderId: this.localPeerId, active })
      );
    } catch {
      // Ignore
    }
  }

  sendBurnSignal() {
    if (this.dc?.readyState !== "open") return;
    try {
      this.dc.send(JSON.stringify({ type: "burn", senderId: this.localPeerId }));
    } catch {
      // Ignore
    }
  }

  close() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    try {
      this.dc?.close();
    } catch {
      // Ignore
    }
    try {
      this.pc?.close();
    } catch {
      // Ignore
    }
    this.dc = null;
    this.pc = null;
    this.aesKey = null;
    this.keyPair = null;
    this.replayGuard.reset();
    this.callbacks.onStateChange?.("disconnected");
  }
}
