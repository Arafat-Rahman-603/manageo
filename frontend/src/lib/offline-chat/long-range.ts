import { base64UrlToBytes, bytesToBase64Url, type OfflineCipherEnvelope } from "./crypto";

export const MAX_MESH_HOPS = 6;
export const OFFLINE_SMS_PACKET_PREFIX = "MOE1:";
export const MAX_SMS_PACKET_CHARS = 16384;
export const MAX_SMS_TEXT_CHARS = 4000;

export interface MeshRelayEnvelope {
  type: "mesh_relay";
  ttl: number;
  hops: number;
  originId: string;
  originName: string;
  envelope: OfflineCipherEnvelope;
}

export interface DecodedOfflineSmsPacket {
  v: 1;
  roomCode: string;
  senderName: string;
  seq: number;
  text: string;
  sentAt: number;
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function encodeUtf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

function decodeUtf8(b: Uint8Array): string {
  return new TextDecoder().decode(b);
}

function sha256(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, h0, false);
  outDv.setUint32(4, h1, false);
  outDv.setUint32(8, h2, false);
  outDv.setUint32(12, h3, false);
  outDv.setUint32(16, h4, false);
  outDv.setUint32(20, h5, false);
  outDv.setUint32(24, h6, false);
  outDv.setUint32(28, h7, false);
  return out;
}

function hmacSha256(key: Uint8Array, msg: Uint8Array): Uint8Array {
  const bk = key.length > 64 ? sha256(key) : key;
  const ik = new Uint8Array(64).fill(0x36);
  const ok = new Uint8Array(64).fill(0x5c);
  for (let i = 0; i < bk.length; i++) {
    ik[i] ^= bk[i];
    ok[i] ^= bk[i];
  }
  const inner = new Uint8Array(64 + msg.length);
  inner.set(ik, 0);
  inner.set(msg, 64);
  const ih = sha256(inner);
  const outer = new Uint8Array(96);
  outer.set(ok, 0);
  outer.set(ih, 64);
  return sha256(outer);
}

function pbkdf2Sha256(passphrase: Uint8Array, salt: Uint8Array, iterations = 5000): Uint8Array {
  const block1 = new Uint8Array(salt.length + 4);
  block1.set(salt, 0);
  block1[salt.length + 3] = 1;
  let u = hmacSha256(passphrase, block1);
  const t = new Uint8Array(u);
  for (let i = 1; i < iterations; i++) {
    u = hmacSha256(passphrase, u);
    for (let j = 0; j < 32; j++) t[j] ^= u[j];
  }
  return t;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function deriveMobileCompatKeys(roomCode: string, passphrase: string) {
  const cleanRoom = roomCode.trim().toUpperCase();
  const cleanPass = passphrase.trim();
  if (!cleanRoom || cleanPass.length < 4) {
    throw new Error("Room code and passphrase (min 4 chars) required for Long-Range SMS E2EE");
  }
  const master = pbkdf2Sha256(
    encodeUtf8(cleanPass),
    encodeUtf8(`manageo-mobile-offline-v1|${cleanRoom}`),
    5000
  );
  return {
    encKey: hmacSha256(master, encodeUtf8("enc")),
    macKey: hmacSha256(master, encodeUtf8("mac")),
  };
}

function xorKeystream(encKey: Uint8Array, nonce: Uint8Array, input: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length);
  const blocks = Math.ceil(input.length / 32);
  for (let ctr = 0; ctr < blocks; ctr++) {
    const msg = new Uint8Array(nonce.length + 4);
    msg.set(nonce, 0);
    new DataView(msg.buffer).setUint32(nonce.length, ctr, false);
    const ks = hmacSha256(encKey, msg);
    const start = ctr * 32;
    const end = Math.min(start + 32, input.length);
    for (let i = start; i < end; i++) out[i] = input[i] ^ ks[i - start];
  }
  return out;
}

export function computeSmsPacketSafetyNumber(roomCode: string, passphrase: string): string {
  const { macKey } = deriveMobileCompatKeys(roomCode, passphrase);
  const digest = sha256(macKey);
  const num = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  const s = String(num % 1_000_000).padStart(6, "0");
  return `${s.slice(0, 3)} ${s.slice(3, 6)}`;
}

/**
 * Cross-platform `MOE1:` Encrypt-then-MAC codec shared between Web `/offline-chat`
 * and Expo Mobile `OfflineChatScreen` for Unlimited-Range Zero-Internet SMS / relay.
 */
