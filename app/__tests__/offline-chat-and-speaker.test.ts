import appConfig from "../app.json";
import { buildMobileCallAudioMode } from "../src/utils/callAudio";
import {
  computeOfflineSafetyNumber,
  decryptOfflineMobilePacket,
  encryptOfflineMobilePacket,
  hmacSha256,
  pbkdf2Sha256,
  pruneMobileOfflineMessages,
  sha256Bytes,
  utf8ToBytes,
} from "../src/utils/offlineCrypto";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("Mobile Call Speaker / Earpiece Routing", () => {
  it("sets playThroughEarpieceAndroid cleanly based on speaker mode", () => {
    const loud = buildMobileCallAudioMode("loudspeaker");
    expect(loud.playThroughEarpieceAndroid).toBe(false);
    expect(loud.playsInSilentModeIOS).toBe(true);

    const ear = buildMobileCallAudioMode("earpiece");
    expect(ear.playThroughEarpieceAndroid).toBe(true);
    expect(ear.allowsRecordingIOS).toBe(true);
  });
});

describe("Mobile Offline E2EE Crypto (MOE1)", () => {
  it("matches NIST FIPS 180-4 SHA-256 and RFC 4231 HMAC-SHA256 vectors", () => {
    // NIST SHA-256("abc")
    expect(toHex(sha256Bytes(utf8ToBytes("abc")))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );

    // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
    expect(
      toHex(
        hmacSha256(
          utf8ToBytes("Jefe"),
          utf8ToBytes("what do ya want for nothing?")
        )
      )
    ).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");

    const derived = pbkdf2Sha256(utf8ToBytes("pass"), utf8ToBytes("salt"), 50);
    expect(derived.length).toBe(32);
  });

  it("encrypts and decrypts MOE1 packets, enforces PIN, HMAC, room & replay protection", () => {
    const pkt = encryptOfflineMobilePacket({
      roomCode: "OFF-9A2B",
      passphrase: "my-secret-pin",
      senderName: "Arafat",
      seq: 1,
      text: "Offline hello without internet!",
    });
    expect(pkt.startsWith("MOE1:")).toBe(true);

    const safety = computeOfflineSafetyNumber("OFF-9A2B", "my-secret-pin");
    expect(safety).toMatch(/^\d{3} \d{3}$/);

    const dec = decryptOfflineMobilePacket({
      packet: pkt,
      expectedRoomCode: "off-9a2b",
      passphrase: "my-secret-pin",
      minExpectedSeq: 0,
    });
    expect(dec.text).toBe("Offline hello without internet!");
    expect(dec.senderName).toBe("Arafat");
    expect(dec.seq).toBe(1);

    // Replay rejected
    expect(() =>
      decryptOfflineMobilePacket({
        packet: pkt,
        expectedRoomCode: "OFF-9A2B",
        passphrase: "my-secret-pin",
        minExpectedSeq: 1,
      })
    ).toThrow(/Replay/i);

    // Wrong passphrase rejected
    expect(() =>
      decryptOfflineMobilePacket({
        packet: pkt,
        expectedRoomCode: "OFF-9A2B",
        passphrase: "wrong-pin",
      })
    ).toThrow(/Authentication failed/i);

    // Wrong room rejected
    expect(() =>
      decryptOfflineMobilePacket({
        packet: pkt,
        expectedRoomCode: "OTHER-ROOM",
        passphrase: "my-secret-pin",
      })
    ).toThrow(/belongs to room/i);

    // Tampered character in payload rejected
    const tampered = pkt.slice(0, -3) + (pkt.endsWith("AAA") ? "BBB" : "AAA");
    expect(() =>
      decryptOfflineMobilePacket({
        packet: tampered,
        expectedRoomCode: "OFF-9A2B",
        passphrase: "my-secret-pin",
      })
    ).toThrow();
  });

  it("prunes expired mobile offline messages per policy", () => {
    const now = 1_700_000_000_000;
    const list = [
      { id: "1", createdAt: now - 3600 * 1000 * 3 },
      { id: "2", createdAt: now - 600 * 1000 },
    ];
    expect(pruneMobileOfflineMessages(list, "1h", now)).toHaveLength(1);
    expect(pruneMobileOfflineMessages(list, "24h", now)).toHaveLength(2);
  });

  it("configures official Manageo branding and versionCode >= 3 in app.json", () => {
    const expo = appConfig.expo;
    expect(expo.icon).toBe("./assets/icon.png");
    expect(expo.splash?.image).toBe("./assets/icon.png");
    expect(expo.android?.adaptiveIcon?.foregroundImage).toBe(
      "./assets/adaptive-icon.png"
    );
    expect(Number(expo.android?.versionCode)).toBeGreaterThanOrEqual(3);
  });
});
