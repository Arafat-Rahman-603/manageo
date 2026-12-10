export type AvatarPresetId =
  | "dev_coder"
  | "designer"
  | "astronaut"
  | "cyber_fox"
  | "neon_cat"
  | "friendly_bot"
  | "scholar"
  | "gamer";

export type LegacyAvatarPresetId =
  | "aurora"
  | "cyber"
  | "emerald"
  | "sunset"
  | "nebula"
  | "indigo"
  | "minimal"
  | "prism";

export interface AvatarPresetConfig {
  id: AvatarPresetId;
  label: string;
  bgFrom: string;
  bgTo: string;
  accent: string;
  skin: string;
  hair: string;
  shirt: string;
  character: AvatarPresetId;
}

export const AVATAR_PRESETS: Record<AvatarPresetId, AvatarPresetConfig> = {
  dev_coder: {
    id: "dev_coder",
    label: "Coder",
    bgFrom: "#0f2744",
    bgTo: "#0284c7",
    accent: "#7dd3fc",
    skin: "#f3c6a5",
    hair: "#1e293b",
    shirt: "#0369a1",
    character: "dev_coder",
  },
  designer: {
    id: "designer",
    label: "Creator",
    bgFrom: "#701a49",
    bgTo: "#ec4899",
    accent: "#fbcfe8",
    skin: "#f6cdb4",
    hair: "#3b1f2b",
    shirt: "#be185d",
    character: "designer",
  },
  astronaut: {
    id: "astronaut",
    label: "Astronaut",
    bgFrom: "#064e3b",
    bgTo: "#10b981",
    accent: "#a7f3d0",
    skin: "#e2e8f0",
    hair: "#334155",
    shirt: "#f8fafc",
    character: "astronaut",
  },
  cyber_fox: {
    id: "cyber_fox",
    label: "Fox",
    bgFrom: "#7c2d12",
    bgTo: "#f59e0b",
    accent: "#fde68a",
    skin: "#fb923c",
    hair: "#ea580c",
    shirt: "#9a3412",
    character: "cyber_fox",
  },
  neon_cat: {
    id: "neon_cat",
    label: "Cat",
    bgFrom: "#3b0764",
    bgTo: "#8b5cf6",
    accent: "#ddd6fe",
    skin: "#f1f5f9",
    hair: "#6d28d9",
    shirt: "#4c1d95",
    character: "neon_cat",
  },
  friendly_bot: {
    id: "friendly_bot",
    label: "Bot",
    bgFrom: "#1e293b",
    bgTo: "#0f766e",
    accent: "#5eead4",
    skin: "#cbd5e1",
    hair: "#0d9488",
    shirt: "#334155",
    character: "friendly_bot",
  },
  scholar: {
    id: "scholar",
    label: "Scholar",
    bgFrom: "#1e1b4b",
    bgTo: "#4f46e5",
    accent: "#c7d2fe",
    skin: "#e5b899",
    hair: "#292524",
    shirt: "#3730a3",
    character: "scholar",
  },
  gamer: {
    id: "gamer",
    label: "Gamer",
    bgFrom: "#162238",
    bgTo: "#2563eb",
    accent: "#93c5fd",
    skin: "#f1c2a0",
    hair: "#0f172a",
    shirt: "#1d4ed8",
    character: "gamer",
  },
};

export const LEGACY_PRESET_MAP: Record<LegacyAvatarPresetId, AvatarPresetId> = {
  aurora: "dev_coder",
  cyber: "gamer",
  emerald: "astronaut",
  sunset: "cyber_fox",
  nebula: "neon_cat",
  indigo: "scholar",
  minimal: "friendly_bot",
  prism: "designer",
};

export const AVATAR_PRESET_IDS = Object.keys(AVATAR_PRESETS) as AvatarPresetId[];

export function normalizeAvatarPresetId(rawId?: string | null): AvatarPresetId | null {
  if (!rawId) return null;
  const cleaned = rawId.startsWith("preset:") ? rawId.slice("preset:".length) : rawId;
  if (cleaned in AVATAR_PRESETS) return cleaned as AvatarPresetId;
  if (cleaned in LEGACY_PRESET_MAP) return LEGACY_PRESET_MAP[cleaned as LegacyAvatarPresetId];
  return null;
}

export function isAvatarPreset(value?: string | null): value is `preset:${string}` {
  if (!value || !value.startsWith("preset:")) return false;
  return normalizeAvatarPresetId(value) !== null;
}

export function getAvatarPresetConfig(value?: string | null): AvatarPresetConfig {
  const normalized = normalizeAvatarPresetId(value);
  if (normalized) {
    return AVATAR_PRESETS[normalized];
  }
  return AVATAR_PRESETS.dev_coder;
}

export function getDefaultPresetForUser(seed?: string | null): `preset:${AvatarPresetId}` {
  const input = (seed || "manageo-user").trim();
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  const idx = hash % AVATAR_PRESET_IDS.length;
  return `preset:${AVATAR_PRESET_IDS[idx]}`;
}

export function resolveUserAvatarUrl(user: {
  id?: string | null;
  _id?: unknown;
  name?: string | null;
  avatarUrl?: string | null;
  avatarPublicId?: string | null;
}): string {
  if (user.avatarPublicId && user.avatarPublicId.trim()) {
    return `/api/assets/${encodeURIComponent(user.avatarPublicId.trim()).replace(/%2F/g, "/")}?resourceType=image`;
  }
  if (user.avatarUrl && user.avatarUrl.trim()) {
    const trimmed = user.avatarUrl.trim();
    if (trimmed.startsWith("preset:")) {
      const normalized = normalizeAvatarPresetId(trimmed);
      if (normalized) return `preset:${normalized}`;
    }
    return trimmed;
  }
  const seed = String(user.id || user._id || user.name || "user");
  return getDefaultPresetForUser(seed);
}
