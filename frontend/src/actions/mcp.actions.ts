"use server";

import * as crypto from "crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  backendFetch,
  getSessionAndWorkspaceHeaders,
} from "@/lib/backend-client";
import { IMcpKeyScopes, normalizeMcpScopes } from "@/lib/mcp-scopes";

type PlatformAiProviderId = "openrouter" | "gemini" | "openai" | "groq" | "custom";

const UpdateAiSettingsSchema = z.object({
  useCustomProvider: z.boolean().optional(),
  customProvider: z
    .enum(["openrouter", "gemini", "openai", "groq", "ollama", "lmstudio", "custom"])
    .optional(),
  customModel: z.string().max(160).optional(),
  customBaseUrl: z.string().max(300).optional(),
  customApiKey: z.string().optional(),
  clearCustomApiKey: z.boolean().optional(),
  geminiApiKey: z.string().optional(),
  clearGeminiApiKey: z.boolean().optional(),
  preferredModel: z.string().max(160).optional(),
  permissionMode: z.enum(["review", "default_approved", "turbo"]).optional(),
  voiceAutoSpeak: z.boolean().optional(),
  voiceGender: z.enum(["female", "male"]).optional(),
  voiceTone: z.enum(["friendly", "professional", "calm", "energetic"]).optional(),
  voiceSpeed: z.enum(["slow", "normal", "fast"]).optional(),
  voiceLang: z.enum(["en-US", "bn-BD"]).optional(),
});

const UpdatePlatformAiSchema = z.object({
  activeProvider: z.enum(["openrouter", "gemini", "openai", "groq", "custom"]),
  openrouterModel: z.string().trim().min(1).max(160),
  openrouterFallbackModels: z.array(z.string().trim().min(1)).max(5),
  openrouterApiKey: z.string().optional(),
  clearOpenrouterApiKey: z.boolean().optional(),
  geminiModel: z.string().trim().min(1).max(160),
  geminiFallbackModels: z.array(z.string().trim().min(1)).max(5),
  geminiApiKey: z.string().optional(),
  clearGeminiApiKey: z.boolean().optional(),
  openaiModel: z.string().trim().min(1).max(160).optional(),
  openaiApiKey: z.string().optional(),
  clearOpenaiApiKey: z.boolean().optional(),
  groqModel: z.string().trim().min(1).max(160).optional(),
  groqApiKey: z.string().optional(),
  clearGroqApiKey: z.boolean().optional(),
  customBaseUrl: z.string().trim().max(300).optional(),
  customModel: z.string().trim().max(160).optional(),
  customApiKey: z.string().optional(),
  clearCustomApiKey: z.boolean().optional(),
});

const ModuleScopesSchema = z
  .object({
    tasks: z.boolean().optional(),
    routines: z.boolean().optional(),
    notes: z.boolean().optional(),
    ideas: z.boolean().optional(),
    finance: z.boolean().optional(),
    customSections: z.boolean().optional(),
    documents: z.boolean().optional(),
    trash: z.boolean().optional(),
  })
  .optional();

const CreateMcpKeySchema = z.object({
  name: z.string().trim().min(1).max(80),
  workspaceId: z.string().min(1),
  scopes: z.object({
    read: z.boolean(),
    write: z.boolean(),
    delete: z.boolean(),
    finance: z.boolean(),
    modules: ModuleScopesSchema,
  }),
});

export interface SafeMcpKeyInfo {
  id: string;
  name: string;
  keyPrefix: string;
  workspaceId: string;
  workspaceName: string;
  scopes: IMcpKeyScopes;
  isActive: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface SafeOAuthClientInfo {
  id: string;
  clientId: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: string;
  hasSecret: boolean;
  clientSecretPrefix: string | null;
  createdAt: string;
}

export interface SafeOAuthSessionInfo {
  id: string;
  clientId: string;
  clientName: string;
  workspaceId: string;
  workspaceName: string;
  scopes: IMcpKeyScopes;
  lastUsedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

const CreateUserOAuthClientSchema = z.object({
  clientName: z.string().trim().min(1).max(120),
  redirectUris: z.array(z.string().trim().min(1)).min(1).max(10),
  useClientSecret: z.boolean().optional(),
});

function validateLlmBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid Base URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Base URL must use http or https");
  }
  return trimmed;
}

