import { webcrypto } from "node:crypto";
import {
  applyAudioOutputSink,
  clampSpeakerVolume,
  classifyAudioOutputDevice,
  pickPreferredOutputDevice,
  toAudioOutputDeviceList,
} from "@/lib/comm/audio-output";
import {
  computeSafetyFingerprint,
  createReplayGuard,
  decryptLocalVault,
  decryptOfflinePacket,
  deriveSessionKey,
  encryptLocalVault,
  encryptOfflinePacket,
  generateEphemeralKeyPair,
  pruneExpiredOfflineMessages,
} from "@/lib/offline-chat/crypto";
import {
  createRateLimiter,
  decodeHandshakeSignal,
  encodeHandshakeSignal,
  MAX_OFFLINE_FRAME_BYTES,
  validateOfflineWireFrame,
} from "@/lib/offline-chat/p2p-transport";
import {
  buildOfflineSmsUri,
  computeSmsPacketSafetyNumber,
  createMeshDeduper,
  decryptOfflineSmsPacket,
  encryptOfflineSmsPacket,
  forwardMeshRelayFrame,
  MAX_MESH_HOPS,
  OFFLINE_SMS_PACKET_PREFIX,
} from "@/lib/offline-chat/long-range";

beforeAll(() => {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    Object.defineProperty(globalThis, "crypto", {
      value: webcrypto,
      configurable: true,
    });
  }
});

describe("Audio Output & Speaker Selection", () => {
  it("classifies speaker, earpiece, headset, and bluetooth devices accurately", () => {
    expect(classifyAudioOutputDevice("Phone Earpiece (Internal)", "ear-1")).toBe("earpiece");
    expect(classifyAudioOutputDevice("AirPods Pro Hands-Free", "bt-1")).toBe("bluetooth");
    expect(classifyAudioOutputDevice("Wired USB-C Headset", "hs-1")).toBe("headphones");
    expect(classifyAudioOutputDevice("Realtek High Definition Speaker", "spk-1")).toBe("speaker");
    expect(classifyAudioOutputDevice("Unknown DAC", "xyz-1")).toBe("custom");
  });

  it("picks preferred loudspeaker vs earpiece output route", () => {
    const devices = toAudioOutputDeviceList([
      { deviceId: "default", kind: "audiooutput", label: "System Default" },
      { deviceId: "spk-1", kind: "audiooutput", label: "Built-in Speakerphone" },
      { deviceId: "ear-1", kind: "audiooutput", label: "Handset Earpiece" },
    ] as MediaDeviceInfo[]);

    expect(pickPreferredOutputDevice(devices, "loudspeaker")?.deviceId).toBe("spk-1");
    expect(pickPreferredOutputDevice(devices, "earpiece")?.deviceId).toBe("ear-1");
  });

  it("clamps speaker volume cleanly between 0 and 1", () => {
    expect(clampSpeakerVolume(-0.4)).toBe(0);
    expect(clampSpeakerVolume(1.8)).toBe(1);
    expect(clampSpeakerVolume(0.45)).toBe(0.45);
    expect(clampSpeakerVolume(Number.NaN)).toBe(1);
  });

  it("calls setSinkId when supported and returns unsupported gracefully otherwise", async () => {
    const setSinkId = jest.fn().mockResolvedValue(undefined);
    const elSupported = { setSinkId } as unknown as HTMLMediaElement;
    const resOk = await applyAudioOutputSink(elSupported, "ear-1");
    expect(resOk.ok).toBe(true);
    expect(setSinkId).toHaveBeenCalledWith("ear-1");

    const elUnsupported = {} as HTMLMediaElement;
    const resFail = await applyAudioOutputSink(elUnsupported, "ear-1");
    expect(resFail.ok).toBe(false);
    expect(resFail.reason).toBe("unsupported");
  });
});

