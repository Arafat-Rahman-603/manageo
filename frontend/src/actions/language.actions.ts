"use server";

import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { cookies } from "next/headers";
import { backendFetch } from "@/lib/backend-client";

export async function updateUserLanguage(language: string) {
  try {
    const session = await getServerSession(authOptions);

    // Always set cookie for both guests and authenticated users
    const cookieStore = await cookies();
    cookieStore.set("NEXT_LOCALE", language, { path: "/", maxAge: 31536000 });

    if (session && session.user) {
      await backendFetch("/api/user/language", {
        method: "POST",
        body: { language },
      });
    }

    return { success: true };
  } catch (error: unknown) {
    const err = error as Error;
    return { success: false, error: err.message };
  }
}
