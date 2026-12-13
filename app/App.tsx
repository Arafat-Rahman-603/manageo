import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  AppState,
  type AppStateStatus,
  Easing,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import * as SecureStore from "expo-secure-store";
import { Ionicons } from "@expo/vector-icons";
import {
  callAction,
  getActiveWorkspaceId,
  getCalls,
  getConversations,
  getIncidents,
  getMe,
  getNotificationsList,
  getPreferences,
  getWorkspaces,
  hydrateAuthStorage,
  logout,
} from "./src/services/api";
import {
  AnimatedScreenTransition,
  type ScreenTransitionDirection,
} from "./src/components/AnimatedScreenTransition";
import { FloatingCallHead } from "./src/components/FloatingCallHead";
import { ManageoLogo } from "./src/components/ManageoLogo";
import { AdminPanelScreen } from "./src/screens/AdminPanelScreen";
import { AiAssistantScreen } from "./src/screens/AiAssistantScreen";
import { CallStageScreen, IncomingCallModal } from "./src/screens/CallStageScreen";
import { ChatThreadScreen } from "./src/screens/ChatThreadScreen";
import { CustomSectionsScreen } from "./src/screens/CustomSectionsScreen";
import { DocumentsScreen } from "./src/screens/DocumentsScreen";
import { HomeTabsScreen } from "./src/screens/HomeTabsScreen";
import { IncidentAlertModal } from "./src/screens/IncidentAlertModal";
import { LoginScreen } from "./src/screens/LoginScreen";
import { MoneyScreen } from "./src/screens/MoneyScreen";
import { NotesIdeasScreen } from "./src/screens/NotesIdeasScreen";
import { NotificationsScreen } from "./src/screens/NotificationsScreen";
import { ProfileSettingsScreen } from "./src/screens/ProfileSettingsScreen";
import { RoutinesScreen } from "./src/screens/RoutinesScreen";
import { SoundSettingsModal } from "./src/screens/SoundSettingsModal";
import { SupportScreen } from "./src/screens/SupportScreen";
import { TasksScreen } from "./src/screens/TasksScreen";
import { TeamWorkspaceScreen } from "./src/screens/TeamWorkspaceScreen";
import { TodayDashboardScreen } from "./src/screens/TodayDashboardScreen";
import { TrashScreen } from "./src/screens/TrashScreen";
import { VaultScreen } from "./src/screens/VaultScreen";
import { WorkspacesScreen } from "./src/screens/WorkspacesScreen";
import { StitchThemeProvider, useStitchTheme } from "./src/theme/stitch";
import type {
  ActiveCallDTO,
  AiIncidentCallDTO,
  CommConversationDTO,
  CommSettingsDTO,
  CommUser,
} from "./src/types/comm";
import { mobileRingtone } from "./src/utils/ringtoneAudio";

const DEFAULT_SETTINGS: CommSettingsDTO = {
  ringtone: "manageo_chime",
  ringtoneVolume: 0.8,
  muteMessageChime: false,
};

export type AppRouteKey =
  | "dashboard"
  | "today"
  | "tasks"
  | "routines"
  | "ideas"
  | "notes"
  | "messages"
  | "money"
  | "documents"
  | "vault"
  | "custom_sections"
  | "trash"
  | "notifications"
  | "workspaces"
  | "workspace_performance"
  | "workspace_members"
  | "workspace_roles"
  | "workspace_audit"
  | "admin"
  | "ai_assistant"
  | "support"
  | "profile"
  | "settings";

interface DrawerNavItem {
  key: AppRouteKey;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  badgeKey?: "messages" | "notifications";
}

interface DrawerNavGroup {
  title: string;
  items: DrawerNavItem[];
}

const PWA_DRAWER_GROUPS: DrawerNavGroup[] = [
  {
    title: "System",
    items: [
      { key: "dashboard", label: "Dashboard", icon: "grid-outline" },
      { key: "today", label: "Today", icon: "sunny-outline" },
    ],
  },
  {
    title: "Productivity",
    items: [
      { key: "tasks", label: "Tasks", icon: "checkbox-outline" },
      { key: "routines", label: "Routines", icon: "repeat-outline" },
      { key: "ideas", label: "Ideas", icon: "flash-outline" },
      { key: "notes", label: "Notes", icon: "book-outline" },
      {
        key: "messages",
        label: "Messages & Meet",
        icon: "chatbubbles-outline",
        badgeKey: "messages",
      },
    ],
  },
  {
    title: "Money",
    items: [
      { key: "money", label: "Money & Investments", icon: "wallet-outline" },
    ],
  },
  {
    title: "Personal",
    items: [
      { key: "documents", label: "Documents", icon: "folder-open-outline" },
      { key: "vault", label: "Vault", icon: "lock-closed-outline" },
      { key: "custom_sections", label: "Custom Sections", icon: "layers-outline" },
      { key: "trash", label: "Trash", icon: "trash-outline" },
    ],
  },
  {
    title: "Workspace",
    items: [
      { key: "workspaces", label: "Workspaces & Team", icon: "briefcase-outline" },
      {
        key: "notifications",
        label: "Notifications",
        icon: "notifications-outline",
        badgeKey: "notifications",
      },
    ],
  },
];

const ROUTE_ORDER: AppRouteKey[] = [
  "dashboard",
  "today",
  "tasks",
  "routines",
  "ideas",
  "notes",
  "messages",
  "money",
  "documents",
  "vault",
  "custom_sections",
  "trash",
  "workspaces",
  "workspace_performance",
  "workspace_members",
  "workspace_roles",
  "workspace_audit",
  "admin",
  "notifications",
  "ai_assistant",
  "profile",
  "settings",
  "support",
];