describe("Offline Chat E2EE Crypto & Vault", () => {
  it("performs ECDH P-256 + HKDF key agreement, SAS fingerprint, and AES-GCM round-trip", async () => {
    const alice = await generateEphemeralKeyPair();
    const bob = await generateEphemeralKeyPair();
    const roomId = "room_test_123";

    const aliceKey = await deriveSessionKey(alice.privateKey, bob.publicJwk, roomId, "9876");
    const bobKey = await deriveSessionKey(bob.privateKey, alice.publicJwk, roomId, "9876");

    const sasA = await computeSafetyFingerprint(alice.publicJwk, bob.publicJwk, roomId);
    const sasB = await computeSafetyFingerprint(bob.publicJwk, alice.publicJwk, roomId);
    expect(sasA.digits).toMatch(/^\d{3} \d{3}$/);
    expect(sasA).toEqual(sasB);

    const env = await encryptOfflinePacket(aliceKey, "Hello completely offline!", {
      roomId,
      senderId: "alice",
      seq: 1,
      msgId: "m1",
    });
    const plain = await decryptOfflinePacket(bobKey, env);
    expect(plain).toBe("Hello completely offline!");

    // Tampered ciphertext or metadata must reject
    await expect(
      decryptOfflinePacket(bobKey, { ...env, seq: 2 })
    ).rejects.toThrow();

    // Wrong room PIN derives different key and must fail decryption
    const wrongKey = await deriveSessionKey(bob.privateKey, alice.publicJwk, roomId, "0000");
    await expect(decryptOfflinePacket(wrongKey, env)).rejects.toThrow();
  });

  it("enforces replay protection (monotonic seq & unique msgId)", () => {
    const guard = createReplayGuard();
    expect(guard.accept("peerA", 1, "id1")).toBe(true);
    expect(guard.accept("peerA", 1, "id1")).toBe(false);
    expect(guard.accept("peerA", 1, "id2")).toBe(false);
    expect(guard.accept("peerA", 2, "id1")).toBe(false);
    expect(guard.accept("peerA", 2, "id2")).toBe(true);
    expect(guard.accept("peerB", 1, "id3")).toBe(true);
  });

  it("encrypts and decrypts local offline vault with PBKDF2-SHA256 + AES-GCM", async () => {
    const blob = await encryptLocalVault(JSON.stringify([{ id: "r1", messages: [] }]), "pass99");
    const parsed = JSON.parse(await decryptLocalVault(blob, "pass99"));
    expect(parsed[0].id).toBe("r1");
    await expect(decryptLocalVault(blob, "wrongpass")).rejects.toThrow();
  });

  it("prunes expired offline messages per burn policy", () => {
    const now = 1_700_000_000_000;
    const msgs = [
      { id: "old", createdAt: now - 2 * 3600 * 1000 },
      { id: "fresh", createdAt: now - 10 * 60 * 1000 },
    ];
    expect(pruneExpiredOfflineMessages(msgs, "1h", now)).toHaveLength(1);
    expect(pruneExpiredOfflineMessages(msgs, "on_disconnect", now, true)).toHaveLength(0);
    expect(pruneExpiredOfflineMessages(msgs, "off", now, true)).toHaveLength(2);
  });
});

