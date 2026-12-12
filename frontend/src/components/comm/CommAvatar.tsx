"use client";

import React, { useState } from "react";
import { Users } from "lucide-react";
import {
  getAvatarPresetConfig,
  getDefaultPresetForUser,
  isAvatarPreset,
  type AvatarPresetConfig,
} from "@/lib/comm/avatars";

interface CommAvatarProps {
  name: string;
  userId?: string;
  avatarUrl?: string | null;
  size?: "2xs" | "xs" | "sm" | "md" | "lg" | "xl";
  shape?: "circle" | "squircle";
  online?: boolean;
  isGroup?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<CommAvatarProps["size"]>, string> = {
  "2xs": "h-4 w-4 text-[8px]",
  xs: "h-7 w-7 text-[10px]",
  sm: "h-9 w-9 text-xs",
  md: "h-11 w-11 text-sm",
  lg: "h-16 w-16 text-lg",
  xl: "h-24 w-24 text-2xl",
};

const DOT_CLASSES: Record<NonNullable<CommAvatarProps["size"]>, string> = {
  "2xs": "h-1.5 w-1.5 border",
  xs: "h-2 w-2 border",
  sm: "h-2.5 w-2.5 border-2",
  md: "h-3 w-3 border-2",
  lg: "h-3.5 w-3.5 border-2",
  xl: "h-4 w-4 border-2",
};

function CharacterIllustration({ preset }: { preset: AvatarPresetConfig }) {
  const { character, bgFrom, bgTo, accent, skin, hair, shirt } = preset;

  return (
    <svg viewBox="0 0 64 64" className="h-full w-full select-none" aria-hidden="true">
      <defs>
        <linearGradient id={`bg-${character}`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={bgFrom} />
          <stop offset="100%" stopColor={bgTo} />
        </linearGradient>
      </defs>

      <rect width="64" height="64" fill={`url(#bg-${character})`} />
      <circle cx="50" cy="14" r="14" fill={accent} fillOpacity="0.14" />

      {/* Shoulders / Outfit */}
      <path d="M12 64 C13 48, 22 44, 32 44 C42 44, 51 48, 52 64 Z" fill={shirt} />
      <path d="M26 44 L32 50 L38 44" fill="none" stroke={accent} strokeWidth="2" strokeOpacity="0.7" />

      {character === "astronaut" && (
        <>
          <circle cx="32" cy="30" r="17" fill="#f8fafc" stroke="#94a3b8" strokeWidth="1.5" />
          <rect x="20" y="21" width="24" height="16" rx="8" fill="#0f172a" />
          <path d="M23 25 C26 23, 30 23, 33 24" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" fill="none" />
          <circle cx="27" cy="29" r="1.7" fill="#38bdf8" />
          <circle cx="37" cy="29" r="1.7" fill="#38bdf8" />
        </>
      )}

      {character === "friendly_bot" && (
        <>
          <rect x="30.5" y="7" width="3" height="7" rx="1.5" fill={accent} />
          <circle cx="32" cy="6.5" r="2.5" fill="#fbbf24" />
          <rect x="17" y="14" width="30" height="27" rx="9" fill={skin} />
          <rect x="21" y="20" width="22" height="11" rx="5" fill="#0f172a" />
          <circle cx="27" cy="25.5" r="2.2" fill={accent} />
          <circle cx="37" cy="25.5" r="2.2" fill={accent} />
          <path d="M27 35 Q32 38 37 35" stroke="#0f172a" strokeWidth="2" strokeLinecap="round" fill="none" />
        </>
      )}

      {(character === "cyber_fox" || character === "neon_cat") && (
        <>
          {/* Animal Ears */}
          <polygon points="16,26 19,10 29,19" fill={hair} />
          <polygon points="48,26 45,10 35,19" fill={hair} />
          <polygon points="18.5,24 20.5,14 26.5,19.5" fill={accent} fillOpacity="0.75" />
          <polygon points="45.5,24 43.5,14 37.5,19.5" fill={accent} fillOpacity="0.75" />
          {/* Face */}
          <ellipse cx="32" cy="30" rx="15" ry="13.5" fill={skin} />
          {character === "cyber_fox" && (
            <path d="M20 33 Q32 42 44 33 Q39 44 32 44 Q25 44 20 33 Z" fill="#fff7ed" />
          )}
          <circle cx="26.5" cy="28" r="2" fill="#0f172a" />
          <circle cx="37.5" cy="28" r="2" fill="#0f172a" />
          <circle cx="27.2" cy="27.3" r="0.7" fill="#ffffff" />
          <circle cx="38.2" cy="27.3" r="0.7" fill="#ffffff" />
          <polygon points="30.5,32 33.5,32 32,34" fill="#0f172a" />
          <path d="M28 36 Q32 39 36 36" stroke="#0f172a" strokeWidth="1.6" strokeLinecap="round" fill="none" />
        </>
      )}

      {(character === "dev_coder" ||
        character === "designer" ||
        character === "scholar" ||
        character === "gamer") && (
        <>
          {/* Neck */}
          <rect x="28" y="38" width="8" height="7" rx="3" fill={skin} />
          {/* Head */}
          <circle cx="32" cy="28" r="13.5" fill={skin} />
          {/* Hair / Hat */}
          {character === "designer" ? (
            <>
              <path d="M18 24 C19 13, 39 10, 46 21 C41 20, 25 20, 18 24 Z" fill={hair} />
              <ellipse cx="31" cy="14" rx="12" ry="5" fill="#fb7185" />
            </>
          ) : (
            <path
              d="M18.5 26 C18.5 14, 45.5 14, 45.5 26 C42 20, 23 20, 18.5 26 Z"
              fill={hair}
            />
          )}

          {/* Gamer Headphones */}
          {character === "gamer" && (
            <>
              <path d="M17 28 C17 13, 47 13, 47 28" fill="none" stroke={accent} strokeWidth="3" />
              <rect x="14.5" y="24" width="5" height="9" rx="2.5" fill="#1e293b" stroke={accent} strokeWidth="1.2" />
              <rect x="44.5" y="24" width="5" height="9" rx="2.5" fill="#1e293b" stroke={accent} strokeWidth="1.2" />
            </>
          )}

          {/* Eyes */}
          <circle cx="26.5" cy="28.5" r="1.8" fill="#0f172a" />
          <circle cx="37.5" cy="28.5" r="1.8" fill="#0f172a" />

          {/* Glasses for Coder / Scholar */}
          {(character === "dev_coder" || character === "scholar") && (
            <g fill="none" stroke="#0f172a" strokeWidth="1.6">
              <rect x="21.5" y="25" width="9" height="7" rx="2.5" />
              <rect x="33.5" y="25" width="9" height="7" rx="2.5" />
              <line x1="30.5" y1="28.5" x2="33.5" y2="28.5" />
            </g>
          )}

          {/* Smile */}
          <path d="M27.5 34.5 Q32 38 36.5 34.5" stroke="#7c2d12" strokeWidth="1.7" strokeLinecap="round" fill="none" />
        </>
      )}
    </svg>
  );
}

export function CommAvatar({
  name,
  userId,
  avatarUrl,
  size = "md",
  shape = "circle",
  online = false,
  isGroup = false,
  className = "",
}: CommAvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const imgFailed = Boolean(avatarUrl && failedUrl === avatarUrl);

  const radiusClass =
    shape === "squircle"
      ? size === "xl"
        ? "rounded-3xl"
        : "rounded-2xl"
      : "rounded-full";
  const sizeClass = SIZE_CLASSES[size];

  const effectiveUrl =
    avatarUrl && !imgFailed ? avatarUrl : getDefaultPresetForUser(userId || name);
  const presetMode = isAvatarPreset(effectiveUrl) || imgFailed;
  const preset = getAvatarPresetConfig(
    isAvatarPreset(effectiveUrl) ? effectiveUrl : getDefaultPresetForUser(userId || name)
  );

  return (
    <div className={`relative inline-flex shrink-0 ${className}`}>
      <div
        className={`relative flex aspect-square shrink-0 items-center justify-center overflow-hidden font-bold ${
          size === "2xs" ? "" : "shadow-sm ring-1 ring-outline-variant/40"
        } ${sizeClass} ${radiusClass}`}
      >
        {isGroup && !avatarUrl ? (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-stitch-primary/20 via-primary-container/50 to-stitch-secondary/20 text-stitch-primary">
            <Users className={size === "lg" || size === "xl" ? "h-7 w-7" : "h-5 w-5"} />
          </div>
        ) : presetMode ? (
          <CharacterIllustration preset={preset} />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={effectiveUrl}
            alt={name}
            onError={() => setFailedUrl(avatarUrl || null)}
            className="h-full w-full object-cover"
          />
        )}
      </div>

      {online && (
        <span
          className={`absolute bottom-0 right-0 rounded-full border-surface-container-low bg-emerald-500 ${DOT_CLASSES[size]}`}
          title="Online"
        />
      )}
    </div>
  );
}
