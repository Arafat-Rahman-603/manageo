import React, { useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  Line,
  LinearGradient,
  Path,
  Polygon,
  Rect,
  Stop,
} from "react-native-svg";
import { getAssetAuthHeaders, getBaseUrl, resolveAssetUrl } from "../services/api";
import { getStitchPalette, type ThemeMode } from "../theme/stitch";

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

export function isAvatarPreset(value?: string | null): value is string {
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

function CharacterSvg({ preset, size }: { preset: AvatarPresetConfig; size: number }) {
  const { character, bgFrom, bgTo, accent, skin, hair, shirt } = preset;
  const gradId = `bg-${character}`;

  return (
    <Svg width={size} height={size} viewBox="0 0 64 64">
      <Defs>
        <LinearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <Stop offset="0%" stopColor={bgFrom} />
          <Stop offset="100%" stopColor={bgTo} />
        </LinearGradient>
      </Defs>

      <Rect width={64} height={64} fill={`url(#${gradId})`} />
      <Circle cx={50} cy={14} r={14} fill={accent} fillOpacity={0.14} />

      {/* Shoulders / Outfit */}
      <Path d="M12 64 C13 48, 22 44, 32 44 C42 44, 51 48, 52 64 Z" fill={shirt} />
      <Path d="M26 44 L32 50 L38 44" fill="none" stroke={accent} strokeWidth={2} strokeOpacity={0.7} />

      {character === "astronaut" && (
        <G>
          <Circle cx={32} cy={30} r={17} fill="#f8fafc" stroke="#94a3b8" strokeWidth={1.5} />
          <Rect x={20} y={21} width={24} height={16} rx={8} fill="#0f172a" />
          <Path d="M23 25 C26 23, 30 23, 33 24" stroke="#38bdf8" strokeWidth={2} strokeLinecap="round" fill="none" />
          <Circle cx={27} cy={29} r={1.7} fill="#38bdf8" />
          <Circle cx={37} cy={29} r={1.7} fill="#38bdf8" />
        </G>
      )}

      {character === "friendly_bot" && (
        <G>
          <Rect x={30.5} y={7} width={3} height={7} rx={1.5} fill={accent} />
          <Circle cx={32} cy={6.5} r={2.5} fill="#fbbf24" />
          <Rect x={17} y={14} width={30} height={27} rx={9} fill={skin} />
          <Rect x={21} y={20} width={22} height={11} rx={5} fill="#0f172a" />
          <Circle cx={27} cy={25.5} r={2.2} fill={accent} />
          <Circle cx={37} cy={25.5} r={2.2} fill={accent} />
          <Path d="M27 35 Q32 38 37 35" stroke="#0f172a" strokeWidth={2} strokeLinecap="round" fill="none" />
        </G>
      )}

      {(character === "cyber_fox" || character === "neon_cat") && (
        <G>
          <Polygon points="16,26 19,10 29,19" fill={hair} />
          <Polygon points="48,26 45,10 35,19" fill={hair} />
          <Polygon points="18.5,24 20.5,14 26.5,19.5" fill={accent} fillOpacity={0.75} />
          <Polygon points="45.5,24 43.5,14 37.5,19.5" fill={accent} fillOpacity={0.75} />
          <Ellipse cx={32} cy={30} rx={15} ry={13.5} fill={skin} />
          {character === "cyber_fox" && (
            <Path d="M20 33 Q32 42 44 33 Q39 44 32 44 Q25 44 20 33 Z" fill="#fff7ed" />
          )}
          <Circle cx={26.5} cy={28} r={2} fill="#0f172a" />
          <Circle cx={37.5} cy={28} r={2} fill="#0f172a" />
          <Circle cx={27.2} cy={27.3} r={0.7} fill="#ffffff" />
          <Circle cx={38.2} cy={27.3} r={0.7} fill="#ffffff" />
          <Polygon points="30.5,32 33.5,32 32,34" fill="#0f172a" />
          <Path d="M28 36 Q32 39 36 36" stroke="#0f172a" strokeWidth={1.6} strokeLinecap="round" fill="none" />
        </G>
      )}

      {(character === "dev_coder" ||
        character === "designer" ||
        character === "scholar" ||
        character === "gamer") && (
        <G>
          <Rect x={28} y={38} width={8} height={7} rx={3} fill={skin} />
          <Circle cx={32} cy={28} r={13.5} fill={skin} />
          {character === "designer" ? (
            <G>
              <Path d="M18 24 C19 13, 39 10, 46 21 C41 20, 25 20, 18 24 Z" fill={hair} />
              <Ellipse cx={31} cy={14} rx={12} ry={5} fill="#fb7185" />
            </G>
          ) : (
            <Path d="M18.5 26 C18.5 14, 45.5 14, 45.5 26 C42 20, 23 20, 18.5 26 Z" fill={hair} />
          )}

          {character === "gamer" && (
            <G>
              <Path d="M17 28 C17 13, 47 13, 47 28" fill="none" stroke={accent} strokeWidth={3} />
              <Rect x={14.5} y={24} width={5} height={9} rx={2.5} fill="#1e293b" stroke={accent} strokeWidth={1.2} />
              <Rect x={44.5} y={24} width={5} height={9} rx={2.5} fill="#1e293b" stroke={accent} strokeWidth={1.2} />
            </G>
          )}

          <Circle cx={26.5} cy={28.5} r={1.8} fill="#0f172a" />
          <Circle cx={37.5} cy={28.5} r={1.8} fill="#0f172a" />

          {(character === "dev_coder" || character === "scholar") && (
            <G fill="none" stroke="#0f172a" strokeWidth={1.6}>
              <Rect x={21.5} y={25} width={9} height={7} rx={2.5} />
              <Rect x={33.5} y={25} width={9} height={7} rx={2.5} />
              <Line x1={30.5} y1={28.5} x2={33.5} y2={28.5} />
            </G>
          )}

          <Path d="M27.5 34.5 Q32 38 36.5 34.5" stroke="#7c2d12" strokeWidth={1.7} strokeLinecap="round" fill="none" />
        </G>
      )}
    </Svg>
  );
}

export interface CharacterAvatarProps {
  name: string;
  userId?: string;
  avatarUrl?: string | null;
  size?: number;
  shape?: "circle" | "squircle";
  online?: boolean;
  isGroup?: boolean;
  themeMode?: ThemeMode;
}

export function CharacterAvatar({
  name,
  userId,
  avatarUrl,
  size = 44,
  shape = "circle",
  online = false,
  isGroup = false,
  themeMode = "dark",
}: CharacterAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const palette = getStitchPalette(themeMode);

  const radius = shape === "squircle" ? Math.round(size * 0.3) : Math.round(size / 2);
  const effectiveUrl = avatarUrl && !imgFailed ? avatarUrl : getDefaultPresetForUser(userId || name);
  const presetMode = isAvatarPreset(effectiveUrl) || imgFailed;
  const preset = getAvatarPresetConfig(
    isAvatarPreset(effectiveUrl) ? effectiveUrl : getDefaultPresetForUser(userId || name)
  );

  const resolvedRemoteUrl = !presetMode ? resolveAssetUrl(getBaseUrl(), effectiveUrl) : "";
  const isProtectedProxy = effectiveUrl.includes("/api/assets/");
  const headers = isProtectedProxy ? getAssetAuthHeaders() : undefined;

  const dotSize = Math.max(8, Math.round(size * 0.25));

  return (
    <View style={[styles.wrapper, { width: size, height: size }]}>
      <View
        style={[
          styles.frame,
          {
            width: size,
            height: size,
            borderRadius: radius,
            borderColor: palette.outlineVariant,
            backgroundColor: palette.surfaceContainerHigh,
          },
        ]}
      >
        {isGroup && !avatarUrl ? (
          <View style={[styles.groupBox, { backgroundColor: palette.primaryContainer }]}>
            <Ionicons
              name="people"
              size={Math.round(size * 0.48)}
              color={palette.primary}
            />
          </View>
        ) : presetMode ? (
          <CharacterSvg preset={preset} size={size} />
        ) : (
          <Image
            source={headers ? { uri: resolvedRemoteUrl, headers } : { uri: resolvedRemoteUrl }}
            accessibilityLabel={name}
            onError={() => setImgFailed(true)}
            style={{ width: size, height: size, borderRadius: radius }}
            resizeMode="cover"
          />
        )}
      </View>

      {online && (
        <View
          style={[
            styles.onlineDot,
            {
              width: dotSize,
              height: dotSize,
              borderRadius: dotSize / 2,
              backgroundColor: palette.onlineDot,
              borderColor: palette.surfaceContainerLow,
            },
          ]}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: "relative",
    flexShrink: 0,
  },
  frame: {
    overflow: "hidden",
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  groupBox: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  onlineDot: {
    position: "absolute",
    bottom: 0,
    right: 0,
    borderWidth: 2,
  },
});