describe("Offline Chat Handshake & Frame Guards", () => {
  it("encodes/decodes valid MO1 handshake signals and rejects malformed inputs", async () => {
    const pair = await generateEphemeralKeyPair();
    const signal = encodeHandshakeSignal({
      v: 1,
      kind: "offer",
      roomId: "room_lan_1",
      roomName: "Office LAN",
      peerId: "peer_1",
      displayName: "Laptop",
      pubJwk: pair.publicJwk,
      sdp: "v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n",
      requiresPin: true,
      burnPolicy: "on_disconnect",
      createdAt: 123456,
    });
    expect(signal.startsWith("MO1:")).toBe(true);
    const decoded = decodeHandshakeSignal(signal);
    expect(decoded.roomId).toBe("room_lan_1");
    expect(decoded.requiresPin).toBe(true);

    expect(() => decodeHandshakeSignal("INVALID:123")).toThrow();
  });

  it("rejects oversized frames, prototype pollution keys, and rate bursts", () => {
    const huge = JSON.stringify({ type: "ping", ts: 1, pad: "a".repeat(MAX_OFFLINE_FRAME_BYTES) });
    expect(validateOfflineWireFrame(huge)).toBeNull();

    const protoRaw = '{"type":"ping","ts":1,"__proto__":{"polluted":true}}';
    expect(validateOfflineWireFrame(protoRaw)).toBeNull();

    const valid = JSON.stringify({ type: "ping", ts: 42 });
    expect(validateOfflineWireFrame(valid)).toEqual({ type: "ping", ts: 42 });

    const limiter = createRateLimiter(2, 5000);
    expect(limiter.allow(1000)).toBe(true);
    expect(limiter.allow(1001)).toBe(true);
    expect(limiter.allow(1002)).toBe(false);
    expect(limiter.allow(7000)).toBe(true);
  });

  it("encrypts, verifies, rejects replay/tamper, and builds SMS links for long-range MOE1 packets", () => {
    const packet = encryptOfflineSmsPacket({
      roomCode: "OFF-7C9A",
      passphrase: "secret-pin-42",
      senderName: "Arafat",
      seq: 3,
      text: "Reach me offline via carrier SMS.",
    });
    expect(packet.startsWith(OFFLINE_SMS_PACKET_PREFIX)).toBe(true);
    expect(computeSmsPacketSafetyNumber("OFF-7C9A", "secret-pin-42")).toMatch(/^\d{3} \d{3}$/);

    const decoded = decryptOfflineSmsPacket({
      packet,
      expectedRoomCode: "off-7c9a",
      passphrase: "secret-pin-42",
      minExpectedSeq: 2,
    });
    expect(decoded.roomCode).toBe("OFF-7C9A");
    expect(decoded.senderName).toBe("Arafat");
    expect(decoded.seq).toBe(3);
    expect(decoded.text).toBe("Reach me offline via carrier SMS.");

    expect(() =>
      decryptOfflineSmsPacket({
        packet,
        expectedRoomCode: "OFF-7C9A",
        passphrase: "secret-pin-42",
        minExpectedSeq: 3,
      })
    ).toThrow(/Replayed/i);

    expect(() =>
      decryptOfflineSmsPacket({
        packet,
        expectedRoomCode: "OFF-7C9A",
        passphrase: "wrong-pin",
      })
    ).toThrow(/Verification failed/i);

    const tampered = packet.slice(0, -3) + (packet.endsWith("AAA") ? "BBB" : "AAA");
    expect(() =>
      decryptOfflineSmsPacket({
        packet: tampered,
        expectedRoomCode: "OFF-7C9A",
        passphrase: "secret-pin-42",
      })
    ).toThrow();

    const uri = buildOfflineSmsUri(packet, "+880 1711-000000");
    expect(uri.startsWith("sms:+8801711000000?body=")).toBe(true);
    expect(decodeURIComponent(uri.split("?body=")[1])).toBe(packet);
  });

  it("deduplicates and decrements TTL cleanly across multi-hop mesh relays", () => {
    const deduper = createMeshDeduper(50);
    expect(deduper.markAndCheckNew("msg-1")).toBe(true);
    expect(deduper.markAndCheckNew("msg-1")).toBe(false);
    expect(deduper.markAndCheckNew("msg-2")).toBe(true);

    const hop1 = forwardMeshRelayFrame({
      type: "mesh_relay",
      ttl: 3,
      hops: 0,
      originId: "peer-a",
      originName: "Arafat",
      envelope: {
        v: 1,
        roomId: "room-mesh-1",
        senderId: "peer-a",
        seq: 1,
        msgId: "msg-1",
        iv: "iv",
        ct: "ct",
      },
    });
    expect(hop1).not.toBeNull();
    expect(hop1!.ttl).toBe(2);
    expect(hop1!.hops).toBe(1);

    expect(
      forwardMeshRelayFrame({
        ...hop1!,
        ttl: 1,
        hops: MAX_MESH_HOPS,
      })
    ).toBeNull();
  });
});