export function encryptOfflineSmsPacket(opts: {
  roomCode: string;
  passphrase: string;
  senderName: string;
  seq: number;
  text: string;
}): string {
  const cleanText = opts.text.trim().slice(0, MAX_SMS_TEXT_CHARS);
  if (!cleanText) throw new Error("Message cannot be empty");
  const cleanRoom = opts.roomCode.trim().toUpperCase();
  const { encKey, macKey } = deriveMobileCompatKeys(cleanRoom, opts.passphrase);
  const nonce = new Uint8Array(16);
  globalThis.crypto.getRandomValues(nonce);
  const innerJson = JSON.stringify({
    s: opts.senderName.trim().slice(0, 40) || "Peer",
    t: cleanText,
    ts: Date.now(),
  });
  const ct = xorKeystream(encKey, nonce, encodeUtf8(innerJson));
  const aadPrefix = encodeUtf8(`MOE1|${cleanRoom}|${opts.seq}|`);
  const macInput = new Uint8Array(aadPrefix.length + nonce.length + ct.length);
  macInput.set(aadPrefix, 0);
  macInput.set(nonce, aadPrefix.length);
  macInput.set(ct, aadPrefix.length + nonce.length);
  const tag = hmacSha256(macKey, macInput);

  const wire = JSON.stringify({
    v: 1,
    r: cleanRoom,
    q: opts.seq,
    n: bytesToBase64Url(nonce),
    c: bytesToBase64Url(ct),
    m: bytesToBase64Url(tag),
  });
  return `${OFFLINE_SMS_PACKET_PREFIX}${bytesToBase64Url(encodeUtf8(wire))}`;
}

export function decryptOfflineSmsPacket(opts: {
  packet: string;
  expectedRoomCode: string;
  passphrase: string;
  minExpectedSeq?: number;
}): DecodedOfflineSmsPacket {
  const trimmed = opts.packet.trim();
  if (!trimmed.startsWith(OFFLINE_SMS_PACKET_PREFIX)) {
    throw new Error("Packet must start with MOE1:");
  }
  if (trimmed.length > MAX_SMS_PACKET_CHARS) {
    throw new Error("Offline SMS packet exceeds max allowed length");
  }
  const wireStr = decodeUtf8(base64UrlToBytes(trimmed.slice(OFFLINE_SMS_PACKET_PREFIX.length)));
  const parsed = JSON.parse(wireStr) as Record<string, unknown>;
  if (
    parsed.v !== 1 ||
    typeof parsed.r !== "string" ||
    typeof parsed.q !== "number" ||
    !Number.isInteger(parsed.q) ||
    parsed.q < 1 ||
    typeof parsed.n !== "string" ||
    typeof parsed.c !== "string" ||
    typeof parsed.m !== "string"
  ) {
    throw new Error("Malformed offline SMS packet");
  }
  const cleanRoom = opts.expectedRoomCode.trim().toUpperCase();
  if (parsed.r !== cleanRoom) {
    throw new Error(`Packet belongs to room ${parsed.r}, expected ${cleanRoom}`);
  }
  if (opts.minExpectedSeq && parsed.q <= opts.minExpectedSeq) {
    throw new Error("Replayed or duplicate offline packet rejected");
  }
  const { encKey, macKey } = deriveMobileCompatKeys(cleanRoom, opts.passphrase);
  const nonce = base64UrlToBytes(parsed.n);
  const ct = base64UrlToBytes(parsed.c);
  const tag = base64UrlToBytes(parsed.m);
  if (nonce.length !== 16 || tag.length !== 32) {
    throw new Error("Invalid nonce/MAC tag size");
  }
  const aadPrefix = encodeUtf8(`MOE1|${cleanRoom}|${parsed.q}|`);
  const macInput = new Uint8Array(aadPrefix.length + nonce.length + ct.length);
  macInput.set(aadPrefix, 0);
  macInput.set(nonce, aadPrefix.length);
  macInput.set(ct, aadPrefix.length + nonce.length);
  if (!constantTimeEqual(tag, hmacSha256(macKey, macInput))) {
    throw new Error("Verification failed — wrong passphrase or tampered packet");
  }
  const inner = JSON.parse(decodeUtf8(xorKeystream(encKey, nonce, ct))) as {
    s?: string;
    t?: string;
    ts?: number;
  };
  return {
    v: 1,
    roomCode: cleanRoom,
    senderName: String(inner.s || "Peer"),
    seq: parsed.q,
    text: String(inner.t || ""),
    sentAt: typeof inner.ts === "number" ? inner.ts : Date.now(),
  };
}

/**
 * Builds an OS `sms:` deep-link for sending an encrypted MOE1 packet without internet.
 */
export function buildOfflineSmsUri(packet: string, recipientPhone = ""): string {
  const cleanPhone = recipientPhone.replace(/[^\d+*#]/g, "");
  return `sms:${cleanPhone}?body=${encodeURIComponent(packet.trim())}`;
}

/**
 * Prevents multi-hop mesh relay forwarding loops and decrements TTL safely.
 */
export function createMeshDeduper(maxEntries = 1000) {
  const seen = new Set<string>();
  return {
    markAndCheckNew(msgId: string): boolean {
      if (!msgId || seen.has(msgId)) return false;
      seen.add(msgId);
      if (seen.size > maxEntries) {
        const first = seen.values().next().value;
        if (first) seen.delete(first);
      }
      return true;
    },
    reset() {
      seen.clear();
    },
  };
}

export function forwardMeshRelayFrame(frame: MeshRelayEnvelope): MeshRelayEnvelope | null {
  if (frame.ttl <= 1 || frame.hops >= MAX_MESH_HOPS) {
    return null;
  }
  return {
    ...frame,
    ttl: frame.ttl - 1,
    hops: frame.hops + 1,
  };
}