function normalizeRouteKey(rawKey: string): AppRouteKey | null {
  const k = rawKey.trim().toLowerCase();
  if (k === "dashboard" || k === "overview") return "dashboard";
  if (k === "today") return "today";
  if (k === "tasks") return "tasks";
  if (k === "routines") return "routines";
  if (k === "ideas") return "ideas";
  if (k === "notes" || k === "notes_ideas") return "notes";
  if (k === "messages" || k === "chat") return "messages";
  if (k === "money" || k === "finance" || k === "investments") return "money";
  if (k === "documents" || k === "docs") return "documents";
  if (k === "vault") return "vault";
  if (k === "custom-sections" || k === "custom_sections" || k === "systems") {
    return "custom_sections";
  }
  if (k === "trash") return "trash";
  if (k === "notifications") return "notifications";
  if (k === "workspaces") return "workspaces";
  if (k === "workspace_performance" || k === "performance") return "workspace_performance";
  if (k === "workspace_members" || k === "members") return "workspace_members";
  if (k === "workspace_roles" || k === "roles") return "workspace_roles";
  if (k === "workspace_audit" || k === "audit") return "workspace_audit";
  if (k === "admin") return "admin";
  if (k === "ai" || k === "ai_assistant" || k === "assistant") return "ai_assistant";
  if (k === "support") return "support";
  if (k === "profile") return "profile";
  if (k === "settings") return "settings";
  return null;
}