function encryptSecretForBackend(plaintext: string): string {
  const secret = (
    process.env.NEXTAUTH_SECRET ||
    process.env.MANAGEO_ENCRYPTION_KEY ||
    "manageo-local-dev-secret-change-in-prod"
  ).trim();
  const key = crypto.scryptSync(secret, "manageo-ai-secret-salt-v1", 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

function isValidOAuthRedirectUri(uri: string): boolean {
  if (!uri || uri.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  if (parsed.hash) return false;
  if (parsed.protocol === "https:") return Boolean(parsed.hostname);
  if (parsed.protocol === "http:") {
    return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(parsed.hostname);
  }
  return false;
}

export async function getAiAndMcpSettings() {
  const { user } = await getSessionAndWorkspaceHeaders();
  if (!user) {
    return { error: "Unauthorized" };
  }

  const [prefsRes, mcpRes, clientsRes, adminCfgRes] = await Promise.all([
    backendFetch<{ preferences?: { aiSettings?: Record<string, unknown> } }>(
      "/api/user/preferences"
    ).catch(() => null),
    backendFetch<{
      keys?: SafeMcpKeyInfo[];
      workspaces?: Array<{ id: string; name: string; type: string; role: string }>;
      oauthSessions?: SafeOAuthSessionInfo[];
    }>("/api/mcp/keys").catch(() => null),
    backendFetch<{ clients?: SafeOAuthClientInfo[] }>("/api/oauth/clients").catch(
      () => null
    ),
    user.isPlatformAdmin
      ? backendFetch<{ config?: Record<string, unknown> }>(
          "/api/admin/ai-config"
        ).catch(() => null)
      : Promise.resolve(null),
  ]);

  if (!prefsRes) {
    return { error: "User not found" };
  }

  const rawAi = prefsRes.preferences?.aiSettings || {};
  const aiSettings = {
    useCustomProvider: Boolean(rawAi.useCustomProvider),
    customProvider: (rawAi.customProvider as string) || "ollama",
    customModel: (rawAi.customModel as string) || "",
    customBaseUrl: (rawAi.customBaseUrl as string) || "http://localhost:11434/v1",
    hasCustomApiKey: Boolean(rawAi.hasCustomApiKey),
    preferredModel:
      (rawAi.preferredModel as string) || "nvidia/nemotron-3.5-lightning:free",
    permissionMode: (rawAi.permissionMode as string) || "default_approved",
    voiceAutoSpeak: rawAi.voiceAutoSpeak !== false,
    voiceGender: (rawAi.voiceGender === "male" ? "male" : "female") as
      | "female"
      | "male",
    voiceTone:
      rawAi.voiceTone === "professional" ||
      rawAi.voiceTone === "calm" ||
      rawAi.voiceTone === "energetic"
        ? (rawAi.voiceTone as "professional" | "calm" | "energetic")
        : "friendly",
    voiceSpeed:
      rawAi.voiceSpeed === "slow" || rawAi.voiceSpeed === "fast"
        ? (rawAi.voiceSpeed as "slow" | "fast")
        : "normal",
    voiceLang: (rawAi.voiceLang === "bn-BD" ? "bn-BD" : "en-US") as
      | "en-US"
      | "bn-BD",
  };

  const cfg = adminCfgRes?.config;
  const platformActiveProvider: PlatformAiProviderId =
    (cfg?.activeProvider as PlatformAiProviderId) ||
    (process.env.AI_DEFAULT_PROVIDER as PlatformAiProviderId) ||
    "openrouter";

  const hasPlatformEnvKey = cfg
    ? Boolean(
        cfg.hasOpenrouterDbKey ||
          cfg.hasOpenrouterEnvKey ||
          cfg.hasGeminiDbKey ||
          cfg.hasGeminiEnvKey ||
          cfg.hasOpenaiDbKey ||
          cfg.hasOpenaiEnvKey ||
          cfg.hasGroqDbKey ||
          cfg.hasGroqEnvKey ||
          cfg.hasCustomDbKey
      )
    : Boolean(
        process.env.OPENROUTER_API_KEY ||
          process.env.GEMINI_API_KEY ||
          process.env.GOOGLE_API_KEY ||
          process.env.OPENAI_API_KEY ||
          process.env.GROQ_API_KEY ||
          true
      );

  const defaultModel =
    platformActiveProvider === "gemini"
      ? (cfg?.geminiModel as string) ||
        process.env.GEMINI_DEFAULT_MODEL ||
        "gemini-4-argon"
      : platformActiveProvider === "openai"
      ? (cfg?.openaiModel as string) || "gpt-4o-mini"
      : platformActiveProvider === "groq"
      ? (cfg?.groqModel as string) || "llama-3.3-70b-versatile"
      : (cfg?.openrouterModel as string) ||
        process.env.OPENROUTER_DEFAULT_MODEL ||
        "nvidia/nemotron-3.5-lightning:free";

  return {
    aiSettings,
    isPlatformAdmin: Boolean(user.isPlatformAdmin),
    hasPlatformEnvKey,
    hasServerEnvKey: hasPlatformEnvKey,
    platformSummary: {
      activeProvider: platformActiveProvider,
      defaultModel,
    },
    workspaces: mcpRes?.workspaces || [],
    keys: mcpRes?.keys || [],
    oauthClients: clientsRes?.clients || [],
    oauthSessions: mcpRes?.oauthSessions || [],
  };
}

export async function updateAiSettings(
  input: z.infer<typeof UpdateAiSettingsSchema>
) {
  const parsed = UpdateAiSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: "Invalid AI settings payload" };
  }

  if (parsed.data.customBaseUrl && parsed.data.customBaseUrl.trim()) {
    try {
      validateLlmBaseUrl(parsed.data.customBaseUrl);
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : "Invalid Base URL",
      };
    }
  }

  const updates: Record<string, unknown> = {};
  if (typeof parsed.data.useCustomProvider === "boolean") {
    updates["aiSettings.useCustomProvider"] = parsed.data.useCustomProvider;
  }
  if (parsed.data.customProvider) {
    updates["aiSettings.customProvider"] = parsed.data.customProvider;
  }
  if (parsed.data.customModel !== undefined) {
    updates["aiSettings.customModel"] = parsed.data.customModel.trim();
  }
  if (parsed.data.customBaseUrl !== undefined) {
    updates["aiSettings.customBaseUrl"] = parsed.data.customBaseUrl.trim();
  }

  if (parsed.data.clearCustomApiKey || parsed.data.clearGeminiApiKey) {
    updates["aiSettings.encryptedCustomApiKey"] = null;
    updates["aiSettings.encryptedGeminiApiKey"] = null;
    updates["aiSettings.hasCustomApiKey"] = false;
  } else {
    const rawKey = (
      parsed.data.customApiKey ||
      parsed.data.geminiApiKey ||
      ""
    ).trim();
    if (rawKey.length > 0) {
      const enc = encryptSecretForBackend(rawKey);
      updates["aiSettings.encryptedCustomApiKey"] = enc;
      if (parsed.data.customProvider === "gemini" || parsed.data.geminiApiKey) {
        updates["aiSettings.encryptedGeminiApiKey"] = enc;
      }
      updates["aiSettings.hasCustomApiKey"] = true;
    }
  }

  if (parsed.data.preferredModel) {
    updates["aiSettings.preferredModel"] = parsed.data.preferredModel;
  }
  if (parsed.data.permissionMode) {
    updates["aiSettings.permissionMode"] = parsed.data.permissionMode;
  }
  if (typeof parsed.data.voiceAutoSpeak === "boolean") {
    updates["aiSettings.voiceAutoSpeak"] = parsed.data.voiceAutoSpeak;
  }
  if (parsed.data.voiceGender) {
    updates["aiSettings.voiceGender"] = parsed.data.voiceGender;
  }
  if (parsed.data.voiceTone) {
    updates["aiSettings.voiceTone"] = parsed.data.voiceTone;
  }
  if (parsed.data.voiceSpeed) {
    updates["aiSettings.voiceSpeed"] = parsed.data.voiceSpeed;
  }
  if (parsed.data.voiceLang) {
    updates["aiSettings.voiceLang"] = parsed.data.voiceLang;
  }

  try {
    const res = await backendFetch<{
      success: boolean;
      preferences?: { aiSettings?: Record<string, unknown> };
    }>("/api/user/preferences", {
      method: "PATCH",
      body: updates,
    });

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/settings");
    return { success: true, aiSettings: res.preferences?.aiSettings };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to update AI settings",
    };
  }
}

