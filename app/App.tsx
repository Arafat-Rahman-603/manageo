import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  AppState,
  BackHandler,
  Keyboard,
  Linking,
  NativeModules,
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
import * as Notifications from "expo-notifications";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { ManageoLogo } from "./src/components/ManageoLogo";
import { StitchThemeProvider, useStitchTheme } from "./src/theme/stitch";

export const PWA_APP_URL = "https://manageo.axiomixs.com/dashboard?pwa=true";
const PRODUCTION_ORIGIN = "https://manageo.axiomixs.com";

interface NativeBubbleStatusPayload {
  sdkInt: number;
  androidVersion: string;
  manufacturer: string;
  supported: boolean;
  notificationsEnabled: boolean;
  systemBubblesEnabled: boolean;
  appBubblePreference: "all" | "selected" | "none" | string;
  channelCanBubble: boolean;
  ready: boolean;
}

interface ManageoBubblesNativeModule {
  areBubblesAllowed?: () => Promise<boolean>;
  getBubbleStatus?: () => Promise<string>;
  getFcmToken?: () => Promise<string>;
  openBubbleSettings?: () => Promise<boolean>;
  openSystemBubbleSettings?: () => Promise<boolean>;
  showChatBubble?: (
    conversationId: string,
    senderName: string,
    messageText: string,
    targetUrl: string,
    autoExpand: boolean
  ) => Promise<boolean>;
}

function getNativeBubblesModule(): ManageoBubblesNativeModule | null {
  return (
    (NativeModules as { ManageoBubbles?: ManageoBubblesNativeModule })
      ?.ManageoBubbles ?? null
  );
}
const INTERNAL_HOSTS = new Set([
  "manageo.axiomixs.com",
  "www.manageo.axiomixs.com",
]);

