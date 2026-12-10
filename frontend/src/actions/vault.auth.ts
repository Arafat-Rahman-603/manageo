"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { backendFetch } from "@/lib/backend-client";

export type VaultAuthResult =
  | { success: true; vaultKey: string }
  | { success: false; error: string };

export async function setupVaultPassword(
  password: string,
  accountPassword: string = ""
) {
  try {
    if (!password || password.length < 6) {
      return { success: false, error: "Password must be at least 6 characters." };
    }

    await backendFetch<{ success: boolean }>("/api/vault/setup", {
      method: "POST",
      body: { password, accountPassword },
    });

    revalidatePath("/dashboard/vault");
    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

export async function unlockVault(password: string): Promise<VaultAuthResult> {
  try {
    const res = await backendFetch<{ success: boolean; vaultKey: string }>(
      "/api/vault/unlock",
      {
        method: "POST",
        body: { password },
      }
    );
    return { success: true, vaultKey: res.vaultKey };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

export async function verifyCustomPassword(
  itemId: string,
  customPassword: string
): Promise<VaultAuthResult> {
  try {
    const res = await backendFetch<{ success: boolean; vaultKey: string }>(
      "/api/vault/unlock",
      {
        method: "POST",
        body: { password: customPassword, itemId },
      }
    );

    revalidatePath("/dashboard/vault");
    revalidatePath("/dashboard/settings");
    return { success: true, vaultKey: res.vaultKey };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

export async function sendVaultResetOTP(): Promise<{
  success: boolean;
  error?: string;
  message?: string;
}> {
  try {
    const res = await backendFetch<{ success: boolean; message?: string }>(
      "/api/vault/reset-otp/send",
      { method: "POST" }
    );
    return { success: true, message: res.message };
  } catch (err: unknown) {
    const error = err as Error;
    console.error("sendVaultResetOTP error:", err);
    return { success: false, error: error.message };
  }
}

export async function resetCustomPassword(
  itemId: string,
  otp: string,
  accountPassword: string,
  newCustomPassword: string
): Promise<VaultAuthResult> {
  try {
    if (!otp || typeof otp !== "string") {
      return { success: false, error: "OTP code is required" };
    }

    const res = await backendFetch<{ success: boolean; vaultKey: string }>(
      "/api/vault/reset-otp/verify",
      {
        method: "POST",
        body: { itemId, otp, accountPassword, newCustomPassword },
      }
    );

    revalidatePath("/dashboard/vault");
    revalidatePath("/dashboard/settings");
    return { success: true, vaultKey: res.vaultKey };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

export async function resetVaultPassword(
  otp: string,
  accountPassword: string,
  newVaultPassword: string
): Promise<VaultAuthResult> {
  try {
    if (!otp || typeof otp !== "string") {
      return { success: false, error: "OTP code is required" };
    }

    const res = await backendFetch<{ success: boolean; vaultKey: string }>(
      "/api/vault/reset-otp/verify",
      {
        method: "POST",
        body: { otp, accountPassword, newVaultPassword },
      }
    );

    revalidatePath("/dashboard/vault");
    revalidatePath("/dashboard/settings");
    return { success: true, vaultKey: res.vaultKey };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

export async function unlockVaultWithBiometrics(data: {
  authData: string;
  clientDataJSON: string;
  signature: string;
  itemId?: string;
  credentialId?: string;
}): Promise<VaultAuthResult> {
  try {
    const res = await backendFetch<{
      success: boolean;
      vaultKey?: string;
      error?: string;
    }>("/api/user/biometric", {
      method: "POST",
      body: {
        action: "verify",
        authData: data.authData,
        clientDataJSON: data.clientDataJSON,
        signature: data.signature,
        scope: "vault",
        targetId: data.itemId,
        credentialId: data.credentialId,
      },
    });

    if (!res.success || !res.vaultKey) {
      return {
        success: false,
        error: res.error || "Biometric authentication failed",
      };
    }

    return { success: true, vaultKey: res.vaultKey };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

const vaultSecuritySettingsSchema = z.object({
  maxFailedAttempts: z
    .number()
    .int()
    .min(1, "Max attempts must be at least 1")
    .max(20, "Max attempts cannot exceed 20"),
  lockoutDurationSeconds: z
    .number()
    .int()
    .min(5, "Lockout duration must be at least 5 seconds")
    .max(86400, "Lockout duration cannot exceed 86400 seconds"),
  selfDestructAttempts: z
    .number()
    .int()
    .min(0, "Self destruct attempts must be 0 or greater")
    .max(20, "Self destruct attempts cannot exceed 20"),
  password: z.string().min(1, "Password is required"),
});

export async function updateVaultSecuritySettings(input: {
  maxFailedAttempts: number;
  lockoutDurationSeconds: number;
  selfDestructAttempts: number;
  password: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const parsed = vaultSecuritySettingsSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message || "Invalid settings values",
      };
    }

    await backendFetch<{ success: boolean }>("/api/vault/settings", {
      method: "PATCH",
      body: parsed.data,
    });

    revalidatePath("/dashboard/vault");
    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return {
      success: false,
      error: error.message || "Failed to update vault settings",
    };
  }
}
