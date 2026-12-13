import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  type AppStateStatus,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { Ionicons } from "@expo/vector-icons";
import {
  callAction,
  getActiveWorkspaceId,
  getBaseUrl,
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
import { FloatingCallHead } from "./src/components/FloatingCallHead";
import { ManageoLogo } from "./src/components/ManageoLogo";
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
import { OfflineChatScreen } from "./src/screens/OfflineChatScreen";
import { ProfileSettingsScreen } from "./src/screens/ProfileSettingsScreen";
import { RoutinesScreen } from "./src/screens/RoutinesScreen";
import { SoundSettingsModal } from "./src/screens/SoundSettingsModal";
import { SupportScreen } from "./src/screens/SupportScreen";
import { TasksScreen } from "./src/screens/TasksScreen";
import { TodayDashboardScreen } from "./src/screens/TodayDashboardScreen";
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

type PrimaryTabKey = "today" | "tasks" | "money" | "messages" | "more";
type ModuleKey =
  | "notes"
  | "routines"
  | "documents"
  | "custom_sections"
  | "vault"
  | "notifications"
  | "workspaces"
  | "support"
  | "profile"
  | "offline_chat";

interface MoreModuleItem {
  key: ModuleKey;
  title: string;
  subtitle: string;
  icon: keyof typeof Ionicons.glyphMap;
}

const MORE_MODULES: MoreModuleItem[] = [
  {
    key: "notes",
    title: "Notes & Ideas",
    subtitle: "Groups, pinned notes & ideas",
    icon: "document-text-outline",
  },
  {
    key: "routines",
    title: "Routines",
    subtitle: "Daily habits & streaks",
    icon: "repeat-outline",
  },
  {
    key: "documents",
    title: "Documents",
    subtitle: "Cloud files & uploads",
    icon: "folder-open-outline",
  },
  {
    key: "custom_sections",
    title: "Custom Sections",
    subtitle: "Databases, views & records",
    icon: "grid-outline",
  },
  {
    key: "vault",
    title: "Vault",
    subtitle: "Encrypted secrets & keys",
    icon: "shield-checkmark-outline",
  },
  {
    key: "notifications",
    title: "Notifications",
    subtitle: "Inbox & unread alerts",
    icon: "notifications-outline",
  },
  {
    key: "workspaces",
    title: "Workspaces",
    subtitle: "Personal & team switching",
    icon: "briefcase-outline",
  },
  {
    key: "support",
    title: "Instant Support",
    subtitle: "Support agent & tickets",
    icon: "help-buoy-outline",
  },
  {
    key: "profile",
    title: "Profile & Settings",
    subtitle: "Theme, language & plan",
    icon: "person-circle-outline",
  },
  {
    key: "offline_chat",
    title: "Offline Encrypted Chat",
    subtitle: "Zero-internet isolated E2EE chat",
    icon: "shield-checkmark-outline",
  },
];

const MODULE_TITLES: Record<ModuleKey, string> = {
  notes: "Notes & Ideas",
  routines: "Routines",
  documents: "Documents",
  custom_sections: "Custom Sections",
  vault: "Vault",
  notifications: "Notifications",
  workspaces: "Workspaces",
  support: "Instant Support",
  profile: "Profile & Settings",
  offline_chat: "Offline Encrypted Chat",
};

function normalizeModuleKey(rawKey: string): ModuleKey | null {
  const k = rawKey.trim().toLowerCase();
  if (k === "notes" || k === "ideas" || k === "notes_ideas") return "notes";
  if (k === "routines") return "routines";
  if (k === "documents" || k === "docs") return "documents";
  if (k === "custom-sections" || k === "custom_sections" || k === "systems") {
    return "custom_sections";
  }
  if (k === "vault") return "vault";
  if (k === "notifications") return "notifications";
  if (k === "workspaces") return "workspaces";
  if (k === "support") return "support";
  if (k === "profile" || k === "settings") return "profile";
  return null;
}

function AppShell() {
  const { mode: themeMode, palette, toggleTheme } = useStitchTheme();
  const insets = useSafeAreaInsets();

  const [hydrating, setHydrating] = useState(true);
  const [initialServerUrl, setInitialServerUrl] = useState(getBaseUrl());
  const [currentUser, setCurrentUser] = useState<CommUser | null>(null);
  const [commSettings, setCommSettings] = useState<CommSettingsDTO>(DEFAULT_SETTINGS);

  const [activeTab, setActiveTab] = useState<PrimaryTabKey>("today");
  const [activeModule, setActiveModule] = useState<ModuleKey | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [activeWorkspaceName, setActiveWorkspaceName] = useState("Personal");
  const [workspaceEpoch, setWorkspaceEpoch] = useState(0);

  const [conversations, setConversations] = useState<CommConversationDTO[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [standaloneOfflineOpen, setStandaloneOfflineOpen] = useState(false);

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

  const dismissedCallIdsRef = useRef<Set<string>>(new Set());
  const dismissedIncidentIdsRef = useRef<Set<string>>(new Set());
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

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
        const matchedStage = liveCalls.find((c) => c.callId === stageCallRef.current!.callId);
        if (matchedStage) {
          setStageCall(matchedStage);
        } else {
          setStageCall(null);
          setStageMinimized(false);
        }
      }

      // Check for ringing incoming calls we haven't joined or dismissed
      const ringing = liveCalls.find(
        (c) =>
          c.status === "ringing" &&
          c.hostId !== currentUser.id &&
          !c.participants.some((p) => p.userId === currentUser.id) &&
          !dismissedCallIdsRef.current.has(c.callId)
      );
      setIncomingCall(ringing || null);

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

  // Initial token hydration
  useEffect(() => {
    let active = true;
    void hydrateAuthStorage()
      .then(async ({ token, baseUrl }) => {
        if (!active) return;
        setInitialServerUrl(baseUrl);
        if (!token) return;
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

  // Load workspace & notification badges on login
  useEffect(() => {
    if (!currentUser) return;
    void refreshOsMeta();
  }, [currentUser, refreshOsMeta]);

  // AppState-aware smart sync loop (pauses when backgrounded to save battery)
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
    setActiveTab("today");
    setActiveModule(null);
    setCurrentUser(user);
    if (user.commSettings) setCommSettings(user.commSettings);
  };

  const handleLogout = async () => {
    await mobileRingtone.stop();
    await logout();
    setSoundModalOpen(false);
    setSelectedConversationId(null);
    setStageCall(null);
    setStageMinimized(false);
    setIncomingCall(null);
    setActiveIncident(null);
    setConversations([]);
    setActiveModule(null);
    setActiveTab("today");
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

  const handleNavigateTab = useCallback((rawTab: string) => {
    const t = rawTab.trim().toLowerCase();
    setActiveModule(null);
    if (t === "today") setActiveTab("today");
    else if (t === "tasks") setActiveTab("tasks");
    else if (t === "money" || t === "finance") setActiveTab("money");
    else if (t === "messages" || t === "chat") setActiveTab("messages");
    else if (t === "more") setActiveTab("more");
    else {
      const mod = normalizeModuleKey(t);
      if (mod) {
        setActiveTab("more");
        setActiveModule(mod);
      }
    }
  }, []);

  const handleOpenModule = useCallback((rawKey: string) => {
    const lower = rawKey.trim().toLowerCase();
    if (lower === "tasks") {
      setActiveModule(null);
      setActiveTab("tasks");
      return;
    }
    if (lower === "finance" || lower === "money") {
      setActiveModule(null);
      setActiveTab("money");
      return;
    }
    if (lower === "messages") {
      setActiveModule(null);
      setActiveTab("messages");
      return;
    }
    const mod = normalizeModuleKey(lower);
    if (mod) {
      setActiveTab("more");
      setActiveModule(mod);
    }
  }, []);

  const unreadMessagesCount = useMemo(
    () => conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0),
    [conversations]
  );

  const selectedConversation =
    conversations.find((c) => c.id === selectedConversationId) || null;

  const renderMoreModuleScreen = (mod: ModuleKey) => {
    if (mod === "notes") {
      return <NotesIdeasScreen onBack={() => setActiveModule(null)} />;
    }
    if (mod === "routines") {
      return <RoutinesScreen onBack={() => setActiveModule(null)} />;
    }
    if (mod === "documents") {
      return <DocumentsScreen onBack={() => setActiveModule(null)} />;
    }
    if (mod === "custom_sections") {
      return <CustomSectionsScreen onBack={() => setActiveModule(null)} />;
    }
    if (mod === "vault") {
      return <VaultScreen onBack={() => setActiveModule(null)} />;
    }
    if (mod === "offline_chat") {
      return <OfflineChatScreen onBack={() => setActiveModule(null)} />;
    }

    return (
      <SafeAreaView
        style={[styles.flex, { backgroundColor: palette.background }]}
        edges={["top", "bottom"]}
      >
        <View
          style={[
            styles.moduleHeader,
            {
              backgroundColor: palette.surfaceContainerLow,
              borderBottomColor: palette.outlineVariant,
            },
          ]}
        >
          <Pressable
            onPress={() => setActiveModule(null)}
            accessibilityLabel="Back to More"
            style={[
              styles.backBtn,
              {
                backgroundColor: palette.surfaceContainer,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <Ionicons name="arrow-back" size={20} color={palette.onSurface} />
          </Pressable>
          <Text style={[styles.moduleHeaderTitle, { color: palette.onSurface }]}>
            {MODULE_TITLES[mod]}
          </Text>
          <View style={styles.backBtnPlaceholder} />
        </View>

        {mod === "notifications" && (
          <NotificationsScreen onUnreadCountChange={setUnreadNotifications} />
        )}
        {mod === "workspaces" && (
          <WorkspacesScreen
            onWorkspaceSwitched={(ws) => {
              setActiveWorkspaceName(ws.name);
              setWorkspaceEpoch((n) => n + 1);
              void syncWorkspace();
              void refreshOsMeta();
            }}
          />
        )}
        {mod === "support" && <SupportScreen onOpenModule={handleOpenModule} />}
        {mod === "profile" && (
          <ProfileSettingsScreen
            currentUser={currentUser}
            onLogout={() => void handleLogout()}
            onProfileUpdated={(updatedName) => {
              setCurrentUser((prev) => (prev ? { ...prev, name: updatedName } : prev));
            }}
          />
        )}
      </SafeAreaView>
    );
  };

  const renderMoreLauncher = () => (
    <SafeAreaView
      style={[styles.flex, { backgroundColor: palette.background }]}
      edges={[]}
    >
      <ScrollView contentContainerStyle={styles.moreScroll}>
        <View style={styles.moreIntroRow}>
          <Text style={[styles.moreTitle, { color: palette.onSurface }]}>Modules</Text>
          <Pressable
            onPress={() => setActiveModule("workspaces")}
            style={[
              styles.wsBadge,
              {
                backgroundColor: palette.primaryContainer,
                borderColor: palette.primary,
              },
            ]}
          >
            <Ionicons name="briefcase-outline" size={12} color={palette.primary} />
            <Text
              style={[styles.wsBadgeText, { color: palette.onPrimaryContainer }]}
              numberOfLines={1}
            >
              {activeWorkspaceName}
            </Text>
          </Pressable>
        </View>
        <View style={styles.grid}>
          {MORE_MODULES.map((item) => {
            const showNotifBadge = item.key === "notifications" && unreadNotifications > 0;
            return (
              <Pressable
                key={item.key}
                onPress={() => setActiveModule(item.key)}
                style={[
                  styles.gridCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <View style={styles.gridCardTop}>
                  <View
                    style={[
                      styles.gridIconBox,
                      { backgroundColor: palette.primaryContainer },
                    ]}
                  >
                    <Ionicons name={item.icon} size={22} color={palette.primary} />
                  </View>
                  {showNotifBadge && (
                    <View style={[styles.gridBadge, { backgroundColor: palette.error }]}>
                      <Text style={[styles.gridBadgeText, { color: palette.onError }]}>
                        {unreadNotifications}
                      </Text>
                    </View>
                  )}
                </View>
                <Text style={[styles.gridTitle, { color: palette.onSurface }]}>
                  {item.title}
                </Text>
                <Text style={[styles.gridSub, { color: palette.onSurfaceVariant }]} numberOfLines={2}>
                  {item.key === "workspaces" ? `Active: ${activeWorkspaceName}` : item.subtitle}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </SafeAreaView>
  );

  const primaryTabs: Array<{
    key: PrimaryTabKey;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    activeIcon: keyof typeof Ionicons.glyphMap;
    badge?: number;
  }> = [
    {
      key: "today",
      label: "Today",
      icon: "today-outline",
      activeIcon: "today",
    },
    {
      key: "tasks",
      label: "Tasks",
      icon: "checkbox-outline",
      activeIcon: "checkbox",
    },
    {
      key: "money",
      label: "Money",
      icon: "wallet-outline",
      activeIcon: "wallet",
    },
    {
      key: "messages",
      label: "Messages",
      icon: "chatbubbles-outline",
      activeIcon: "chatbubbles",
      badge: unreadMessagesCount,
    },
    {
      key: "more",
      label: "More",
      icon: "apps-outline",
      activeIcon: "apps",
      badge: unreadNotifications,
    },
  ];

  return (
    <View style={[styles.flex, { backgroundColor: palette.background }]}>
      <StatusBar style={themeMode === "dark" ? "light" : "dark"} />
      {hydrating ? (
        <View style={[styles.splash, { backgroundColor: palette.background }]}>
          <ActivityIndicator size="large" color={palette.primary} />
        </View>
      ) : standaloneOfflineOpen ? (
        <OfflineChatScreen onBack={() => setStandaloneOfflineOpen(false)} />
      ) : !currentUser ? (
        <LoginScreen
          initialServerUrl={initialServerUrl}
          themeMode={themeMode}
          onToggleTheme={toggleTheme}
          onAuthenticated={handleAuthenticated}
          onOpenOfflineChat={() => setStandaloneOfflineOpen(true)}
        />
      ) : stageCall && !stageMinimized ? (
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
      ) : selectedConversation ? (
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
      ) : activeModule !== null ? (
        renderMoreModuleScreen(activeModule)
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
              <ManageoLogo variant="header" />
              <Pressable
                onPress={() => setActiveModule("workspaces")}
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
                onPress={() => setActiveModule("notifications")}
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
                onPress={() => setDrawerOpen(true)}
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

          <View style={styles.flex} key={`ws-${workspaceEpoch}`}>
            {activeTab === "today" ? (
              <TodayDashboardScreen
                userName={currentUser.name}
                palette={palette}
                onNavigateTab={handleNavigateTab}
                onOpenModule={handleOpenModule}
              />
            ) : activeTab === "tasks" ? (
              <TasksScreen palette={palette} />
            ) : activeTab === "money" ? (
              <MoneyScreen />
            ) : activeTab === "messages" ? (
              <HomeTabsScreen
                currentUser={currentUser}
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
                onOpenOfflineChat={() => setActiveModule("offline_chat")}
              />
            ) : (
              renderMoreLauncher()
            )}
          </View>

          {/* Unified 5-Tab Manageo OS Bottom Navigation */}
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
            {primaryTabs.map((t) => {
              const active = activeTab === t.key;
              return (
                <Pressable
                  key={t.key}
                  onPress={() => {
                    setActiveModule(null);
                    setActiveTab(t.key);
                  }}
                  style={styles.navItem}
                  accessibilityLabel={t.label}
                >
                  <View style={styles.navIconWrap}>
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
                  </View>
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

      {currentUser && (
        <Modal
          visible={drawerOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setDrawerOpen(false)}
        >
          <View style={styles.drawerBackdrop}>
            <View
              style={[
                styles.drawerPanel,
                {
                  backgroundColor: palette.surfaceContainerLow,
                  borderRightColor: palette.outlineVariant,
                  paddingTop: Math.max(insets.top, 14),
                  paddingBottom: Math.max(insets.bottom, 14),
                },
              ]}
            >
              <View style={[styles.drawerTop, { borderBottomColor: palette.outlineVariant }]}>
                <ManageoLogo variant="header" />
                <Pressable
                  onPress={() => setDrawerOpen(false)}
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
                onPress={() => {
                  setDrawerOpen(false);
                  setActiveModule("workspaces");
                }}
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
                <Text style={[styles.drawerGroupLabel, { color: palette.onSurfaceVariant }]}>
                  WORKSPACE
                </Text>
                {primaryTabs
                  .filter((t) => t.key !== "more")
                  .map((t) => {
                    const active = activeTab === t.key && activeModule === null;
                    return (
                      <Pressable
                        key={t.key}
                        onPress={() => {
                          setDrawerOpen(false);
                          setActiveModule(null);
                          setActiveTab(t.key);
                        }}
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
                          name={active ? t.activeIcon : t.icon}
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
                          {t.label}
                        </Text>
                        {Boolean(t.badge && t.badge > 0) && (
                          <View style={[styles.gridBadge, { backgroundColor: palette.error }]}>
                            <Text style={[styles.gridBadgeText, { color: palette.onError }]}>
                              {t.badge! > 99 ? "99+" : t.badge}
                            </Text>
                          </View>
                        )}
                      </Pressable>
                    );
                  })}

                <Text
                  style={[
                    styles.drawerGroupLabel,
                    { color: palette.onSurfaceVariant, marginTop: 12 },
                  ]}
                >
                  MODULES
                </Text>
                {MORE_MODULES.map((m) => (
                  <Pressable
                    key={m.key}
                    onPress={() => {
                      setDrawerOpen(false);
                      setActiveTab("more");
                      setActiveModule(m.key);
                    }}
                    style={[
                      styles.drawerItem,
                      {
                        backgroundColor:
                          activeModule === m.key ? palette.primaryContainer : "transparent",
                      },
                    ]}
                  >
                    <Ionicons
                      name={m.icon}
                      size={18}
                      color={
                        activeModule === m.key ? palette.primary : palette.onSurfaceVariant
                      }
                    />
                    <Text
                      style={[
                        styles.drawerItemText,
                        {
                          color:
                            activeModule === m.key
                              ? palette.onPrimaryContainer
                              : palette.onSurface,
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {m.title}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>

              <View style={[styles.drawerFooter, { borderTopColor: palette.outlineVariant }]}>
                <Pressable
                  onPress={() => {
                    setDrawerOpen(false);
                    void handleLogout();
                  }}
                  style={[styles.drawerLogoutBtn, { backgroundColor: palette.errorContainer }]}
                >
                  <Ionicons name="log-out-outline" size={17} color={palette.error} />
                  <Text style={[styles.drawerLogoutText, { color: palette.error }]}>
                    Sign Out
                  </Text>
                </Pressable>
              </View>
            </View>
            <Pressable style={styles.drawerScrim} onPress={() => setDrawerOpen(false)} />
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
  moduleHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  backBtnPlaceholder: { width: 38 },
  moduleHeaderTitle: {
    fontSize: 17,
    fontWeight: "800",
  },
  moreHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    gap: 10,
  },
  moreHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  moreTitle: {
    fontSize: 20,
    fontWeight: "800",
  },
  wsBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    maxWidth: 140,
  },
  wsBadgeText: {
    fontSize: 11,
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
  moreScroll: {
    padding: 14,
    paddingBottom: 28,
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
  moreIntroRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  drawerBackdrop: {
    flex: 1,
    flexDirection: "row",
    backgroundColor: "rgba(0,0,0,0.52)",
  },
  drawerPanel: {
    width: 286,
    maxWidth: "82%",
    borderRightWidth: 1,
  },
  drawerScrim: {
    flex: 1,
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
    gap: 4,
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
    paddingVertical: 10,
  },
  drawerItemText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
  },
  drawerFooter: {
    paddingHorizontal: 12,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  drawerLogoutBtn: {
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
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  gridCard: {
    width: "48%",
    borderWidth: 1,
    borderRadius: 18,
    padding: 14,
    gap: 8,
  },
  gridCardTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  gridIconBox: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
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
  gridTitle: {
    fontSize: 15,
    fontWeight: "800",
  },
  gridSub: {
    fontSize: 12,
    lineHeight: 16,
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