const NATIVE_BRIDGE_BEFORE_LOAD = `
(function() {
  try {
    window.__MANAGEO_NATIVE_APP__ = true;
    document.documentElement.classList.add("pwa-standalone");
    document.documentElement.classList.add("manageo-native-app");
    document.documentElement.style.setProperty("--safe-area-top", "0px");
    document.documentElement.style.setProperty("--safe-area-bottom", "0px");

    var postTheme = function() {
      try {
        if (!window.ReactNativeWebView) return;
        var isLight = document.documentElement.classList.contains("light");
        window.ReactNativeWebView.postMessage(
          JSON.stringify({ type: "manageo_theme", resolved: isLight ? "light" : "dark" })
        );
      } catch (e) {}
    };

    if (typeof MutationObserver !== "undefined") {
      var obs = new MutationObserver(postTheme);
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    }
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", postTheme);
    } else {
      postTheme();
    }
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
  const [keyboardOpen, setKeyboardOpen] = useState(false);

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

  // Configure Android high-priority notification channels & sync initial OS permissions + Bubble diagnostics + Native FCM token
  const pushPermissionToWebView = useCallback(
    (
      permStatus: string,
      bubblesAllowed?: boolean,
      bubbleStatus?: NativeBubbleStatusPayload | null,
      fcmToken?: string | null
    ) => {
      const normalized =
        permStatus === "granted"
          ? "granted"
          : permStatus === "denied"
          ? "denied"
          : "default";
      const bubblesExpr =
        bubblesAllowed === undefined
          ? ""
          : `window.__MANAGEO_NATIVE_BUBBLES_ALLOWED__ = ${bubblesAllowed ? "true" : "false"};`;
      const statusExpr = bubbleStatus
        ? `window.__MANAGEO_NATIVE_BUBBLE_STATUS__ = ${JSON.stringify(bubbleStatus)};`
        : "";
      const tokenExpr =
        fcmToken && fcmToken.trim()
          ? `window.__MANAGEO_NATIVE_FCM_TOKEN__ = ${JSON.stringify(fcmToken.trim())};`
          : "";
      webViewRef.current?.injectJavaScript(`
        try {
          window.__MANAGEO_NATIVE_NOTIF_PERM__ = ${JSON.stringify(normalized)};
          ${bubblesExpr}
          ${statusExpr}
          ${tokenExpr}
          window.dispatchEvent(new Event("manageo-native-perm-change"));
        } catch (e) {}
        true;
      `);
    },
    []
  );

  const readNativeFcmToken = useCallback(async (): Promise<string | null> => {
    if (Platform.OS !== "android") return null;
    try {
      const modToken = await getNativeBubblesModule()
        ?.getFcmToken?.()
        .catch(() => "");
      if (modToken && modToken.trim()) {
        return modToken.trim();
      }
      const deviceToken = await Notifications.getDevicePushTokenAsync().catch(
        () => null
      );
      if (deviceToken && typeof deviceToken.data === "string" && deviceToken.data.trim()) {
        return deviceToken.data.trim();
      }
    } catch {
      // Ignore FCM token lookup error
    }
    return null;
  }, []);

  const readNativeBubbleStatus =
    useCallback(async (): Promise<{
      allowed: boolean;
      status: NativeBubbleStatusPayload | null;
    }> => {
      if (Platform.OS !== "android") {
        return { allowed: false, status: null };
      }
      const mod = getNativeBubblesModule();
      if (mod?.getBubbleStatus) {
        try {
          const raw = await mod.getBubbleStatus();
          const parsed = JSON.parse(raw) as NativeBubbleStatusPayload;
          return { allowed: Boolean(parsed?.ready), status: parsed };
        } catch {
          // Fallback to legacy areBubblesAllowed
        }
      }
      const allowed = Boolean(
        await (mod?.areBubblesAllowed?.().catch(() => false) ??
          Promise.resolve(false))
      );
      return { allowed, status: null };
    }, []);

  const syncNativeNotificationPermission = useCallback(async () => {
    try {
      const [current, bubbleInfo, fcmToken] = await Promise.all([
        Notifications.getPermissionsAsync(),
        readNativeBubbleStatus(),
        readNativeFcmToken(),
      ]);
      pushPermissionToWebView(
        current.status,
        bubbleInfo.allowed,
        bubbleInfo.status,
        fcmToken
      );
      return current;
    } catch {
      return null;
    }
  }, [pushPermissionToWebView, readNativeBubbleStatus, readNativeFcmToken]);

  // Setup foreground notification handler, Android channels, and initial runtime permissions
  useEffect(() => {
    let mounted = true;
    try {
      Notifications.setNotificationHandler({
        handleNotification: async () => ({
          shouldShowBanner: true,
          shouldShowList: true,
          shouldPlaySound: true,
          shouldSetBadge: true,
        }),
      });
    } catch {
      // Ignore if notification handler initialization fails on unsupported platform
    }
    (async () => {
      if (Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync("messages", {
          name: "Messages",
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 220, 120, 220],
          lightColor: "#7dd3fc",
        }).catch(() => {});
        await Notifications.setNotificationChannelAsync("calls", {
          name: "Incoming Calls",
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 400, 200, 400],
          lightColor: "#7dd3fc",
        }).catch(() => {});
        await Notifications.setNotificationChannelAsync("reminders", {
          name: "Reminders & Alerts",
          importance: Notifications.AndroidImportance.HIGH,
          lightColor: "#7dd3fc",
        }).catch(() => {});

        await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
          PermissionsAndroid.PERMISSIONS.CAMERA,
        ]).catch(() => {});
      }

      const existing = await Notifications.getPermissionsAsync().catch(() => null);
      if (existing && existing.status === "undetermined" && existing.canAskAgain) {
        await Notifications.requestPermissionsAsync().catch(() => existing);
      }
      if (mounted) {
        await syncNativeNotificationPermission();
      }
    })();

    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void syncNativeNotificationPermission();
      }
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, [pushPermissionToWebView, syncNativeNotificationPermission]);

  // Deep-link inside Manageo WebView when user taps an Android OS notification
  useEffect(() => {
    let sub: Notifications.EventSubscription | null = null;
    try {
      sub = Notifications.addNotificationResponseReceivedListener((response) => {
        const rawUrl = response.notification.request.content.data?.url;
        if (typeof rawUrl !== "string" || !rawUrl.trim()) return;
        const targetUrl = rawUrl.startsWith("/")
          ? `${PRODUCTION_ORIGIN}${rawUrl}`
          : rawUrl;
        if (!isInternalManageoUrl(targetUrl)) return;
        webViewRef.current?.injectJavaScript(`
          try {
            window.location.assign(${JSON.stringify(targetUrl)});
          } catch (e) {}
          true;
        `);
      });
    } catch {
      // Ignore if notification response listener cannot register
    }
    return () => {
      sub?.remove();
    };
  }, []);

  // Sync Android software keyboard open state with SafeAreaView bottom inset & WebView layout
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const onShow = Keyboard.addListener("keyboardDidShow", () => {
      setKeyboardOpen(true);
      webViewRef.current?.injectJavaScript(`
        try {
          document.documentElement.classList.add("manageo-keyboard-open");
        } catch (e) {}
        true;
      `);
    });
    const onHide = Keyboard.addListener("keyboardDidHide", () => {
      setKeyboardOpen(false);
      webViewRef.current?.injectJavaScript(`
        try {
          document.documentElement.classList.remove("manageo-keyboard-open");
        } catch (e) {}
        true;
      `);
    });
    return () => {
      onShow.remove();
      onHide.remove();
    };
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
    async (event: WebViewMessageEvent) => {
      try {
        const parsed = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          resolved?: string;
          title?: string;
          body?: string;
          url?: string;
          tag?: string;
          conversationId?: string;
          channel?: string;
          silent?: boolean;
        };
        if (
          parsed.type === "manageo_theme" &&
          (parsed.resolved === "light" || parsed.resolved === "dark")
        ) {
          setMode(parsed.resolved);
          return;
        }
        if (parsed.type === "manageo_notify") {
          const perm = await Notifications.getPermissionsAsync().catch(() => null);
          if (!perm || perm.status !== "granted") {
            pushPermissionToWebView(perm?.status ?? "denied");
            return;
          }
          const rawUrl = parsed.url || "/dashboard";
          const fullUrl = rawUrl.startsWith("/")
            ? `${PRODUCTION_ORIGIN}${rawUrl}`
            : rawUrl;
          const channelId =
            parsed.channel === "calls" || parsed.channel === "messages"
              ? parsed.channel
              : "reminders";

          if (Platform.OS === "android" && channelId === "messages") {
            const bubblesMod = getNativeBubblesModule();
            if (bubblesMod?.showChatBubble) {
              const convKey =
                parsed.conversationId || parsed.tag || "manageo-chat";
              const shown = await bubblesMod
                .showChatBubble(
                  convKey,
                  parsed.title || "Manageo",
                  parsed.body || "New message",
                  fullUrl,
                  false
                )
                .catch(() => false);
              if (shown) return;
            }
          }

          await Notifications.scheduleNotificationAsync({
            content: {
              title: parsed.title || "Manageo",
              body: parsed.body || "",
              sound: !parsed.silent,
              data: { url: rawUrl },
            },
            trigger: Platform.OS === "android" ? { channelId } : null,
          }).catch(() => {});
          return;
        }
        if (parsed.type === "manageo_open_bubble_settings") {
          const opened = await getNativeBubblesModule()
            ?.openBubbleSettings?.()
            .catch(() => false);
          if (!opened) {
            void Linking.openSettings().catch(() => {});
          }
          return;
        }
        if (parsed.type === "manageo_open_system_bubble_settings") {
          const mod = getNativeBubblesModule();
          const opened =
            (await mod?.openSystemBubbleSettings?.().catch(() => false)) ||
            (await mod?.openBubbleSettings?.().catch(() => false));
          if (!opened) {
            void Linking.openSettings().catch(() => {});
          }
          return;
        }
        if (parsed.type === "manageo_refresh_bubble_status") {
          await syncNativeNotificationPermission();
          return;
        }
        if (parsed.type === "manageo_test_bubble") {
          const bubblesMod = getNativeBubblesModule();
          let ok = false;
          if (bubblesMod?.showChatBubble) {
            ok = await bubblesMod
              .showChatBubble(
                "manageo-demo",
                "Manageo Chat Head",
                "Tap this circular bubble to open Manageo Messenger over any app!",
                `${PRODUCTION_ORIGIN}/dashboard/messages?bubble=1`,
                true
              )
              .catch(() => false);
          }
          await syncNativeNotificationPermission();
          webViewRef.current?.injectJavaScript(`
            try {
              window.dispatchEvent(new CustomEvent("manageo-test-bubble-result", { detail: { ok: ${ok ? "true" : "false"} } }));
            } catch (e) {}
            true;
          `);
          return;
        }
        if (parsed.type === "manageo_request_notif_perm") {
          const req = await Notifications.requestPermissionsAsync().catch(() => null);
          const status = req?.status ?? "denied";
          const [bubbleInfo, fcmToken] = await Promise.all([
            readNativeBubbleStatus(),
            readNativeFcmToken(),
          ]);
          pushPermissionToWebView(
            status,
            bubbleInfo.allowed,
            bubbleInfo.status,
            fcmToken
          );
          if (status !== "granted" && req?.canAskAgain === false) {
            void Linking.openSettings().catch(() => {});
          }
          return;
        }
        if (parsed.type === "manageo_open_settings") {
          void Linking.openSettings().catch(() => {});
        }
      } catch {
        // Ignore non-JSON messages from page scripts
      }
    },
    [pushPermissionToWebView, readNativeBubbleStatus, readNativeFcmToken, setMode, syncNativeNotificationPermission]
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
      edges={keyboardOpen ? ["top"] : ["top", "bottom"]}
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
        <View style={[styles.webviewWrap, { backgroundColor: palette.background }]}>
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
            androidLayerType="hardware"
            mediaPlaybackRequiresUserAction={false}
            mediaCapturePermissionGrantType="grant"
            pullToRefreshEnabled
            setSupportMultipleWindows={false}
            textZoom={100}
            bounces={false}
            overScrollMode="content"
            onMessage={(e) => {
              void handleBridgeMessage(e);
            }}
            onShouldStartLoadWithRequest={handleShouldStartLoad}
            onNavigationStateChange={(nav) => setCanGoBack(nav.canGoBack)}
            onLoadStart={() => {
              setHasError(false);
              setProgress(0.12);
            }}
            onLoadProgress={({ nativeEvent }) => setProgress(nativeEvent.progress)}
            onLoadEnd={() => {
              setProgress(1);
              void syncNativeNotificationPermission();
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
        </View>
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

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: unknown) {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : "Unexpected UI error",
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <View style={[styles.errorContainer, { backgroundColor: "#0a0e1a" }]}>
          <View
            style={[
              styles.errorCard,
              { backgroundColor: "#111827", borderColor: "#1f2937" },
            ]}
          >
            <ManageoLogo variant="icon" />
            <Text style={[styles.errorTitle, { color: "#f8fafc" }]}>
              Manageo Restart Needed
            </Text>
            <Text style={[styles.errorSubtitle, { color: "#94a3b8" }]}>
              {this.state.message || "A startup issue occurred. Tap Retry to reload."}
            </Text>
            <Pressable
              onPress={() => this.setState({ hasError: false, message: "" })}
              style={[styles.retryBtn, { backgroundColor: "#7dd3fc" }]}
            >
              <Ionicons name="refresh" size={16} color="#0a0e1a" />
              <Text style={[styles.retryText, { color: "#0a0e1a" }]}>Retry</Text>
            </Pressable>
          </View>
        </View>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StitchThemeProvider>
        <AppErrorBoundary>
          <PwaShell />
        </AppErrorBoundary>
      </StitchThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  webviewWrap: {
    flex: 1,
    overflow: "hidden",
  },
  webview: {
    flex: 1,
    opacity: 0.99,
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
