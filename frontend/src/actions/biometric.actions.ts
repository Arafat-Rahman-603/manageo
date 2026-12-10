"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { backendFetch } from "@/lib/backend-client";

const updateAppLockSettingsSchema = z.object({
  isEnabled: z.boolean().optional(),
  authMethod: z.enum(["password", "biometric", "both"]).optional(),
  timeoutMinutes: z.number().int().min(0).max(1440).optional(),
  lockOnBackground: z.boolean().optional(),
  requireBiometricWithoutFallback: z.boolean().optional(),
  strictSharedDeviceMode: z.boolean().optional(),
});

const updateBiometricSettingsSchema = z.object({
  isEnabled: z.boolean().optional(),
  requireForVault: z.boolean().optional(),
  requireForSections: z.boolean().optional(),
  requireForAppLock: z.boolean().optional(),
  allowPasswordFallback: z.boolean().optional(),
  strictSharedDeviceProtection: z.boolean().optional(),
  autoPromptAppLock: z.boolean().optional(),
  autoPromptVault: z.boolean().optional(),
});

const setAppLockPinSchema = z
  .string()
  .trim()
  .min(4, "App Lock passcode must be at least 4 characters")
  .max(64, "App Lock passcode cannot exceed 64 characters");

export interface BiometricStatus {
  isBiometricEnrolled: boolean;
  biometricSettings?: {
    isEnabled: boolean;
    credentials?: Array<{
      credentialId: string;
      deviceName?: string;
      enrolledAt: string | Date;
    }>;
    requireForVault: boolean;
    requireForSections: boolean;
    requireForAppLock: boolean;
    allowPasswordFallback: boolean;
    strictSharedDeviceProtection: boolean;
    autoPromptAppLock?: boolean;
    autoPromptVault?: boolean;
    enrolledAt?: Date;
  };
  appLockSettings?: {
    isEnabled: boolean;
    authMethod: "password" | "biometric" | "both";
    timeoutMinutes: number;
    lockOnBackground: boolean;
    requireBiometricWithoutFallback?: boolean;
    strictSharedDeviceMode?: boolean;
    hasCustomPin?: boolean;
  };
}

