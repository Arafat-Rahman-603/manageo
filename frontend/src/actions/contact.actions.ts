"use server";

import { backendFetchUnauthed } from "@/lib/backend-client";

export async function submitContactForm(
  prevState: Record<string, unknown> | null | undefined,
  formData: FormData
) {
  try {
    const name = (formData.get("name") as string) || "";
    const email = (formData.get("email") as string) || "";
    const phone = (formData.get("phone") as string) || "";
    const subject = (formData.get("subject") as string) || "";
    const message = (formData.get("message") as string) || "";

    if (!name.trim() || !email.trim() || !message.trim()) {
      return { success: false, error: "Please fill out all required fields." };
    }

    const res = await backendFetchUnauthed<{
      success?: boolean;
      message?: string;
      error?: string;
    }>("/api/contact", {
      method: "POST",
      body: {
        name: name.trim(),
        email: email.trim(),
        phone: phone.trim() || undefined,
        subject: subject.trim() || undefined,
        message: message.trim(),
      },
    });

    return {
      success: true,
      message:
        res.message ||
        "Your message has been received! Our team will get back to you shortly.",
    };
  } catch (error) {
    console.error("Contact Form Error:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "An unexpected error occurred.",
    };
  }
}
