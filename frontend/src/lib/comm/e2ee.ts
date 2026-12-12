"use client";

import type { CommE2eePublicKeyJwk } from "./types";

const LOCAL_PRIV_PREFIX = "manageo_e2ee_priv_";
const LOCAL_PUB_PREFIX = "manageo_e2ee_pub_";

const memoryKeys = new Map<string, { priv: JsonWebKey; pub: CommE2eePublicKeyJwk }>();

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function isE2eeSupported(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    typeof globalThis.crypto !== "undefined" &&
    Boolean(globalThis.crypto.subtle)
  );
}

/**
 * Ensures the user has a persistent ECDH P-256 identity keypair in browser storage
 * and publishes the public JWK to `/api/comm/e2ee-key` if needed.
 */
export async function ensureUserE2eeIdentity(
  userId: string
): Promise<{ privateJwk: JsonWebKey; publicJwk: CommE2eePublicKeyJwk } | null> {
  if (!isE2eeSupported() || !userId) return null;

  const cached = memoryKeys.get(userId);
  if (cached) return { privateJwk: cached.priv, publicJwk: cached.pub };

  if (typeof window !== "undefined") {
    try {
      const rawPriv = window.localStorage.getItem(`${LOCAL_PRIV_PREFIX}${userId}`);
      const rawPub = window.localStorage.getItem(`${LOCAL_PUB_PREFIX}${userId}`);
      if (rawPriv && rawPub) {
        const privateJwk = JSON.parse(rawPriv) as JsonWebKey;
        const publicJwk = JSON.parse(rawPub) as CommE2eePublicKeyJwk;
        memoryKeys.set(userId, { priv: privateJwk, pub: publicJwk });
        return { privateJwk, publicJwk };
      }
    } catch {
      // Fall through to regenerate
    }
  }

  try {
    const keyPair = await globalThis.crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"]
    );
    const privateJwk = await globalThis.crypto.subtle.exportKey("jwk", keyPair.privateKey);
    const exportedPub = await globalThis.crypto.subtle.exportKey("jwk", keyPair.publicKey);
    const publicJwk: CommE2eePublicKeyJwk = {
      kty: "EC",
      crv: "P-256",
      x: String(exportedPub.x || ""),
      y: String(exportedPub.y || ""),
    };
    memoryKeys.set(userId, { priv: privateJwk, pub: publicJwk });
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(`${LOCAL_PRIV_PREFIX}${userId}`, JSON.stringify(privateJwk));
        window.localStorage.setItem(`${LOCAL_PUB_PREFIX}${userId}`, JSON.stringify(publicJwk));
      } catch {
        // Ignore storage quota errors
      }
    }
    return { privateJwk, publicJwk };
  } catch {
    return null;
  }
}

export async function deriveSharedAesKey(
  myPrivateJwk: JsonWebKey,
  peerPublicJwk: CommE2eePublicKeyJwk,
  conversationId: string
): Promise<CryptoKey | null> {
  if (!isE2eeSupported()) return null;
  try {
    const privKey = await globalThis.crypto.subtle.importKey(
      "jwk",
      myPrivateJwk,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"]
    );
    const pubKey = await globalThis.crypto.subtle.importKey(
      "jwk",
      { ...peerPublicJwk, ext: true },
      { name: "ECDH", namedCurve: "P-256" },
      false,
      []
    );
    const sharedBits = await globalThis.crypto.subtle.deriveBits(
      { name: "ECDH", public: pubKey },
      privKey,
      256
    );
    const hkdfKey = await globalThis.crypto.subtle.importKey(
      "raw",
      sharedBits,
      "HKDF",
      false,
      ["deriveKey"]
    );
    const salt = new TextEncoder().encode(`manageo-e2ee-v1:${conversationId}`);
    return await globalThis.crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt,
        info: new TextEncoder().encode("chat-message-aes-gcm"),
      },
      hkdfKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  } catch {
    return null;
  }
}

export async function encryptE2eeText(
  aesKey: CryptoKey,
  plaintext: string
): Promise<{ ciphertext: string; iv: string }> {
  const ivBytes = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuf = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: ivBytes },
    aesKey,
    encoded
  );
  return {
    ciphertext: `mgo_e2ee:${toBase64(new Uint8Array(cipherBuf))}`,
    iv: toBase64(ivBytes),
  };
}

export function isEncryptedPayload(text?: string | null): boolean {
  return typeof text === "string" && text.startsWith("mgo_e2ee:");
}

export async function decryptE2eeText(
  aesKey: CryptoKey,
  ciphertext: string,
  ivB64: string
): Promise<string | null> {
  if (!ciphertext.startsWith("mgo_e2ee:") || !ivB64) return null;
  try {
    const rawCipher = fromBase64(ciphertext.slice("mgo_e2ee:".length));
    const ivBytes = fromBase64(ivB64);
    const plainBuf = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ivBytes.buffer as ArrayBuffer },
      aesKey,
      rawCipher.buffer as ArrayBuffer
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    return null;
  }
}

export async function computeSafetyFingerprint(
  pubA: CommE2eePublicKeyJwk,
  pubB: CommE2eePublicKeyJwk
): Promise<string> {
  if (!isE2eeSupported()) return "UNAVAILABLE";
  const pair = [
    `${pubA.x}.${pubA.y}`,
    `${pubB.x}.${pubB.y}`,
  ].sort();
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(pair.join("|"))
  );
  const bytes = new Uint8Array(digest);
  const groups: string[] = [];
  for (let i = 0; i < 12; i += 2) {
    const num = ((bytes[i] << 8) | bytes[i + 1]) % 10000;
    groups.push(String(num).padStart(4, "0"));
  }
  return groups.join(" ");
}
