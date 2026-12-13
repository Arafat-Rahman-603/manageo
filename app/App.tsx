import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Linking,
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { Ionicons } from "@expo/vector-icons";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { ManageoLogo } from "./src/components/ManageoLogo";
import { StitchThemeProvider, useStitchTheme } from "./src/theme/stitch";

export const PWA_APP_URL = "https://manageo.axiomixs.com/dashboard?pwa=true";
const INTERNAL_HOSTS = new Set([
  "manageo.axiomixs.com",
  "www.manageo.axiomixs.com",
]);

const NATIVE_BRIDGE_BEFORE_LOAD = `
(function() {
  try {
    window.__MANAGEO_NATIVE_APP__ = true;
    document.documentElement.classList.add("pwa-standalone");
    document.documentElement.style.setProperty("--safe-area-top", "0px");
    document.documentElement.style.setProperty("--safe-area-bottom", "0px");
  } catch (e) {}
})();
true;
`;

export function isInternalManageoUrl(rawUrl: string): boolean {
  const url = (rawUrl || "").trim();
  if (!url) return true;
  if (
    url.startsWith("about:") ||
    url.startsWith("blob:") ||
    url.startsWith("data:")
  ) {
    return true;
  }
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      INTERNAL_HOSTS.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

function PwaShell() {
  const { mode, palette, setMode } = useStitchTheme();
  const webViewRef = useRef<WebView | null>(null);

  const [canGoBack, setCanGoBack] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [progress, setProgress] = useState(0);
  const [splashVisible, setSplashVisible] = useState(true);

  const splashOpacity = useRef(new Animated.Value(1)).current;
  const splashDismissedRef = useRef(false);

  const dismissSplash = useCallback(() => {
    if (splashDismissedRef.current) return;
    splashDismissedRef.current = true;
    Animated.timing(splashOpacity, {
      toValue: 0,
      duration: 260,
      useNativeDriver: true,
    }).start(() => {
      setSplashVisible(false);
    });
  }, [splashOpacity]);

  // Safety timeout in case slow network stalls initial splash fade
  useEffect(() => {
    const timer = setTimeout(() => {
      dismissSplash();
    }, 5500);
    return () => clearTimeout(timer);
  }, [dismissSplash]);

  // Request Android runtime mic & camera permissions for calls / voice notes / attachments
  useEffect(() => {
    if (Platform.OS !== "android") return;
    void PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      PermissionsAndroid.PERMISSIONS.CAMERA,
    ]).catch(() => {
      // Ignore permission errors; OS prompts on demand if declined
    });
  }, []);

  // Android hardware back button navigates inside Manageo PWA history first
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (canGoBack && webViewRef.current) {
        webViewRef.current.goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [canGoBack]);

  const handleBridgeMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const parsed = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          resolved?: string;
        };
        if (
          parsed.type === "manageo_theme" &&
          (parsed.resolved === "light" || parsed.resolved === "dark")
        ) {
          setMode(parsed.resolved);
        }
      } catch {
        // Ignore non-JSON messages from page scripts
      }
    },
    [setMode]
  );

  const handleShouldStartLoad = useCallback(
    (request: { url: string }) => {
      const url = request.url || "";
      if (isInternalManageoUrl(url)) {
        return true;
      }
      void Linking.openURL(url).catch(() => {});
      return false;
    },
    []
  );

  const handleRetry = useCallback(() => {
    setHasError(false);
    setProgress(0.15);
    webViewRef.current?.reload();
  }, []);

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: palette.background }]}
      edges={["top", "bottom"]}
    >
      <StatusBar
        style={mode === "dark" ? "light" : "dark"}
        backgroundColor={palette.background}
      />

      {/* Subtle top progress bar during navigation */}
      {progress > 0 && progress < 1 && !hasError && (
        <View style={[styles.progressTrack, { backgroundColor: palette.surfaceContainer }]}>
          <View
            style={[
              styles.progressFill,
              {
                width: `${Math.round(progress * 100)}%`,
                backgroundColor: palette.primary,
              },
            ]}
          />
        </View>
      )}

      {hasError ? (
        <View style={[styles.errorContainer, { backgroundColor: palette.background }]}>
          <View
            style={[
              styles.errorCard,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <ManageoLogo variant="icon" />
            <Text style={[styles.errorTitle, { color: palette.onSurface }]}>
              Connection Interrupted
            </Text>
            <Text style={[styles.errorSubtitle, { color: palette.onSurfaceVariant }]}>
              Could not reach Manageo servers. Check your internet connection and tap Retry.
            </Text>
            <Pressable
              onPress={handleRetry}
              style={[styles.retryBtn, { backgroundColor: palette.primary }]}
            >
              <Ionicons name="refresh" size={16} color={palette.onPrimary} />
              <Text style={[styles.retryText, { color: palette.onPrimary }]}>
                Retry Connection
              </Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <WebView
          ref={webViewRef}
          source={{ uri: PWA_APP_URL }}
          style={[styles.webview, { backgroundColor: palette.background }]}
          injectedJavaScriptBeforeContentLoaded={NATIVE_BRIDGE_BEFORE_LOAD}
          javaScriptEnabled
          domStorageEnabled
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          cacheEnabled
          allowFileAccess
          allowsInlineMediaPlayback
          allowsFullscreenVideo
          mediaPlaybackRequiresUserAction={false}
          mediaCapturePermissionGrantType="grant"
          pullToRefreshEnabled
          setSupportMultipleWindows={false}
          textZoom={100}
          bounces={false}
          overScrollMode="content"
          onMessage={handleBridgeMessage}
          onShouldStartLoadWithRequest={handleShouldStartLoad}
          onNavigationStateChange={(nav) => setCanGoBack(nav.canGoBack)}
          onLoadStart={() => {
            setHasError(false);
            setProgress(0.12);
          }}
          onLoadProgress={({ nativeEvent }) => setProgress(nativeEvent.progress)}
          onLoadEnd={() => {
            setProgress(1);
            dismissSplash();
          }}
          onError={() => {
            setHasError(true);
            dismissSplash();
          }}
          onHttpError={(e) => {
            if (e.nativeEvent.statusCode >= 500) {
              setHasError(true);
            }
          }}
        />
      )}

      {splashVisible && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.splashOverlay,
            {
              backgroundColor: palette.background,
              opacity: splashOpacity,
            },
          ]}
        >
          <ManageoLogo variant="auth" />
          <Text style={[styles.splashSub, { color: palette.onSurfaceVariant }]}>
            Personal Operating System
          </Text>
          <ActivityIndicator
            size="large"
            color={palette.primary}
            style={{ marginTop: 22 }}
          />
        </Animated.View>
      )}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StitchThemeProvider>
        <PwaShell />
      </StitchThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  webview: {
    flex: 1,
  },
  progressTrack: {
    height: 2.5,
    width: "100%",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
  },
  splashOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 50,
  },
  splashSub: {
    marginTop: 8,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.4,
  },
  errorContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  errorCard: {
    width: "100%",
    maxWidth: 340,
    borderRadius: 24,
    borderWidth: 1,
    padding: 24,
    alignItems: "center",
    gap: 12,
  },
  errorTitle: {
    fontSize: 18,
    fontWeight: "800",
    marginTop: 4,
  },
  errorSubtitle: {
    fontSize: 13,
    textAlign: "center",
    lineHeight: 19,
  },
  retryBtn: {
    marginTop: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    paddingHorizontal: 18,
    paddingVertical: 11,
  },
  retryText: {
    fontSize: 14,
    fontWeight: "700",
  },
});