function AppShell() {
  const { mode: themeMode, palette, toggleTheme } = useStitchTheme();
  const insets = useSafeAreaInsets();

  const [hydrating, setHydrating] = useState(true);
  const [currentUser, setCurrentUser] = useState<CommUser | null>(null);
  const [commSettings, setCommSettings] = useState<CommSettingsDTO>(DEFAULT_SETTINGS);

  const [activeRoute, setActiveRoute] = useState<AppRouteKey>("dashboard");
  const [navDirection, setNavDirection] = useState<ScreenTransitionDirection>("fade");
  const [drawerMounted, setDrawerMounted] = useState(false);
  const drawerSlideAnim = useRef(new Animated.Value(-300)).current;
  const drawerFadeAnim = useRef(new Animated.Value(0)).current;
  const tabBounceAnim = useRef(new Animated.Value(1)).current;

  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [activeWorkspaceIdState, setActiveWorkspaceIdState] = useState<string | null>(null);
  const [activeWorkspaceName, setActiveWorkspaceName] = useState("Personal");
  const [activeWorkspaceType, setActiveWorkspaceType] = useState<"personal" | "team">("personal");
  const [workspaceEpoch, setWorkspaceEpoch] = useState(0);

  const [conversations, setConversations] = useState<CommConversationDTO[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);

  const [activeCalls, setActiveCalls] = useState<ActiveCallDTO[]>([]);
  const [incomingCall, setIncomingCall] = useState<ActiveCallDTO | null>(null);
  const [stageCall, setStageCall] = useState<ActiveCallDTO | null>(null);
  const [stageMinimized, setStageMinimized] = useState(false);
  const stageCallRef = useRef<ActiveCallDTO | null>(null);

  useEffect(() => {
    stageCallRef.current = stageCall;
  }, [stageCall]);

  const [activeIncident, setActiveIncident] = useState<AiIncidentCallDTO | null>(null);
  const [soundModalOpen, setSoundModalOpen] = useState(false);
  const [floatingChatEnabled, setFloatingChatEnabled] = useState(true);

  const dismissedCallIdsRef = useRef<Set<string>>(new Set());
  const dismissedIncidentIdsRef = useRef<Set<string>>(new Set());
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

  const openDrawer = useCallback(() => {
    setDrawerMounted(true);
    drawerSlideAnim.setValue(-300);
    drawerFadeAnim.setValue(0);
    Animated.parallel([
      Animated.timing(drawerSlideAnim, {
        toValue: 0,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(drawerFadeAnim, {
        toValue: 1,
        duration: 220,
        useNativeDriver: true,
      }),
    ]).start();
  }, [drawerFadeAnim, drawerSlideAnim]);

  const closeDrawer = useCallback(
    (afterClose?: () => void) => {
      Animated.parallel([
        Animated.timing(drawerSlideAnim, {
          toValue: -300,
          duration: 190,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(drawerFadeAnim, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start(() => {
        setDrawerMounted(false);
        afterClose?.();
      });
    },
    [drawerFadeAnim, drawerSlideAnim]
  );

  const navigateTo = useCallback(
    (nextRoute: AppRouteKey, explicitDirection?: ScreenTransitionDirection) => {
      if (nextRoute === activeRoute && !selectedConversationId) return;
      const curIdx = ROUTE_ORDER.indexOf(activeRoute);
      const nextIdx = ROUTE_ORDER.indexOf(nextRoute);
      const inferred: ScreenTransitionDirection =
        explicitDirection ||
        (nextIdx === curIdx
          ? "fade"
          : nextIdx > curIdx
            ? "right"
            : "left");

      setNavDirection(inferred);
      setSelectedConversationId(null);
      setActiveRoute(nextRoute);

      tabBounceAnim.setValue(0.86);
      Animated.spring(tabBounceAnim, {
        toValue: 1,
        friction: 6,
        tension: 180,
        useNativeDriver: true,
      }).start();
    },
    [activeRoute, selectedConversationId, tabBounceAnim]
  );

  const refreshOsMeta = useCallback(async () => {
    if (!currentUser) return;
    try {
      const [notifs, wsRes] = await Promise.all([
        getNotificationsList().catch(() => []),
        getWorkspaces().catch(() => null),
      ]);
      setUnreadNotifications(notifs.filter((n) => !n.read).length);
      if (wsRes?.workspaces?.length) {
        const wsTyped = wsRes as {
          workspaces: Array<{ _id: string; name: string; type: string }>;
          activeWorkspaceId?: string;
          activeWorkspace?: { _id?: string; name?: string };
        };
        const targetId =
          wsTyped.activeWorkspaceId ||
          wsTyped.activeWorkspace?._id ||
          getActiveWorkspaceId();
        const matched =
          wsTyped.workspaces.find((w) => w._id === targetId) ||
          wsTyped.workspaces.find((w) => w.type === "personal") ||
          wsTyped.workspaces[0];
        if (matched?.name) setActiveWorkspaceName(matched.name);
        if (matched?._id) setActiveWorkspaceIdState(matched._id);
        setActiveWorkspaceType(matched?.type === "team" ? "team" : "personal");
      }
    } catch {
      // Keep UI responsive on transient failures
    }
  }, [currentUser]);

  const syncWorkspace = useCallback(async () => {
    if (!currentUser) return;
    try {
      const [convs, callsRes, incidents] = await Promise.all([
        getConversations(),
        getCalls(),
        getIncidents(),
      ]);
      setConversations(convs);
      const liveCalls = callsRes.activeCalls || [];
      setActiveCalls(liveCalls);

      if (stageCallRef.current) {
        const matchedStage = liveCalls.find(
          (c) => c.callId === stageCallRef.current!.callId
        );
        if (matchedStage) {
          setStageCall(matchedStage);
        } else {
          setStageCall(null);
          setStageMinimized(false);
        }
      }

      const incoming = liveCalls.find(
        (c) =>
          c.status === "ringing" &&
          c.hostId !== currentUser.id &&
          !c.participants.some((p) => p.userId === currentUser.id) &&
          !dismissedCallIdsRef.current.has(c.callId)
      );
      setIncomingCall(incoming || null);

      const nextIncident = incidents.find(
        (inc) => !dismissedIncidentIdsRef.current.has(inc.incidentId)
      );
      if (nextIncident) {
        setActiveIncident((prev) =>
          prev && prev.incidentId === nextIncident.incidentId ? prev : nextIncident
        );
      }
    } catch {
      // Keep UI responsive on transient sync failures
    }
  }, [currentUser]);

  // Initial token hydration (always uses production URL unless non-local env/server is configured)
  useEffect(() => {
    let active = true;
    void hydrateAuthStorage()
      .then(async ({ token }) => {
        if (!active || !token) return;
        const me = await getMe();
        if (!active) return;
        setCurrentUser(me.user);
        if (me.user.commSettings) {
          setCommSettings(me.user.commSettings);
        } else {
          const pref = await getPreferences().catch(() => null);
          if (pref?.commSettings && active) setCommSettings(pref.commSettings);
        }
      })
      .catch(() => {
        // Token expired or server unreachable; show login screen
      })
      .finally(() => {
        if (active) setHydrating(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Load persisted floating chat preference
  useEffect(() => {
    void SecureStore.getItemAsync("manageo_mobile_floating_chat")
      .then((val) => {
        if (val === "false") setFloatingChatEnabled(false);
      })
      .catch(() => {});
  }, []);

  const handleToggleFloatingChat = useCallback((nextVal: boolean) => {
    setFloatingChatEnabled(nextVal);
    void SecureStore.setItemAsync(
      "manageo_mobile_floating_chat",
      nextVal ? "true" : "false"
    ).catch(() => {});
  }, []);

  // Load workspace & notification badges on login
  useEffect(() => {
    if (!currentUser) return;
    void refreshOsMeta();
  }, [currentUser, refreshOsMeta]);

  // AppState-aware smart sync loop
  useEffect(() => {
    if (!currentUser) return;
    let timer: ReturnType<typeof setInterval> | null = null;

    const startPolling = () => {
      if (timer) return;
      void syncWorkspace();
      timer = setInterval(() => {
        void syncWorkspace();
      }, 5000);
    };

    const stopPolling = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    if (appStateRef.current === "active") {
      startPolling();
    }

    const sub = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
      if (nextState === "active") {
        startPolling();
      } else {
        stopPolling();
        void mobileRingtone.stop();
      }
    });

    return () => {
      stopPolling();
      sub.remove();
    };
  }, [currentUser, syncWorkspace]);

  // Play / stop ringtone on incoming call
  useEffect(() => {
    if (incomingCall && !stageCall) {
      void mobileRingtone.startIncomingLoop(commSettings);
    } else {
      void mobileRingtone.stop();
    }
    return () => {
      void mobileRingtone.stop();
    };
  }, [incomingCall, stageCall, commSettings]);

  const handleAuthenticated = (user: CommUser) => {
    setNavDirection("fade");
    setActiveRoute("dashboard");
    setCurrentUser(user);
    if (user.commSettings) setCommSettings(user.commSettings);
  };

  const handleLogout = async () => {
    await mobileRingtone.stop();
    await logout();
    setSoundModalOpen(false);
    setDrawerMounted(false);
    setSelectedConversationId(null);
    setStageCall(null);
    setStageMinimized(false);
    setIncomingCall(null);
    setActiveIncident(null);
    setConversations([]);
    setActiveRoute("dashboard");
    setUnreadNotifications(0);
    setCurrentUser(null);
  };

  const handleAcceptIncomingCall = async (call: ActiveCallDTO) => {
    await mobileRingtone.stop();
    dismissedCallIdsRef.current.add(call.callId);
    setIncomingCall(null);
    try {
      const res = await callAction(call.callId, {
        action: "accept",
        media: { audioEnabled: true, videoEnabled: call.mode === "video" },
      });
      setStageMinimized(false);
      setStageCall(res.call || call);
    } catch {
      setStageMinimized(false);
      setStageCall(call);
    }
  };

  const handleEndMinimizedCall = async () => {
    const active = stageCall;
    if (!active || !currentUser) return;
    setStageCall(null);
    setStageMinimized(false);
    const action = !active.isGroup || active.hostId === currentUser.id ? "end" : "leave";
    void callAction(active.callId, { action }).catch(() => {});
  };

  const handleDeclineIncomingCall = async (call: ActiveCallDTO) => {
    await mobileRingtone.stop();
    dismissedCallIdsRef.current.add(call.callId);
    setIncomingCall(null);
    void callAction(call.callId, { action: "decline" }).catch(() => {});
  };

  const handleNavigateString = useCallback(
    (rawKey: string) => {
      const resolved = normalizeRouteKey(rawKey);
      if (resolved) navigateTo(resolved);
    },
    [navigateTo]
  );

  const unreadMessagesCount = useMemo(
    () => conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0),
    [conversations]
  );

  const selectedConversation =
    conversations.find((c) => c.id === selectedConversationId) || null;

  const bottomTabs: Array<{
    key: AppRouteKey;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    activeIcon: keyof typeof Ionicons.glyphMap;
    badge?: number;
  }> = [
    {
      key: "dashboard",
      label: "Overview",
      icon: "grid-outline",
      activeIcon: "grid",
    },
    {
      key: "tasks",
      label: "Tasks",
      icon: "checkbox-outline",
      activeIcon: "checkbox",
    },
    {
      key: "messages",
      label: "Messages",
      icon: "chatbubbles-outline",
      activeIcon: "chatbubbles",
      badge: unreadMessagesCount,
    },
    {
      key: "ideas",
      label: "Ideas",
      icon: "flash-outline",
      activeIcon: "flash",
    },
    {
      key: "settings",
      label: "Settings",
      icon: "options-outline",
      activeIcon: "options",
    },
  ];

  const renderRouteScreen = () => {
    switch (activeRoute) {
      case "dashboard":
      case "today":
        return (
          <TodayDashboardScreen
            userName={currentUser?.name}
            mode={activeRoute === "dashboard" ? "overview" : "today"}
            palette={palette}
            onNavigateTab={handleNavigateString}
            onOpenModule={handleNavigateString}
          />
        );
      case "tasks":
        return <TasksScreen palette={palette} />;
      case "routines":
        return <RoutinesScreen palette={palette} />;
      case "ideas":
        return <NotesIdeasScreen palette={palette} initialTab="ideas" />;
      case "notes":
        return <NotesIdeasScreen palette={palette} initialTab="notes" />;
      case "messages":
        return (
          <HomeTabsScreen
            currentUser={currentUser!}
            conversations={conversations}
            activeCalls={activeCalls}
            palette={palette}
            onRefreshAll={syncWorkspace}
            onOpenConversation={(conv) => setSelectedConversationId(conv.id)}
            onOpenCallStage={(call) => {
              setStageMinimized(false);
              setStageCall(call);
            }}
            onOpenSoundSettings={() => setSoundModalOpen(true)}
            onConversationsChanged={setConversations}
          />
        );
      case "money":
        return <MoneyScreen />;
      case "documents":
        return <DocumentsScreen palette={palette} />;
      case "vault":
        return <VaultScreen />;
      case "custom_sections":
        return <CustomSectionsScreen palette={palette} />;
      case "trash":
        return <TrashScreen />;
      case "notifications":
        return (
          <NotificationsScreen onUnreadCountChange={setUnreadNotifications} />
        );
      case "workspaces":
        return (
          <WorkspacesScreen
            onWorkspaceSwitched={(ws) => {
              setActiveWorkspaceIdState(ws._id);
              setActiveWorkspaceName(ws.name);
              setActiveWorkspaceType(ws.type === "team" ? "team" : "personal");
              setWorkspaceEpoch((n) => n + 1);
              void syncWorkspace();
              void refreshOsMeta();
            }}
          />
        );
      case "workspace_performance":
      case "workspace_members":
      case "workspace_roles":
      case "workspace_audit":
        return (
          <TeamWorkspaceScreen
            workspaceId={activeWorkspaceIdState}
            workspaceName={activeWorkspaceName}
            initialTab={
              activeRoute === "workspace_members"
                ? "members"
                : activeRoute === "workspace_roles"
                  ? "roles"
                  : activeRoute === "workspace_audit"
                    ? "audit"
                    : "performance"
            }
          />
        );
      case "admin":
        return <AdminPanelScreen />;
      case "ai_assistant":
        return <AiAssistantScreen />;
      case "support":
        return <SupportScreen onOpenModule={handleNavigateString} />;
      case "profile":
      case "settings":
        return (
          <ProfileSettingsScreen
            currentUser={currentUser}
            initialSection={activeRoute === "settings" ? "settings" : "profile"}
            floatingChatEnabled={floatingChatEnabled}
            onToggleFloatingChat={handleToggleFloatingChat}
            onOpenSoundSettings={() => setSoundModalOpen(true)}
            onLogout={() => void handleLogout()}
            onProfileUpdated={(updatedName) => {
              setCurrentUser((prev) =>
                prev ? { ...prev, name: updatedName } : prev
              );
            }}
          />
        );
      default:
        return null;
    }
  };

  return (
    <View style={[styles.flex, { backgroundColor: palette.background }]}>
      <StatusBar style={themeMode === "dark" ? "light" : "dark"} />
      {hydrating ? (
        <View style={[styles.splash, { backgroundColor: palette.background }]}>
          <ManageoLogo variant="auth" />
          <ActivityIndicator
            size="large"
            color={palette.primary}
            style={{ marginTop: 18 }}
          />
        </View>
      ) : !currentUser ? (
        <AnimatedScreenTransition routeKey="auth" direction="fade">
          <LoginScreen
            themeMode={themeMode}
            onToggleTheme={toggleTheme}
            onAuthenticated={handleAuthenticated}
          />
        </AnimatedScreenTransition>
      ) : stageCall && !stageMinimized ? (
        <AnimatedScreenTransition
          routeKey={`call-${stageCall.callId}`}
          direction="up"
        >
          <CallStageScreen
            call={stageCall}
            currentUserId={currentUser.id}
            palette={palette}
            onCallUpdated={(next) => {
              setStageCall(next);
              if (!next) setStageMinimized(false);
            }}
            onMinimize={() => setStageMinimized(true)}
            onCloseStage={() => {
              setStageCall(null);
              setStageMinimized(false);
            }}
          />
        </AnimatedScreenTransition>
      ) : selectedConversation ? (
        <AnimatedScreenTransition
          routeKey={`chat-${selectedConversation.id}`}
          direction="right"
        >
          <ChatThreadScreen
            conversation={selectedConversation}
            currentUser={currentUser}
            palette={palette}
            onBack={() => {
              setSelectedConversationId(null);
              void syncWorkspace();
            }}
            onConversationUpdated={(updated) => {
              setConversations((prev) =>
                prev.map((c) => (c.id === updated.id ? updated : c))
              );
            }}
            onConversationRemoved={(removedId) => {
              setConversations((prev) => prev.filter((c) => c.id !== removedId));
              setSelectedConversationId(null);
            }}
            onOpenCallStage={(call) => {
              setStageMinimized(false);
              setStageCall(call);
            }}
          />
        </AnimatedScreenTransition>
      ) : (
        <View style={styles.flex}>
          {/* Unified PWA Sticky Mobile Header */}
          <View
            style={[
              styles.pwaHeader,
              {
                paddingTop: insets.top,
                height: 56 + insets.top,
                backgroundColor: palette.surfaceContainerLow,
                borderBottomColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={styles.pwaHeaderLeft}>
              <Pressable
                onPress={() => navigateTo("dashboard", "fade")}
                accessibilityLabel="Go to Dashboard Overview"
              >
                <ManageoLogo variant="header" />
              </Pressable>
              <Pressable
                onPress={() => navigateTo("workspaces", "right")}
                accessibilityLabel="Switch workspace"
                style={[
                  styles.wsHeaderPill,
                  {
                    backgroundColor: palette.surfaceContainerHigh,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Ionicons name="briefcase-outline" size={11} color={palette.primary} />
                <Text
                  style={[styles.wsHeaderPillText, { color: palette.onSurfaceVariant }]}
                  numberOfLines={1}
                >
                  {activeWorkspaceName}
                </Text>
              </Pressable>
            </View>

            <View style={styles.moreHeaderActions}>
              <Pressable
                onPress={toggleTheme}
                accessibilityLabel="Toggle theme"
                style={[
                  styles.headerIconBtn,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Ionicons
                  name={themeMode === "dark" ? "sunny-outline" : "moon-outline"}
                  size={18}
                  color={palette.primary}
                />
              </Pressable>

              <Pressable
                onPress={() => navigateTo("notifications", "right")}
                accessibilityLabel="Open Notifications"
                style={[
                  styles.headerIconBtn,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Ionicons name="notifications-outline" size={18} color={palette.onSurface} />
                {unreadNotifications > 0 && (
                  <View style={[styles.badgeDot, { backgroundColor: palette.error }]}>
                    <Text style={[styles.badgeDotText, { color: palette.onError }]}>
                      {unreadNotifications > 9 ? "9+" : unreadNotifications}
                    </Text>
                  </View>
                )}
              </Pressable>

              <Pressable
                onPress={openDrawer}
                accessibilityLabel="Open Navigation Drawer"
                style={[
                  styles.headerIconBtn,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Ionicons name="menu-outline" size={20} color={palette.onSurface} />
              </Pressable>
            </View>
          </View>

          {/* Animated Route Viewport */}
          <View style={styles.flex} key={`ws-${workspaceEpoch}`}>
            <AnimatedScreenTransition
              routeKey={`${activeRoute}-${workspaceEpoch}`}
              direction={navDirection}
            >
              {renderRouteScreen()}
            </AnimatedScreenTransition>

            {/* Floating Chat + Manageo AI Dock (100% flush alignment) */}
            {activeRoute !== "messages" && activeRoute !== "ai_assistant" && (
              <View style={styles.floatingDock}>
                {floatingChatEnabled && (
                  <Pressable
                    onPress={() => navigateTo("messages", "up")}
                    accessibilityLabel="Open Quick Messages"
                    style={[
                      styles.floatingChatPill,
                      {
                        backgroundColor: palette.surfaceContainerHigh,
                        borderColor: palette.outlineVariant,
                      },
                    ]}
                  >
                    <Ionicons
                      name="chatbubble-outline"
                      size={16}
                      color={palette.primary}
                    />
                    <Text style={[styles.aiFabText, { color: palette.onSurface }]}>
                      Chat
                    </Text>
                    {unreadMessagesCount > 0 && (
                      <View
                        style={[
                          styles.floatingChatBadge,
                          { backgroundColor: palette.primary },
                        ]}
                      >
                        <Text
                          style={[
                            styles.floatingChatBadgeText,
                            { color: palette.onPrimary },
                          ]}
                        >
                          {unreadMessagesCount > 99 ? "99+" : unreadMessagesCount}
                        </Text>
                      </View>
                    )}
                  </Pressable>
                )}

                <Pressable
                  onPress={() => navigateTo("ai_assistant", "up")}
                  accessibilityLabel="Open Manageo AI Assistant"
                  style={[
                    styles.aiFab,
                    {
                      backgroundColor: palette.primary,
                      shadowColor: palette.primary,
                    },
                  ]}
                >
                  <Ionicons
                    name="hardware-chip-outline"
                    size={16}
                    color={palette.onPrimary}
                  />
                  <Text style={[styles.aiFabText, { color: palette.onPrimary }]}>
                    AI
                  </Text>
                </Pressable>
              </View>
            )}
          </View>

          {/* Unified PWA 5-Tab Bottom Navigation Bar */}
          <View
            style={[
              styles.bottomNav,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderTopColor: palette.outlineVariant,
                paddingBottom: Math.max(insets.bottom, 8),
              },
            ]}
          >
            {bottomTabs.map((t) => {
              const active =
                activeRoute === t.key ||
                (t.key === "dashboard" && activeRoute === "today") ||
                (t.key === "ideas" && activeRoute === "notes") ||
                (t.key === "settings" && activeRoute === "profile");
              return (
                <Pressable
                  key={t.key}
                  onPress={() => navigateTo(t.key)}
                  style={styles.navItem}
                  accessibilityLabel={t.label}
                >
                  <Animated.View
                    style={[
                      styles.navIconWrap,
                      active
                        ? { transform: [{ scale: tabBounceAnim }] }
                        : undefined,
                    ]}
                  >
                    <Ionicons
                      name={active ? t.activeIcon : t.icon}
                      size={21}
                      color={active ? palette.primary : palette.onSurfaceVariant}
                    />
                    {Boolean(t.badge && t.badge > 0) && (
                      <View style={[styles.navBadge, { backgroundColor: palette.error }]}>
                        <Text style={[styles.navBadgeText, { color: palette.onError }]}>
                          {t.badge! > 99 ? "99+" : t.badge}
                        </Text>
                      </View>
                    )}
                  </Animated.View>
                  <Text
                    style={[
                      styles.navLabel,
                      { color: active ? palette.primary : palette.onSurfaceVariant },
                    ]}
                  >
                    {t.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}

      {currentUser && stageCall && stageMinimized && (
        <FloatingCallHead
          call={stageCall}
          currentUserId={currentUser.id}
          palette={palette}
          onExpand={() => setStageMinimized(false)}
          onEndCall={() => void handleEndMinimizedCall()}
        />
      )}

      <IncomingCallModal
        call={!stageCall ? incomingCall : null}
        palette={palette}
        onAccept={(call) => void handleAcceptIncomingCall(call)}
        onDecline={(call) => void handleDeclineIncomingCall(call)}
      />

      <IncidentAlertModal
        incident={activeIncident}
        palette={palette}
        onDismiss={() => {
          if (activeIncident) {
            dismissedIncidentIdsRef.current.add(activeIncident.incidentId);
          }
          setActiveIncident(null);
        }}
        onResolved={(incidentId) => {
          dismissedIncidentIdsRef.current.add(incidentId);
          setActiveIncident(null);
        }}
      />

      {/* Animated PWA Slide-In Navigation Drawer */}
      {currentUser && drawerMounted && (
        <Modal
          visible={drawerMounted}
          transparent
          animationType="none"
          onRequestClose={() => closeDrawer()}
        >
          <View style={styles.drawerBackdrop}>
            <Animated.View
              style={[
                styles.drawerScrimOverlay,
                { opacity: drawerFadeAnim },
              ]}
            >
              <Pressable
                style={styles.flex}
                onPress={() => closeDrawer()}
                accessibilityLabel="Close menu backdrop"
              />
            </Animated.View>

            <Animated.View
              style={[
                styles.drawerPanel,
                {
                  backgroundColor: palette.surfaceContainerLow,
                  borderRightColor: palette.outlineVariant,
                  paddingTop: Math.max(insets.top, 14),
                  paddingBottom: Math.max(insets.bottom, 14),
                  transform: [{ translateX: drawerSlideAnim }],
                },
              ]}
            >
              <View style={[styles.drawerTop, { borderBottomColor: palette.outlineVariant }]}>
                <ManageoLogo variant="header" />
                <Pressable
                  onPress={() => closeDrawer()}
                  accessibilityLabel="Close menu"
                  style={[
                    styles.headerIconBtn,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons name="close" size={18} color={palette.onSurface} />
                </Pressable>
              </View>

              <Pressable
                onPress={() =>
                  closeDrawer(() => navigateTo("workspaces", "right"))
                }
                style={[
                  styles.drawerUserCard,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <View style={styles.drawerUserMeta}>
                  <Text style={[styles.drawerUserName, { color: palette.onSurface }]} numberOfLines={1}>
                    {currentUser.name}
                  </Text>
                  <Text style={[styles.drawerWsText, { color: palette.primary }]} numberOfLines={1}>
                    Workspace: {activeWorkspaceName}
                  </Text>
                </View>
                <Ionicons name="swap-horizontal-outline" size={16} color={palette.onSurfaceVariant} />
              </Pressable>

              <ScrollView contentContainerStyle={styles.drawerScroll}>
                {PWA_DRAWER_GROUPS.map((group) => (
                  <React.Fragment key={group.title}>
                    <View style={styles.drawerGroup}>
                      <Text style={[styles.drawerGroupLabel, { color: palette.onSurfaceVariant }]}>
                        {group.title.toUpperCase()}
                      </Text>
                      {group.items.map((item) => {
                        const active = activeRoute === item.key;
                        const badgeCount =
                          item.badgeKey === "messages"
                            ? unreadMessagesCount
                            : item.badgeKey === "notifications"
                              ? unreadNotifications
                              : 0;
                        return (
                          <Pressable
                            key={item.key}
                            onPress={() =>
                              closeDrawer(() => navigateTo(item.key, "right"))
                            }
                            style={[
                              styles.drawerItem,
                              {
                                backgroundColor: active
                                  ? palette.primaryContainer
                                  : "transparent",
                              },
                            ]}
                          >
                            <Ionicons
                              name={item.icon}
                              size={18}
                              color={active ? palette.primary : palette.onSurfaceVariant}
                            />
                            <Text
                              style={[
                                styles.drawerItemText,
                                {
                                  color: active
                                    ? palette.onPrimaryContainer
                                    : palette.onSurface,
                                },
                              ]}
                              numberOfLines={1}
                            >
                              {item.label}
                            </Text>
                            {badgeCount > 0 && (
                              <View style={[styles.gridBadge, { backgroundColor: palette.error }]}>
                                <Text style={[styles.gridBadgeText, { color: palette.onError }]}>
                                  {badgeCount > 99 ? "99+" : badgeCount}
                                </Text>
                              </View>
                            )}
                          </Pressable>
                        );
                      })}
                    </View>

                    {group.title === "System" && activeWorkspaceType === "team" && (
                      <View style={styles.drawerGroup}>
                        <View style={styles.teamGroupRow}>
                          <Text style={[styles.drawerGroupLabel, { color: palette.primary }]}>
                            {activeWorkspaceName.toUpperCase()}
                          </Text>
                          <View style={[styles.teamTagBadge, { backgroundColor: palette.primaryContainer }]}>
                            <Text style={[styles.teamTagText, { color: palette.primary }]}>TEAM</Text>
                          </View>
                        </View>
                        {(
                          [
                            { key: "workspace_performance", label: "Team Performance", icon: "bar-chart-outline" },
                            { key: "workspace_members", label: "Team Members", icon: "people-outline" },
                            { key: "workspace_roles", label: "Custom Roles", icon: "shield-checkmark-outline" },
                            { key: "workspace_audit", label: "Audit Log", icon: "time-outline" },
                          ] as const
                        ).map((tw) => {
                          const active = activeRoute === tw.key;
                          return (
                            <Pressable
                              key={tw.key}
                              onPress={() => closeDrawer(() => navigateTo(tw.key, "right"))}
                              style={[
                                styles.drawerItem,
                                {
                                  backgroundColor: active
                                    ? palette.primaryContainer
                                    : "transparent",
                                },
                              ]}
                            >
                              <Ionicons
                                name={tw.icon}
                                size={18}
                                color={active ? palette.primary : palette.onSurfaceVariant}
                              />
                              <Text
                                style={[
                                  styles.drawerItemText,
                                  {
                                    color: active
                                      ? palette.onPrimaryContainer
                                      : palette.onSurface,
                                  },
                                ]}
                              >
                                {tw.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                  </React.Fragment>
                ))}
              </ScrollView>

              <View style={[styles.drawerFooter, { borderTopColor: palette.outlineVariant }]}>
                <Pressable
                  onPress={toggleTheme}
                  style={styles.drawerItem}
                >
                  <Ionicons
                    name={themeMode === "dark" ? "sunny-outline" : "moon-outline"}
                    size={18}
                    color={palette.primary}
                  />
                  <Text style={[styles.drawerItemText, { color: palette.onSurface }]}>
                    {themeMode === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() =>
                    closeDrawer(() => navigateTo("ai_assistant", "right"))
                  }
                  style={[
                    styles.drawerItem,
                    {
                      backgroundColor:
                        activeRoute === "ai_assistant"
                          ? palette.primaryContainer
                          : "transparent",
                    },
                  ]}
                >
                  <Ionicons name="hardware-chip-outline" size={18} color={palette.primary} />
                  <Text style={[styles.drawerItemText, { color: palette.onSurface }]}>
                    Manageo AI Assistant
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() =>
                    closeDrawer(() => navigateTo("profile", "right"))
                  }
                  style={[
                    styles.drawerItem,
                    {
                      backgroundColor:
                        activeRoute === "profile"
                          ? palette.primaryContainer
                          : "transparent",
                    },
                  ]}
                >
                  <Ionicons name="person-outline" size={18} color={palette.onSurfaceVariant} />
                  <Text style={[styles.drawerItemText, { color: palette.onSurface }]}>
                    Profile
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() =>
                    closeDrawer(() => navigateTo("support", "right"))
                  }
                  style={[
                    styles.drawerItem,
                    {
                      backgroundColor:
                        activeRoute === "support"
                          ? palette.primaryContainer
                          : "transparent",
                    },
                  ]}
                >
                  <Ionicons name="help-buoy-outline" size={18} color={palette.onSurfaceVariant} />
                  <Text style={[styles.drawerItemText, { color: palette.onSurface }]}>
                    Support Desk
                  </Text>
                </Pressable>

                {currentUser.isPlatformAdmin && (
                  <Pressable
                    onPress={() =>
                      closeDrawer(() => navigateTo("admin", "right"))
                    }
                    style={[
                      styles.drawerItem,
                      {
                        backgroundColor:
                          activeRoute === "admin"
                            ? palette.primaryContainer
                            : palette.secondaryContainer,
                      },
                    ]}
                  >
                    <Ionicons name="shield-outline" size={18} color={palette.warning} />
                    <Text style={[styles.drawerItemText, { color: palette.onSurface }]}>
                      Admin Panel
                    </Text>
                    <View style={[styles.teamTagBadge, { backgroundColor: palette.warning }]}>
                      <Text style={[styles.teamTagText, { color: "#000000" }]}>ADMIN</Text>
                    </View>
                  </Pressable>
                )}

                <Pressable
                  onPress={() => {
                    closeDrawer(() => void handleLogout());
                  }}
                  style={[styles.drawerLogoutBtn, { backgroundColor: palette.errorContainer }]}
                >
                  <Ionicons name="log-out-outline" size={17} color={palette.error} />
                  <Text style={[styles.drawerLogoutText, { color: palette.error }]}>
                    Logout
                  </Text>
                </Pressable>
              </View>
            </Animated.View>
          </View>
        </Modal>
      )}

      {currentUser && (
        <SoundSettingsModal
          visible={soundModalOpen}
          settings={commSettings}
          themeMode={themeMode}
          palette={palette}
          onToggleTheme={toggleTheme}
          onClose={() => setSoundModalOpen(false)}
          onSettingsUpdated={(next) => setCommSettings(next)}
          onLogout={() => void handleLogout()}
        />
      )}
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StitchThemeProvider>
        <AppShell />
      </StitchThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  splash: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  pwaHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    gap: 10,
  },
  pwaHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  wsHeaderPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    maxWidth: 112,
  },
  wsHeaderPillText: {
    fontSize: 10,
    fontWeight: "700",
  },
  moreHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headerIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  badgeDot: {
    position: "absolute",
    top: -4,
    right: -4,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 3,
  },
  badgeDotText: {
    fontSize: 9,
    fontWeight: "800",
  },
  floatingDock: {
    position: "absolute",
    right: 14,
    bottom: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  floatingChatPill: {
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    elevation: 4,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
  },
  floatingChatBadge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  floatingChatBadgeText: {
    fontSize: 10,
    fontWeight: "800",
  },
  aiFab: {
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 999,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    elevation: 5,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
  },
  aiFabText: {
    fontSize: 12,
    fontWeight: "800",
  },
  drawerBackdrop: {
    flex: 1,
    position: "relative",
  },
  drawerScrimOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.52)",
  },
  drawerPanel: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    width: 288,
    maxWidth: "82%",
    borderRightWidth: 1,
  },
  drawerTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  drawerUserCard: {
    margin: 12,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  drawerUserMeta: { flex: 1, gap: 2 },
  drawerUserName: { fontSize: 14, fontWeight: "700" },
  drawerWsText: { fontSize: 11, fontWeight: "700" },
  drawerScroll: {
    paddingHorizontal: 12,
    paddingBottom: 16,
    gap: 6,
  },
  drawerGroup: {
    gap: 2,
    marginBottom: 6,
  },
  teamGroupRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingRight: 8,
  },
  teamTagBadge: {
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  teamTagText: {
    fontSize: 9,
    fontWeight: "800",
  },
  drawerGroupLabel: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.7,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  drawerItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  drawerItemText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
  },
  drawerFooter: {
    paddingHorizontal: 12,
    paddingTop: 8,
    borderTopWidth: 1,
    gap: 2,
  },
  drawerLogoutBtn: {
    marginTop: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 12,
    paddingVertical: 11,
  },
  drawerLogoutText: {
    fontSize: 13,
    fontWeight: "700",
  },
  gridBadge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  gridBadgeText: {
    fontSize: 11,
    fontWeight: "800",
  },
  bottomNav: {
    flexDirection: "row",
    borderTopWidth: 1,
    paddingTop: 8,
    paddingHorizontal: 4,
  },
  navItem: {
    flex: 1,
    alignItems: "center",
    gap: 3,
  },
  navIconWrap: {
    position: "relative",
  },
  navBadge: {
    position: "absolute",
    top: -4,
    right: -10,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 3,
  },
  navBadgeText: {
    fontSize: 9,
    fontWeight: "800",
  },
  navLabel: {
    fontSize: 11,
    fontWeight: "700",
  },
});