export async function getAppLockAndBiometricStatus(): Promise<{
  success: boolean;
  status?: BiometricStatus;
  error?: string;
}> {
  try {
    const res = await backendFetch<{ success: boolean; status?: BiometricStatus; error?: string }>(
      "/api/user/biometric"
    );
    return {
      success: Boolean(res.success),
      status: res.status,
      error: res.error,
    };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

/**
 * 1. Generate WebAuthn Registration Challenge
 */
export async function getBiometricRegistrationChallenge(
  verificationPassword: string = ""
): Promise<{
  success: boolean;
  challenge?: string;
  userId?: string;
  userEmail?: string;
  userName?: string;
  error?: string;
}> {
  try {
    const res = await backendFetch<{
      success: boolean;
      challenge?: string;
      userId?: string;
      userEmail?: string;
      userName?: string;
      error?: string;
    }>("/api/user/biometric", {
      method: "POST",
      body: {
        action: "registration_challenge",
        verificationPassword,
      },
    });
    return {
      success: Boolean(res.success),
      challenge: res.challenge,
      userId: res.userId,
      userEmail: res.userEmail,
      userName: res.userName,
      error: res.error,
    };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

/**
 * 2. Verify and enroll WebAuthn credential on server
 */
export async function verifyAndEnrollBiometrics(data: {
  credentialId: string;
  attestationObject: string;
  clientDataJSON: string;
  deviceName?: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    if (!data.credentialId || !data.attestationObject || !data.clientDataJSON) {
      return { success: false, error: "Incomplete WebAuthn response data" };
    }

    await backendFetch("/api/user/biometric", {
      method: "POST",
      body: {
        action: "enroll",
        credentialId: data.credentialId,
        attestationObject: data.attestationObject,
        clientDataJSON: data.clientDataJSON,
        deviceName: data.deviceName,
      },
    });

    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    console.error("verifyAndEnrollBiometrics error:", err);
    return { success: false, error: error.message || "Failed to enroll biometrics" };
  }
}

/**
 * 3. Generate WebAuthn Authentication Challenge for specific scope
 */
export async function getBiometricAuthChallenge(
  scope: "app_lock" | "vault" | "section" = "app_lock",
  targetId?: string
): Promise<{
  success: boolean;
  challenge?: string;
  credentialId?: string;
  credentialIds?: string[];
  error?: string;
}> {
  try {
    const res = await backendFetch<{
      success: boolean;
      challenge?: string;
      credentialId?: string;
      credentialIds?: string[];
      error?: string;
    }>("/api/user/biometric", {
      method: "POST",
      body: {
        action: "auth_challenge",
        scope,
        targetId,
      },
    });

    return {
      success: Boolean(res.success),
      challenge: res.challenge,
      credentialId: res.credentialId,
      credentialIds: res.credentialIds,
      error: res.error,
    };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

/**
 * 4. Verify Biometric Assertion cryptographically on server
 */
export async function verifyBiometricAssertion(data: {
  authData: string;
  clientDataJSON: string;
  signature: string;
  scope: "app_lock" | "vault" | "section";
  targetId?: string;
  credentialId?: string;
}): Promise<{
  success: boolean;
  grantToken?: string;
  vaultKey?: string;
  error?: string;
}> {
  try {
    if (!data.authData || !data.clientDataJSON || !data.signature || !data.scope) {
      return { success: false, error: "Missing cryptographic assertion data" };
    }

    const res = await backendFetch<{
      success: boolean;
      grantToken?: string;
      vaultKey?: string;
      error?: string;
    }>("/api/user/biometric", {
      method: "POST",
      body: {
        action: "verify",
        authData: data.authData,
        clientDataJSON: data.clientDataJSON,
        signature: data.signature,
        scope: data.scope,
        targetId: data.targetId,
        credentialId: data.credentialId,
      },
    });

    return {
      success: Boolean(res.success),
      grantToken: res.grantToken,
      vaultKey: res.vaultKey,
      error: res.error,
    };
  } catch (err: unknown) {
    const error = err as Error;
    console.error("verifyBiometricAssertion error:", err);
    return { success: false, error: error.message || "Failed to verify biometrics" };
  }
}

/**
 * 5. Verify Account Password for App Lock fallback
 */
export async function verifyAccountPasswordForAppLock(password: string): Promise<{
  success: boolean;
  grantToken?: string;
  error?: string;
}> {
  try {
    if (!password) return { success: false, error: "Password is required" };

    const res = await backendFetch<{
      success: boolean;
      grantToken?: string;
      error?: string;
    }>("/api/user/app-lock", {
      method: "POST",
      body: {
        action: "verify",
        password,
      },
    });

    return {
      success: Boolean(res.success),
      grantToken: res.grantToken,
      error: res.error,
    };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

/**
 * 6. Remove Specific Biometric Credential for a device
 */
export async function removeSpecificBiometricCredential(
  credentialId: string,
  verificationPassword: string = ""
): Promise<{ success: boolean; error?: string }> {
  try {
    await backendFetch("/api/user/biometric", {
      method: "DELETE",
      body: {
        credentialId,
        verificationPassword,
      },
    });

    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

/**
 * 7. Remove All Biometric Credentials
 */
export async function removeBiometricCredential(
  verificationPassword: string = ""
): Promise<{ success: boolean; error?: string }> {
  try {
    await backendFetch("/api/user/biometric", {
      method: "DELETE",
      body: {
        verificationPassword,
      },
    });

    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

/**
 * 7. Update Biometric Configuration Settings
 */
export async function updateBiometricSettings(
  settings: {
    isEnabled?: boolean;
    requireForVault?: boolean;
    requireForSections?: boolean;
    requireForAppLock?: boolean;
    allowPasswordFallback?: boolean;
    strictSharedDeviceProtection?: boolean;
    autoPromptAppLock?: boolean;
    autoPromptVault?: boolean;
  },
  verificationPassword: string = ""
): Promise<{ success: boolean; error?: string }> {
  try {
    const parsed = updateBiometricSettingsSchema.safeParse(settings);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || "Invalid biometric settings" };
    }

    await backendFetch("/api/user/biometric", {
      method: "POST",
      body: {
        action: "update_settings",
        settings: parsed.data,
        verificationPassword,
      },
    });

    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

/**
 * 8. Update App Lock Configuration Settings
 */
export async function updateAppLockSettings(
  settings: {
    isEnabled?: boolean;
    authMethod?: "password" | "biometric" | "both";
    timeoutMinutes?: number;
    lockOnBackground?: boolean;
    requireBiometricWithoutFallback?: boolean;
    strictSharedDeviceMode?: boolean;
  },
  verificationPassword: string = ""
): Promise<{ success: boolean; error?: string }> {
  try {
    const parsed = updateAppLockSettingsSchema.safeParse(settings);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || "Invalid App Lock settings" };
    }

    await backendFetch("/api/user/app-lock", {
      method: "POST",
      body: {
        action: "update_settings",
        settings: parsed.data,
        verificationPassword,
      },
    });

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

/**
 * 9. Set Dedicated App Lock Passcode / PIN
 */
export async function setAppLockPin(
  pin: string,
  verificationPassword: string = ""
): Promise<{ success: boolean; error?: string }> {
  try {
    const parsed = setAppLockPinSchema.safeParse(pin);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message || "App Lock passcode must be at least 4 characters",
      };
    }

    await backendFetch("/api/user/app-lock", {
      method: "POST",
      body: {
        action: "set_pin",
        pin: parsed.data,
        verificationPassword,
      },
    });

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

/**
 * 10. Remove Dedicated App Lock Passcode / PIN (reverts to account password)
 */
export async function removeAppLockPin(
  verificationPassword: string = ""
): Promise<{ success: boolean; error?: string }> {
  try {
    await backendFetch("/api/user/app-lock", {
      method: "POST",
      body: {
        action: "remove_pin",
        verificationPassword,
      },
    });

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}
