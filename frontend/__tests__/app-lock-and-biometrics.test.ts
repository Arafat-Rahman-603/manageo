import {
  sanitizePreferencesForClient,
  sanitizeUserForClient,
} from "@/lib/sanitize-preferences";
import {
  detectBiometricCapabilities,
  getDeviceName,
} from "@/lib/biometric-bridge";

describe("App Lock, Biometrics & Client Preference Sanitization", () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).navigator;
  });

  it("strips sensitive hashes and WebAuthn public keys in sanitizePreferencesForClient", () => {
    const sanitized = sanitizePreferencesForClient({
      theme: "dark",
      modules: new Map([
        ["tasks", true],
        ["vault", true],
      ]),
      vaultSettings: {
        vaultPasswordHash: "$2a$12$secret",
        lockTimeoutMinutes: 5,
      },
      sectionSecurity: {
        passwordHash: "$2a$12$secsecret",
        lockedSections: ["money"],
      },
      appLockSettings: {
        isEnabled: true,
        appLockPinHash: "$2a$12$pinsecret",
      },
      biometricSettings: {
        publicKey: "raw-cose-key",
        credentialId: "legacy-cred",
        counter: 12,
        transports: ["internal"],
        credentials: [
          { credentialId: "cred-1", deviceName: "MacBook Pro" },
          { credentialId: "", deviceName: "Invalid" },
        ],
      },
      aiSettings: {
        encryptedCustomApiKey: "enc-key-blob",
        preferredModel: "gemini-4-hydrogen",
      },
    });

    const vs = sanitized.vaultSettings as Record<string, unknown>;
    expect(vs.vaultPasswordHash).toBeUndefined();
    expect(vs.isInitialized).toBe(true);

    const ss = sanitized.sectionSecurity as Record<string, unknown>;
    expect(ss.passwordHash).toBeUndefined();
    expect(ss.isInitialized).toBe(true);

    const al = sanitized.appLockSettings as Record<string, unknown>;
    expect(al.appLockPinHash).toBeUndefined();
    expect(al.hasCustomPin).toBe(true);

    const bio = sanitized.biometricSettings as Record<string, unknown>;
    expect(bio.publicKey).toBeUndefined();
    expect(bio.credentialId).toBeUndefined();
    expect(bio.counter).toBeUndefined();
    expect(bio.transports).toBeUndefined();
    expect(bio.isEnrolled).toBe(true);
    expect(bio.credentials).toEqual([
      { credentialId: "cred-1", deviceName: "MacBook Pro", enrolledAt: undefined },
    ]);

    const ai = sanitized.aiSettings as Record<string, unknown>;
    expect(ai.encryptedCustomApiKey).toBeUndefined();
    expect(ai.hasCustomApiKey).toBe(true);
    expect(sanitized.modules).toEqual({ tasks: true, vault: true });
  });

  it("strips passwordHash from sanitizeUserForClient output", () => {
    const safeUser = sanitizeUserForClient({
      _id: "u-1",
      name: "Alice",
      email: "alice@example.com",
      passwordHash: "$2a$12$never-leak",
      preferences: {
        appLockSettings: { appLockPinHash: "secret" },
      },
    });

    expect(safeUser).not.toBeNull();
    expect(safeUser?.passwordHash).toBeUndefined();
    expect(
      (safeUser?.preferences as Record<string, Record<string, unknown>>)?.appLockSettings
        ?.appLockPinHash
    ).toBeUndefined();
    expect(
      (safeUser?.preferences as Record<string, Record<string, unknown>>)?.appLockSettings
        ?.hasCustomPin
    ).toBe(true);
  });

  it("reports device names cleanly and detects SSR/browser biometric capabilities", async () => {
    expect(getDeviceName()).toBe("Personal Device");

    (globalThis as Record<string, unknown>).navigator = {
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    };
    expect(getDeviceName()).toBe("Windows PC");

    const ssrCap = await detectBiometricCapabilities();
    expect(ssrCap.supported).toBe(false);
    expect(ssrCap.isNative).toBe(false);

    (globalThis as Record<string, unknown>).window = {
      ManageoNativeBiometrics: {
        isAvailable: async () => ({
          available: true,
          biometryType: "BiometricPrompt",
          strictBiometricOnly: true,
        }),
      },
    };
    const nativeCap = await detectBiometricCapabilities();
    expect(nativeCap.supported).toBe(true);
    expect(nativeCap.isNative).toBe(true);
    expect(nativeCap.canEnforceStrictBiometricWithoutPIN).toBe(true);
  });
});