export async function getPlatformAiConfig() {
  try {
    const res = await backendFetch<{
      config: {
        activeProvider: PlatformAiProviderId;
        openrouterModel: string;
        openrouterFallbackModels: string[];
        hasOpenrouterDbKey: boolean;
        hasOpenrouterEnvKey: boolean;
        geminiModel: string;
        geminiFallbackModels: string[];
        hasGeminiDbKey: boolean;
        hasGeminiEnvKey: boolean;
        openaiModel: string;
        hasOpenaiDbKey: boolean;
        hasOpenaiEnvKey: boolean;
        groqModel: string;
        hasGroqDbKey: boolean;
        hasGroqEnvKey: boolean;
        customBaseUrl: string;
        customModel: string;
        hasCustomDbKey: boolean;
      };
    }>("/api/admin/ai-config");
    return { config: res.config };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Unauthorized" };
  }
}

export async function updatePlatformAiConfig(
  input: z.infer<typeof UpdatePlatformAiSchema>
) {
  const parsed = UpdatePlatformAiSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: "Invalid platform AI config" };
  }

  if (parsed.data.customBaseUrl && parsed.data.customBaseUrl.trim()) {
    try {
      validateLlmBaseUrl(parsed.data.customBaseUrl);
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : "Invalid Custom URL",
      };
    }
  }

  try {
    await backendFetch<{ success: boolean }>("/api/admin/ai-config", {
      method: "PUT",
      body: parsed.data,
    });

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/settings");
    revalidatePath("/admin");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to update platform AI config",
    };
  }
}

