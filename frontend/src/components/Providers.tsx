"use client";

import "@/lib/init-env";
import { useEffect } from "react";
import { SessionProvider } from "next-auth/react";
import { LanguageProvider } from "@/context/LanguageContext";
import { ThemeProvider, type ThemeMode } from "@/context/ThemeContext";
import { FirebaseProvider } from "./notifications/FirebaseProvider";

export function Providers({
  children,
  defaultLanguage = "en",
  defaultTheme = "system",
}: {
  children: React.ReactNode;
  defaultLanguage?: "es" | "en";
  defaultTheme?: ThemeMode;
}) {


  return (
    <SessionProvider basePath="/api/auth">
      <ThemeProvider defaultTheme={defaultTheme}>
        <LanguageProvider defaultLanguage={defaultLanguage}>
          <FirebaseProvider>
            {children}
          </FirebaseProvider>
        </LanguageProvider>
      </ThemeProvider>
    </SessionProvider>
  );
}
