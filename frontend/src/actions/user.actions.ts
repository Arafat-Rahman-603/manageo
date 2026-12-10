"use server";

import { backendFetch } from "@/lib/backend-client";

export async function updateUserPreferences(preferences: Record<string, unknown>) {
  try {
    const protectedKeys = new Set([
      "vaultSettings",
      "sectionSecurity",
      "appLockSettings",
      "biometricSettings",
    ]);

    for (const key of Object.keys(preferences)) {
      const rootKey = key.split(".")[0];
      if (protectedKeys.has(rootKey)) {
        return {
          success: false,
          error: "Protected security settings must be updated via dedicated security actions",
        };
      }
    }

    await backendFetch("/api/user/preferences", {
      method: "POST",
      body: preferences,
    });

    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}

export async function updateAccountType(newType: "individual" | "team_owner") {
  try {
    await backendFetch("/api/user/account-type", {
      method: "POST",
      body: { accountType: newType },
    });

    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}
