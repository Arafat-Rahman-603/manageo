"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { backendFetch } from "@/lib/backend-client";

const sectionLockConfigSchema = z.object({
  biometricEnabled: z.boolean().optional(),
  autoPromptBiometric: z.boolean().optional(),
  lockOnBackground: z.boolean().optional(),
  timeoutMinutes: z.number().int().min(0).max(1440).optional(),
});

export interface SectionLockConfig {
  biometricEnabled: boolean;
  autoPromptBiometric: boolean;
  lockOnBackground: boolean;
  timeoutMinutes: number;
}

export interface SectionSecurityStatus {
  success: boolean;
  isInitialized: boolean;
  lockedSections: string[];
  sectionConfigs?: Record<string, SectionLockConfig>;
  userEmail?: string;
  strictSharedDeviceProtection?: boolean;
  error?: string;
}

export async function getSectionSecurityStatus(): Promise<SectionSecurityStatus> {
  try {
    const res = await backendFetch<SectionSecurityStatus>("/api/user/section-lock");
    return {
      success: Boolean(res.success),
      isInitialized: Boolean(res.isInitialized),
      lockedSections: Array.isArray(res.lockedSections) ? res.lockedSections : [],
      sectionConfigs: res.sectionConfigs || {},
      userEmail: res.userEmail,
      strictSharedDeviceProtection: Boolean(res.strictSharedDeviceProtection),
    };
  } catch (err: unknown) {
    const error = err as Error;
    console.error("getSectionSecurityStatus error:", err);
    return { success: false, isInitialized: false, lockedSections: [], error: error.message };
  }
}

export async function setupSectionLockPassword(
  password: string,
  accountPassword: string = ""
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!password || password.length < 4) {
      return { success: false, error: "Password must be at least 4 characters long" };
    }

    await backendFetch("/api/user/section-lock", {
      method: "POST",
      body: {
        action: "setup",
        password,
        accountPassword,
      },
    });

    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

export async function changeSectionLockPassword(
  currentPassword: string,
  newPassword: string
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!newPassword || newPassword.length < 4) {
      return { success: false, error: "New password must be at least 4 characters long" };
    }

    await backendFetch("/api/user/section-lock", {
      method: "POST",
      body: {
        action: "change_password",
        currentPassword,
        newPassword,
      },
    });

    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

export async function toggleSectionLock(
  sectionId: string,
  shouldLock: boolean,
  password?: string
): Promise<{ success: boolean; lockedSections?: string[]; error?: string }> {
  try {
    if (!password) {
      return { success: false, error: "Password is required to lock or unlock sections." };
    }

    const res = await backendFetch<{
      success: boolean;
      lockedSections?: string[];
      error?: string;
    }>("/api/user/section-lock", {
      method: "POST",
      body: {
        action: "toggle",
        sectionId,
        shouldLock,
        password,
      },
    });

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/settings");
    return { success: true, lockedSections: res.lockedSections || [] };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

export async function verifySectionLockPassword(
  password: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await backendFetch("/api/user/section-lock", {
      method: "POST",
      body: {
        action: "verify",
        password,
      },
    });

    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

export async function sendSectionLockResetOTP(): Promise<{
  success: boolean;
  error?: string;
  message?: string;
}> {
  try {
    const res = await backendFetch<{ success: boolean; message?: string; error?: string }>(
      "/api/user/section-lock",
      {
        method: "POST",
        body: { action: "send_reset_otp" },
      }
    );

    return { success: true, message: res.message };
  } catch (err: unknown) {
    const error = err as Error;
    console.error("sendSectionLockResetOTP error:", err);
    return { success: false, error: error.message };
  }
}

export async function resetSectionLockPassword(
  otp: string,
  accountPassword: string,
  newPassword: string
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!otp || typeof otp !== "string") {
      return { success: false, error: "Verification code is required" };
    }
    if (!newPassword || newPassword.length < 4) {
      return { success: false, error: "New password must be at least 4 characters long" };
    }

    await backendFetch("/api/user/section-lock", {
      method: "POST",
      body: {
        action: "reset_password",
        otp,
        accountPassword,
        newPassword,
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

export async function unlockSectionWithBiometrics(
  sectionId: string,
  data: {
    authData: string;
    clientDataJSON: string;
    signature: string;
    credentialId?: string;
  }
): Promise<{ success: boolean; grantToken?: string; error?: string }> {
  try {
    const res = await backendFetch<{
      success: boolean;
      grantToken?: string;
      error?: string;
    }>("/api/user/section-lock", {
      method: "POST",
      body: {
        action: "unlock_biometrics",
        sectionId,
        authData: data.authData,
        clientDataJSON: data.clientDataJSON,
        signature: data.signature,
        credentialId: data.credentialId,
      },
    });

    return { success: true, grantToken: res.grantToken };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}

export async function updateSectionLockConfig(
  sectionId: string,
  config: Partial<SectionLockConfig>,
  password: string = ""
): Promise<{ success: boolean; error?: string }> {
  try {
    const parsed = sectionLockConfigSchema.safeParse(config);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message || "Invalid section configuration",
      };
    }

    await backendFetch("/api/user/section-lock", {
      method: "POST",
      body: {
        action: "update_config",
        sectionId,
        config: parsed.data,
        password,
      },
    });

    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err: unknown) {
    const error = err as Error;
    return { success: false, error: error.message };
  }
}
