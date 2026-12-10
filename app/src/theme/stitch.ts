import React, { createContext, useContext, useEffect, useState } from "react";
import * as SecureStore from "expo-secure-store";

export type ThemeMode = "light" | "dark";

export interface StitchPalette {
  mode: ThemeMode;
  background: string;
  surface: string;
  surfaceContainerLowest: string;
  surfaceContainerLow: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiary: string;
  tertiaryContainer: string;
  onSurface: string;
  onSurfaceVariant: string;
  outline: string;
  outlineVariant: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  success: string;
  onSuccess: string;
  warning: string;
  onWarning: string;
  // WhatsApp-style incoming / outgoing bubble tokens
  bubbleIncoming: string;
  bubbleIncomingBorder: string;
  bubbleIncomingText: string;
  bubbleIncomingMeta: string;
  bubbleOutgoing: string;
  bubbleOutgoingBorder: string;
  bubbleOutgoingText: string;
  bubbleOutgoingMeta: string;
  bubbleReplyBgIncoming: string;
  bubbleReplyBgOutgoing: string;
  tickDefault: string;
  tickRead: string;
  onlineDot: string;
}

export const STITCH_LIGHT: StitchPalette = {
  mode: "light",
  background: "#f4f7fb",
  surface: "#ffffff",
  surfaceContainerLowest: "#ffffff",
  surfaceContainerLow: "#f8fafd",
  surfaceContainer: "#eef3f9",
  surfaceContainerHigh: "#e2eaf3",
  surfaceContainerHighest: "#d5e0ec",
  primary: "#0369a1",
  onPrimary: "#ffffff",
  primaryContainer: "#e0f2fe",
  onPrimaryContainer: "#0c4a6e",
  secondary: "#33658a",
  secondaryContainer: "#dbeafe",
  onSecondaryContainer: "#1e3a5f",
  tertiary: "#7e22ce",
  tertiaryContainer: "#f3e8ff",
  onSurface: "#0f172a",
  onSurfaceVariant: "#475569",
  outline: "#64748b",
  outlineVariant: "#cbd5e1",
  error: "#dc2626",
  onError: "#ffffff",
  errorContainer: "#fee2e2",
  onErrorContainer: "#991b1b",
  success: "#15803d",
  onSuccess: "#ffffff",
  warning: "#d97706",
  onWarning: "#ffffff",
  bubbleIncoming: "#ffffff",
  bubbleIncomingBorder: "#cbd5e1",
  bubbleIncomingText: "#0f172a",
  bubbleIncomingMeta: "#64748b",
  bubbleOutgoing: "#0369a1",
  bubbleOutgoingBorder: "#0284c7",
  bubbleOutgoingText: "#ffffff",
  bubbleOutgoingMeta: "rgba(255, 255, 255, 0.78)",
  bubbleReplyBgIncoming: "#eef3f9",
  bubbleReplyBgOutgoing: "rgba(255, 255, 255, 0.16)",
  tickDefault: "rgba(255, 255, 255, 0.72)",
  tickRead: "#7dd3fc",
  onlineDot: "#22c55e",
};

export const STITCH_DARK: StitchPalette = {
  mode: "dark",
  background: "#0a0e1a",
  surface: "#0f1524",
  surfaceContainerLowest: "#0a0e1a",
  surfaceContainerLow: "#111828",
  surfaceContainer: "#141c2e",
  surfaceContainerHigh: "#1a2438",
  surfaceContainerHighest: "#202c42",
  primary: "#7dd3fc",
  onPrimary: "#001f2e",
  primaryContainer: "#0e4d6e",
  onPrimaryContainer: "#c8eaff",
  secondary: "#88b4cc",
  secondaryContainer: "#1a3a4e",
  onSecondaryContainer: "#c0d8e8",
  tertiary: "#c8a0f0",
  tertiaryContainer: "#3d2060",
  onSurface: "#e0e8f0",
  onSurfaceVariant: "#a0b4c4",
  outline: "#4a6070",
  outlineVariant: "#2a3a48",
  error: "#ff6b6b",
  onError: "#1a0000",
  errorContainer: "#3d1414",
  onErrorContainer: "#ffb3b3",
  success: "#22c55e",
  onSuccess: "#09090b",
  warning: "#fbbf24",
  onWarning: "#09090b",
  bubbleIncoming: "#1a2438",
  bubbleIncomingBorder: "#2a3a48",
  bubbleIncomingText: "#e0e8f0",
  bubbleIncomingMeta: "#a0b4c4",
  bubbleOutgoing: "#0e4d6e",
  bubbleOutgoingBorder: "#1d6c96",
  bubbleOutgoingText: "#f0f9ff",
  bubbleOutgoingMeta: "rgba(224, 242, 254, 0.78)",
  bubbleReplyBgIncoming: "#141c2e",
  bubbleReplyBgOutgoing: "rgba(125, 211, 252, 0.14)",
  tickDefault: "rgba(224, 242, 254, 0.65)",
  tickRead: "#7dd3fc",
  onlineDot: "#22c55e",
};

export function getStitchPalette(mode: ThemeMode): StitchPalette {
  return mode === "dark" ? STITCH_DARK : STITCH_LIGHT;
}

const THEME_STORE_KEY = "manageo_stitch_theme_mode";

interface StitchThemeContextValue {
  mode: ThemeMode;
  palette: StitchPalette;
  setMode: (mode: ThemeMode) => void;
  toggleTheme: () => void;
}

const StitchThemeContext = createContext<StitchThemeContextValue>({
  mode: "dark",
  palette: STITCH_DARK,
  setMode: () => {},
  toggleTheme: () => {},
});

export function StitchThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>("dark");

  useEffect(() => {
    (async () => {
      try {
        if (typeof SecureStore?.getItemAsync === "function") {
          const saved = await SecureStore.getItemAsync(THEME_STORE_KEY);
          if (saved === "light" || saved === "dark") {
            setModeState(saved);
          }
        }
      } catch {
        // Fallback default dark
      }
    })();
  }, []);

  const setMode = (next: ThemeMode) => {
    setModeState(next);
    try {
      if (typeof SecureStore?.setItemAsync === "function") {
        void SecureStore.setItemAsync(THEME_STORE_KEY, next);
      }
    } catch {
      // Ignore in test environments
    }
  };

  const toggleTheme = () => setMode(mode === "dark" ? "light" : "dark");

  return React.createElement(
    StitchThemeContext.Provider,
    { value: { mode, palette: getStitchPalette(mode), setMode, toggleTheme } },
    children
  );
}

export function useStitchTheme(): StitchThemeContextValue {
  return useContext(StitchThemeContext);
}