export async function testAiProviderConnection(override?: {
  provider?: "openrouter" | "gemini" | "openai" | "groq" | "ollama" | "lmstudio" | "custom";
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}) {
  const { user } = await getSessionAndWorkspaceHeaders();
  if (!user) return { success: false, error: "Unauthorized" };

  try {
    const start = Date.now();

    if (override?.provider) {
      const model = override.model?.trim() || "nvidia/nemotron-3.5-lightning:free";
      const apiKey = override.apiKey?.trim() || "local-no-key-required";

      if (override.provider === "gemini") {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            model
          )}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: "Health check. Reply OK." }] }],
            }),
          }
        );
        const data = (await res.json().catch(() => ({}))) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          error?: { message?: string };
        };
        if (!res.ok) {
          throw new Error(data.error?.message || `Gemini returned ${res.status}`);
        }
        const reply =
          data.candidates?.[0]?.content?.parts?.[0]?.text?.slice(0, 80) || "OK";
        return {
          success: true,
          provider: "gemini",
          model,
          latencyMs: Date.now() - start,
          reply,
        };
      }

      const defaultBase =
        override.provider === "openrouter"
          ? "https://openrouter.ai/api/v1"
          : override.provider === "openai"
          ? "https://api.openai.com/v1"
          : override.provider === "groq"
          ? "https://api.groq.com/openai/v1"
          : override.provider === "lmstudio"
          ? "http://localhost:1234/v1"
          : "http://localhost:11434/v1";
      const baseUrl = validateLlmBaseUrl(override.baseUrl?.trim() || defaultBase);

      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: "Reply with exactly: OK" },
            { role: "user", content: "Health check. Reply OK." },
          ],
          max_tokens: 16,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(data.error?.message || `Provider returned ${res.status}`);
      }
      const reply = data.choices?.[0]?.message?.content?.slice(0, 80) || "OK";
      return {
        success: true,
        provider: override.provider,
        model,
        latencyMs: Date.now() - start,
        reply,
      };
    }

    const res = await backendFetch<{ reply?: string; source?: string }>(
      "/api/ai/support",
      {
        method: "POST",
        body: {
          messages: [{ role: "user", content: "Health check. Reply OK." }],
        },
      }
    );
    if (res.source === "fallback") {
      return {
        success: false,
        error: "Configured AI provider did not respond (fallback triggered)",
      };
    }
    return {
      success: true,
      provider: "platform",
      model: "configured",
      latencyMs: Date.now() - start,
      reply: (res.reply || "OK").slice(0, 80),
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Connection test failed",
    };
  }
}

