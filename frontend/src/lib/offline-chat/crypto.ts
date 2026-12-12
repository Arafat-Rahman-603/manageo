export type OfflineBurnPolicy = "off" | "on_disconnect" | "1h" | "24h";

export interface OfflineCipherEnvelope {
  v: 1;
  roomId: string;
  senderId: string;
  seq: number;
  msgId: string;
  iv: string; // base64url
  ct: string; // base64url
}

export interface OfflineSafetyFingerprint {
  digits: string; // e.g. "482 917"
  badges: string[]; // 4 verification tags
}

export interface OfflineVaultEnvelope {
  v: 1;
  salt: string;
  iv: string;
  ct: string;
}

const FINGERPRINT_WORDS = [
  "Anchor",
  "Beacon",
  "Cipher",
  "Delta",
  "Ember",
  "Falcon",
  "Granite",
  "Harbor",
  "Indigo",
  "Jasper",
  "Keystone",
  "Lantern",
  "Marble",
  "Nebula",
  "Orbit",
  "Prism",
] as const;

const VAULT_PBKDF2_ITERATIONS = 150_000;

function requireCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error("Web Crypto API (SubtleCrypto) is unavailable in this environment");
  }
  return c;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(input: string): Uint8Array {
  const clean = input.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(clean)) {
    throw new Error("Invalid base64url payload");
  }
  const padded = clean.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (clean.length % 4)) % 4);
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(padded, "base64"));
  }
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function canonicalPubJwkString(jwk: JsonWebKey): string {
  return `${jwk.kty || ""}|${jwk.crv || ""}|${jwk.x || ""}|${jwk.y || ""}`;
}

export function randomOfflineId(prefix = "off"): string {
  const c = requireCrypto();
  const buf = new Uint8Array(12);
  c.getRandomValues(buf);
  return `${prefix}_${bytesToBase64Url(buf)}`;
}

export async function generateEphemeralKeyPair(): Promise<{
  publicJwk: JsonWebKey;
  privateKey: CryptoKey;
}> {
  const c = requireCrypto();
  const pair = await c.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"]
  );
  const publicJwk = await c.subtle.exportKey("jwk", pair.publicKey);
  return {
    publicJwk: {
      kty: publicJwk.kty,
      crv: publicJwk.crv,
      x: publicJwk.x,
      y: publicJwk.y,
    },
    privateKey: pair.privateKey,
  };
}

/**
 * Derives an AES-256-GCM session key using ECDH P-256 shared secret + HKDF-SHA256
 * salted with SHA-256("manageo-offline-v1:" + roomId + ":" + pin).
 */
export async function deriveSessionKey(
  privateKey: CryptoKey,
  peerPublicJwk: JsonWebKey,
  roomId: string,
  pin = ""
): Promise<CryptoKey> {
  const c = requireCrypto();
  if (
    peerPublicJwk.kty !== "EC" ||
    peerPublicJwk.crv !== "P-256" ||
    typeof peerPublicJwk.x !== "string" ||
    typeof peerPublicJwk.y !== "string"
  ) {
    throw new Error("Invalid peer ECDH public key");
  }
  const peerKey = await c.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: peerPublicJwk.x,
      y: peerPublicJwk.y,
      ext: true,
    },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const sharedBits = await c.subtle.deriveBits(
    { name: "ECDH", public: peerKey },
    privateKey,
    256
  );
  const ikm = await c.subtle.importKey("raw", sharedBits, "HKDF", false, [
    "deriveKey",
  ]);
  const saltDigest = await c.subtle.digest(
    "SHA-256",
    toArrayBuffer(encodeUtf8(`manageo-offline-v1:${roomId}:${pin.trim()}`))
  );
  const infoBytes = encodeUtf8(`manageo-offline-session:${roomId}`);
  return c.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: saltDigest,
      info: toArrayBuffer(infoBytes),
    },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Deterministic order-independent Safety Verification Fingerprint (SAS)
 * so both peers see the exact same 6 digits + 4 verification tags when uncompromised.
 */
export async function computeSafetyFingerprint(
  localPubJwk: JsonWebKey,
  remotePubJwk: JsonWebKey,
  roomId: string
): Promise<OfflineSafetyFingerprint> {
  const c = requireCrypto();
  const a = canonicalPubJwkString(localPubJwk);
  const b = canonicalPubJwkString(remotePubJwk);
  const ordered = a <= b ? `${a}::${b}` : `${b}::${a}`;
  const digestBuf = await c.subtle.digest(
    "SHA-256",
    toArrayBuffer(encodeUtf8(`manageo-sas-v1|${roomId}|${ordered}`))
  );
  const bytes = new Uint8Array(digestBuf);
  const num =
    ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const code6 = String(num % 1_000_000).padStart(6, "0");
  const digits = `${code6.slice(0, 3)} ${code6.slice(3, 6)}`;
  const badges = [
    FINGERPRINT_WORDS[bytes[4] % FINGERPRINT_WORDS.length],
    FINGERPRINT_WORDS[bytes[5] % FINGERPRINT_WORDS.length],
    FINGERPRINT_WORDS[bytes[6] % FINGERPRINT_WORDS.length],
    FINGERPRINT_WORDS[bytes[7] % FINGERPRINT_WORDS.length],
  ];
  return { digits, badges };
}

