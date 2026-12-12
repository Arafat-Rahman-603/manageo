import { webcrypto } from "crypto";
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from "util";
import { selectBestSpeechVoice } from "@/lib/ai/voice-utils";
import { commRingtone } from "@/lib/comm/ringtone";
import {
  normalizeActiveCall,
  normalizeCallParticipantMedia,
} from "@/lib/comm/call-normalize";
import { EMOJI_CATEGORIES, searchEmojiCatalog } from "@/components/comm/EmojiPickerPopover";
import {
  computeSafetyFingerprint,
  decryptE2eeText,
  deriveSharedAesKey,
  encryptE2eeText,
  ensureUserE2eeIdentity,
  isEncryptedPayload,
} from "@/lib/comm/e2ee";

beforeAll(() => {
  if (!globalThis.TextEncoder) {
    Object.defineProperty(globalThis, "TextEncoder", {
      value: NodeTextEncoder,
      configurable: true,
    });
  }
  if (!globalThis.TextDecoder) {
    Object.defineProperty(globalThis, "TextDecoder", {
      value: NodeTextDecoder,
      configurable: true,
    });
  }
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, "crypto", {
      value: webcrypto,
      configurable: true,
    });
  }
});

describe("AI Voice Gender Priority, Ringtone Boost & Client E2EE", () => {
  it("prioritizes requested male/female voice even over higher-ranked opposite-gender neural voices", () => {
    const voices = [
      { name: "Google US English Female", lang: "en-US" },
      { name: "Microsoft Aria Online (Natural) - English (United States)", lang: "en-US" },
      { name: "Microsoft David Desktop", lang: "en-US" },
    ] as unknown as SpeechSynthesisVoice[];

    const pickedMale = selectBestSpeechVoice(voices, "en-US", "male");
    expect(pickedMale?.name).toContain("David");

    const pickedFemale = selectBestSpeechVoice(voices, "en-US", "female");
    expect(pickedFemale?.name).toContain("Aria");
  });

  it("initializes ringtone default volume at 1.0 for audible mobile/desktop alerts", () => {
    expect(commRingtone.getConfig().ringtoneVolume).toBe(1.0);
  });

  it("derives symmetric ECDH P-256 + AES-256-GCM keys and encrypts/decrypts messages end-to-end", async () => {
    const alice = await ensureUserE2eeIdentity("alice-test-e2ee");
    const bob = await ensureUserE2eeIdentity("bob-test-e2ee");
    expect(alice).not.toBeNull();
    expect(bob).not.toBeNull();

    // Cached repeat call returns normalized { privateJwk, publicJwk }
    const aliceAgain = await ensureUserE2eeIdentity("alice-test-e2ee");
    expect(aliceAgain?.publicJwk).toEqual(alice?.publicJwk);
    expect(aliceAgain?.privateJwk).toBeDefined();

    const aliceKey = await deriveSharedAesKey(
      alice!.privateJwk,
      bob!.publicJwk,
      "conv-e2ee-1"
    );
    const bobKey = await deriveSharedAesKey(
      bob!.privateJwk,
      alice!.publicJwk,
      "conv-e2ee-1"
    );
    const wrongConvKey = await deriveSharedAesKey(
      bob!.privateJwk,
      alice!.publicJwk,
      "conv-e2ee-other"
    );

    expect(aliceKey).not.toBeNull();
    expect(bobKey).not.toBeNull();

    const secretText = "Hello Arafat, E2EE works cleanly! 1234";
    const { ciphertext, iv } = await encryptE2eeText(aliceKey!, secretText);
    expect(isEncryptedPayload(ciphertext)).toBe(true);
    expect(isEncryptedPayload(secretText)).toBe(false);

    const decrypted = await decryptE2eeText(bobKey!, ciphertext, iv);
    expect(decrypted).toBe(secretText);

    const wrongConvDecrypt = await decryptE2eeText(wrongConvKey!, ciphertext, iv);
    expect(wrongConvDecrypt).toBeNull();

    const fpA = await computeSafetyFingerprint(alice!.publicJwk, bob!.publicJwk);
    const fpB = await computeSafetyFingerprint(bob!.publicJwk, alice!.publicJwk);
    expect(fpA).toBe(fpB);
    expect(fpA.split(" ")).toHaveLength(6);
  });

  it("provides categorized emojis and keyword search for chat & reactions", () => {
    expect(EMOJI_CATEGORIES.length).toBeGreaterThanOrEqual(7);
    const loveMatches = searchEmojiCatalog("love").map((entry) => entry.emoji);
    expect(loveMatches).toContain("❤️");
    const fireMatches = searchEmojiCatalog("fire").map((entry) => entry.emoji);
    expect(fireMatches).toContain("🔥");
  });

  it("normalizes call participant media safely when backend omits nested media or sends flat fields", () => {
    expect(normalizeCallParticipantMedia(undefined)).toEqual({
      audioEnabled: true,
      videoEnabled: false,
      screenSharing: false,
      handRaised: false,
    });

    expect(
      normalizeCallParticipantMedia({
        audioEnabled: false,
        videoEnabled: true,
        screenSharing: true,
        handRaised: true,
      })
    ).toEqual({
      audioEnabled: false,
      videoEnabled: true,
      screenSharing: true,
      handRaised: true,
    });

    const normalized = normalizeActiveCall({
      callId: "c1",
      roomCode: "mgo-1111-2222",
      title: "Test Call",
      mode: "audio",
      isGroup: false,
      hostId: "u1",
      hostName: "Alice",
      status: "active",
      startedAt: 1000,
      participants: [
        {
          userId: "u1",
          name: "Alice",
          joinedAt: 1000,
        } as unknown as import("@/lib/comm/types").CallParticipantDTO,
      ],
      invitedUserIds: ["u1", "u2"],
    });
    expect(normalized.participants[0].media).toEqual({
      audioEnabled: true,
      videoEnabled: false,
      screenSharing: false,
      handRaised: false,
    });
  });
});