export async function createMcpApiKey(
  input: z.infer<typeof CreateMcpKeySchema>
) {
  const parsed = CreateMcpKeySchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: "Invalid MCP key configuration" };
  }

  try {
    const res = await backendFetch<{
      success: boolean;
      rawToken: string;
      key: {
        id: string;
        name: string;
        keyPrefix: string;
        workspaceId: string;
        scopes: IMcpKeyScopes;
        isActive: boolean;
      };
    }>("/api/mcp/keys", {
      method: "POST",
      body: parsed.data,
    });

    revalidatePath("/dashboard/settings");
    return {
      success: true,
      rawToken: res.rawToken,
      key: res.key,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to create MCP API key",
    };
  }
}

export async function toggleMcpApiKeyStatus(keyId: string, isActive: boolean) {
  try {
    const res = await backendFetch<{ success: boolean; isActive: boolean }>(
      `/api/mcp/keys/${encodeURIComponent(keyId)}`,
      {
        method: "PATCH",
        body: { isActive },
      }
    );
    revalidatePath("/dashboard/settings");
    return { success: true, isActive: res.isActive };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "MCP API key not found",
    };
  }
}

export async function updateMcpApiKeyScopes(
  keyId: string,
  scopes: IMcpKeyScopes
) {
  const normalizedScopes = normalizeMcpScopes(scopes, Boolean(scopes.finance));

  try {
    const res = await backendFetch<{
      success: boolean;
      scopes?: IMcpKeyScopes;
    }>(`/api/mcp/keys/${encodeURIComponent(keyId)}`, {
      method: "PATCH",
      body: { scopes: normalizedScopes },
    });
    revalidatePath("/dashboard/settings");
    return { success: true, scopes: res.scopes || normalizedScopes };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "MCP API key not found",
    };
  }
}

export async function updateUserOAuthSessionScopes(
  _sessionId: string,
  _scopes: IMcpKeyScopes
) {
  return {
    success: false,
    error: "Updating OAuth session scopes is not available in backend",
  };
}

export async function revokeMcpApiKey(keyId: string) {
  try {
    await backendFetch<{ success: boolean }>(
      `/api/mcp/keys/${encodeURIComponent(keyId)}`,
      { method: "DELETE" }
    );
    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "MCP API key not found",
    };
  }
}

export async function createUserOAuthClient(
  input: z.infer<typeof CreateUserOAuthClientSchema>
) {
  const parsed = CreateUserOAuthClientSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: "Provide a client name and at least one valid Redirect URI.",
    };
  }

  const uniqueUris = Array.from(
    new Set(parsed.data.redirectUris.map((u) => u.trim()).filter(Boolean))
  );
  if (uniqueUris.length === 0) {
    return { success: false, error: "At least one Redirect URI is required." };
  }
  for (const uri of uniqueUris) {
    if (!isValidOAuthRedirectUri(uri)) {
      return {
        success: false,
        error: `Invalid Redirect URI "${uri}". Redirect URIs must use HTTPS (or localhost HTTP) with no # fragments.`,
      };
    }
  }

  try {
    const res = await backendFetch<{
      success: boolean;
      clientId: string;
      clientSecret?: string;
      client: SafeOAuthClientInfo;
    }>("/api/oauth/clients", {
      method: "POST",
      body: {
        clientName: parsed.data.clientName,
        redirectUris: uniqueUris,
        useClientSecret: parsed.data.useClientSecret,
      },
    });

    revalidatePath("/dashboard/settings");
    return {
      success: true,
      clientId: res.clientId,
      clientSecret: res.clientSecret,
      client: res.client,
    };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : "Failed to create OAuth client",
    };
  }
}

export async function deleteUserOAuthClient(clientRecordId: string) {
  try {
    await backendFetch<{ success: boolean }>(
      `/api/oauth/clients/${encodeURIComponent(clientRecordId)}`,
      { method: "DELETE" }
    );
    revalidatePath("/dashboard/settings");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "OAuth client not found",
    };
  }
}

export async function revokeUserOAuthSession(_sessionId: string) {
  return {
    success: false,
    error: "Revoking OAuth session by ID is not available in backend",
  };
}