function buildPacketAad(meta: {
  roomId: string;
  senderId: string;
  seq: number;
  msgId: string;
}): ArrayBuffer {
  return toArrayBuffer(
    encodeUtf8(`${meta.roomId}|${meta.senderId}|${meta.seq}|${meta.msgId}`)
  );
}

export async function encryptOfflinePacket(
  key: CryptoKey,
  plaintext: string,
  meta: { roomId: string; senderId: string; seq: number; msgId: string }
): Promise<OfflineCipherEnvelope> {
  const c = requireCrypto();
  const iv = new Uint8Array(12);
  c.getRandomValues(iv);
  const encrypted = await c.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: buildPacketAad(meta),
      tagLength: 128,
    },
    key,
    toArrayBuffer(encodeUtf8(plaintext))
  );
  return {
    v: 1,
    roomId: meta.roomId,
    senderId: meta.senderId,
    seq: meta.seq,
    msgId: meta.msgId,
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(new Uint8Array(encrypted)),
  };
}

export async function decryptOfflinePacket(
  key: CryptoKey,
  env: OfflineCipherEnvelope
): Promise<string> {
  const c = requireCrypto();
  if (
    env.v !== 1 ||
    typeof env.roomId !== "string" ||
    typeof env.senderId !== "string" ||
    typeof env.seq !== "number" ||
    !Number.isInteger(env.seq) ||
    env.seq < 1 ||
    typeof env.msgId !== "string"
  ) {
    throw new Error("Malformed offline cipher envelope");
  }
  const iv = base64UrlToBytes(env.iv);
  const ct = base64UrlToBytes(env.ct);
  if (iv.length !== 12 || ct.length < 16) {
    throw new Error("Invalid AES-GCM envelope dimensions");
  }
  const decrypted = await c.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: buildPacketAad(env),
      tagLength: 128,
    },
    key,
    toArrayBuffer(ct)
  );
  return decodeUtf8(new Uint8Array(decrypted));
}

/**
 * Enforces strictly monotonic sequence numbers per sender and blocks duplicate msgIds.
 */
export function createReplayGuard() {
  const lastSeqBySender = new Map<string, number>();
  const seenMsgIds = new Set<string>();

  return {
    accept(senderId: string, seq: number, msgId: string): boolean {
      if (!senderId || !msgId || !Number.isInteger(seq) || seq < 1) {
        return false;
      }
      if (seenMsgIds.has(msgId)) return false;
      const prev = lastSeqBySender.get(senderId) ?? 0;
      if (seq <= prev) return false;
      lastSeqBySender.set(senderId, seq);
      seenMsgIds.add(msgId);
      if (seenMsgIds.size > 2000) {
        const oldest = seenMsgIds.values().next().value;
        if (oldest) seenMsgIds.delete(oldest);
      }
      return true;
    },
    reset(): void {
      lastSeqBySender.clear();
      seenMsgIds.clear();
    },
  };
}

async function deriveVaultKey(
  passcode: string,
  salt: Uint8Array,
  usage: ("encrypt" | "decrypt")[]
): Promise<CryptoKey> {
  const c = requireCrypto();
  const baseKey = await c.subtle.importKey(
    "raw",
    toArrayBuffer(encodeUtf8(passcode)),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return c.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      iterations: VAULT_PBKDF2_ITERATIONS,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    usage
  );
}

/**
 * Encrypts the offline chat local vault using PBKDF2-SHA256 (150k iters) + AES-256-GCM.
 */
export async function encryptLocalVault(
  payloadJson: string,
  passcode: string
): Promise<string> {
  const c = requireCrypto();
  if (!passcode || passcode.length < 4) {
    throw new Error("Vault passcode must be at least 4 characters");
  }
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  c.getRandomValues(salt);
  c.getRandomValues(iv);
  const key = await deriveVaultKey(passcode, salt, ["encrypt"]);
  const ct = await c.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(encodeUtf8(payloadJson))
  );
  const env: OfflineVaultEnvelope = {
    v: 1,
    salt: bytesToBase64Url(salt),
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(new Uint8Array(ct)),
  };
  return JSON.stringify(env);
}

export async function decryptLocalVault(
  vaultBlob: string,
  passcode: string
): Promise<string> {
  const c = requireCrypto();
  const parsed = JSON.parse(vaultBlob) as Partial<OfflineVaultEnvelope>;
  if (
    parsed.v !== 1 ||
    typeof parsed.salt !== "string" ||
    typeof parsed.iv !== "string" ||
    typeof parsed.ct !== "string"
  ) {
    throw new Error("Invalid offline vault format");
  }
  const salt = base64UrlToBytes(parsed.salt);
  const iv = base64UrlToBytes(parsed.iv);
  const ct = base64UrlToBytes(parsed.ct);
  const key = await deriveVaultKey(passcode, salt, ["decrypt"]);
  const plain = await c.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(ct)
  );
  return decodeUtf8(new Uint8Array(plain));
}

export function pruneExpiredOfflineMessages<T extends { createdAt: number }>(
  messages: ReadonlyArray<T>,
  policy: OfflineBurnPolicy,
  nowMs = Date.now(),
  disconnected = false
): T[] {
  if (policy === "off") return [...messages];
  if (policy === "on_disconnect") {
    return disconnected ? [] : [...messages];
  }
  const maxAgeMs = policy === "1h" ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  return messages.filter((m) => nowMs - m.createdAt <= maxAgeMs);
}
