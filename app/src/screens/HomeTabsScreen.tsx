import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { CharacterAvatar } from "../components/CharacterAvatar";
import {
  createDirectChat,
  createGroupChat,
  getCalls,
  getUsers,
  startCall,
  updateConversation,
} from "../services/api";
import type { StitchPalette } from "../theme/stitch";
import type {
  ActiveCallDTO,
  CallHistoryDTO,
  CommConversationDTO,
  CommUser,
  CommUserSummary,
} from "../types/comm";
import { formatCompactDuration, formatMessageTime } from "../utils/format";

export type HomeTabKey = "chats" | "team" | "requests" | "groups" | "calls";

interface HomeTabsScreenProps {
  currentUser: CommUser;
  conversations: CommConversationDTO[];
  activeCalls: ActiveCallDTO[];
  palette: StitchPalette;
  onRefreshAll: () => Promise<void>;
  onOpenConversation: (conv: CommConversationDTO) => void;
  onOpenCallStage: (call: ActiveCallDTO) => void;
  onOpenSoundSettings: () => void;
  onConversationsChanged: (next: CommConversationDTO[]) => void;
  onOpenOfflineChat?: () => void;
}

export function HomeTabsScreen({
  currentUser,
  conversations,
  activeCalls,
  palette,
  onRefreshAll,
  onOpenConversation,
  onOpenCallStage,
  onOpenSoundSettings,
  onConversationsChanged,
  onOpenOfflineChat,
}: HomeTabsScreenProps) {
  const [tab, setTab] = useState<HomeTabKey>("chats");
  const [search, setSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  // Team directory state
  const [users, setUsers] = useState<CommUserSummary[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [modalSearch, setModalSearch] = useState("");

  // Calls tab state
  const [callHistory, setCallHistory] = useState<CallHistoryDTO[]>([]);
  const [loadingCalls, setLoadingCalls] = useState(false);
  const [joinCode, setJoinCode] = useState("");

  // Modals: New Chat/Group & Instant Meet
  const [newChatModal, setNewChatModal] = useState<"dm" | "group" | null>(null);
  const [dmIntro, setDmIntro] = useState("");
  const [groupName, setGroupName] = useState("");
  const [groupDesc, setGroupDesc] = useState("");
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [creatingChat, setCreatingChat] = useState(false);

  const [meetModalOpen, setMeetModalOpen] = useState(false);
  const [meetTitle, setMeetTitle] = useState("");
  const [meetAgenda, setMeetAgenda] = useState("");
  const [meetCategory, setMeetCategory] = useState<"direct" | "professional">("professional");
  const [meetMode, setMeetMode] = useState<"audio" | "video">("video");
  const [creatingMeet, setCreatingMeet] = useState(false);

  const loadDirectory = useCallback(async (q = "") => {
    if (q.trim().length < 2) {
      setUsers([]);
      setLoadingUsers(false);
      return;
    }
    setLoadingUsers(true);
    try {
      const list = await getUsers(q.trim());
      setUsers(list);
    } catch {
      // Ignore transient error
    } finally {
      setLoadingUsers(false);
    }
  }, []);

  const loadCallsList = useCallback(async () => {
    setLoadingCalls(true);
    try {
      const data = await getCalls();
      setCallHistory(data.history || []);
    } catch {
      // Ignore transient error
    } finally {
      setLoadingCalls(false);
    }
  }, []);

  useEffect(() => {
    if (newChatModal === null) {
      setModalSearch("");
    }
  }, [newChatModal]);

  useEffect(() => {
    if (newChatModal !== null) {
      void loadDirectory(modalSearch);
    } else if (tab === "team") {
      void loadDirectory(search);
    }
  }, [tab, newChatModal, search, modalSearch, loadDirectory]);

  useEffect(() => {
    if (tab === "calls") {
      void loadCallsList();
    }
  }, [tab, loadCallsList]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshAll();
      if (tab === "team") await loadDirectory(search);
      if (tab === "calls") await loadCallsList();
    } finally {
      setRefreshing(false);
    }
  };

  const pendingRequestCount = useMemo(
    () =>
      conversations.filter(
        (c) =>
          c.type === "direct" &&
          c.requestStatus === "pending" &&
          c.requestedBy !== currentUser.id
      ).length,
    [conversations, currentUser.id]
  );

  const matchesTabAndSearch = useCallback(
    (c: CommConversationDTO, q: string) => {
      if (tab === "requests") {
        if (!(c.type === "direct" && c.requestStatus === "pending")) return false;
      } else if (tab === "groups") {
        if (c.type !== "group") return false;
      } else if (tab === "chats") {
        if (c.type === "direct" && c.requestStatus === "declined") return false;
        if (
          c.type === "direct" &&
          c.requestStatus === "pending" &&
          c.requestedBy !== currentUser.id
        ) {
          return false;
        }
      }
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.lastMessage?.text || "").toLowerCase().includes(q)
      );
    },
    [tab, currentUser.id]
  );

  const filteredConversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter((c) => !c.isArchived && matchesTabAndSearch(c, q));
  }, [conversations, search, matchesTabAndSearch]);

  const archivedConversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter(
      (c) =>
        Boolean(c.isArchived) &&
        c.requestStatus !== "declined" &&
        matchesTabAndSearch(c, q)
    );
  }, [conversations, search, matchesTabAndSearch]);

  const handleUnarchiveConversation = useCallback(
    async (convId: string) => {
      const prev = conversations;
      onConversationsChanged(
        conversations.map((c) => (c.id === convId ? { ...c, isArchived: false } : c))
      );
      try {
        await updateConversation(convId, { archived: false });
        void onRefreshAll();
      } catch (err) {
        onConversationsChanged(prev);
        Alert.alert(
          "Could not unarchive",
          err instanceof Error ? err.message : "Failed to unarchive conversation."
        );
      }
    },
    [conversations, onConversationsChanged, onRefreshAll]
  );

  const getConversationDisplay = (conv: CommConversationDTO) => {
    if (conv.type === "group") {
      return {
        name: conv.name,
        avatarUrl: undefined,
        online: conv.participants.some((p) => p.userId !== currentUser.id && p.online),
        userId: conv.id,
      };
    }
    const peer = conv.participants.find((p) => p.userId !== currentUser.id) || conv.participants[0];
    return {
      name: peer?.name || conv.name,
      avatarUrl: peer?.avatarUrl,
      online: Boolean(peer?.online),
      userId: peer?.userId || conv.id,
    };
  };

  const handleStartDm = async (targetUserId: string) => {
    setCreatingChat(true);
    try {
      const res = await createDirectChat(targetUserId, dmIntro);
      setNewChatModal(null);
      setDmIntro("");
      await onRefreshAll();
      onOpenConversation(res.conversation);
    } catch (err) {
      Alert.alert("Chat Error", err instanceof Error ? err.message : "Could not open chat");
    } finally {
      setCreatingChat(false);
    }
  };

  const handleCreateGroup = async () => {
    if (!groupName.trim() || selectedMemberIds.length === 0) {
      Alert.alert("Group Required", "Enter a group name and select at least one member.");
      return;
    }
    setCreatingChat(true);
    try {
      const res = await createGroupChat({
        name: groupName.trim(),
        description: groupDesc.trim() || undefined,
        memberIds: selectedMemberIds,
      });
      setNewChatModal(null);
      setGroupName("");
      setGroupDesc("");
      setSelectedMemberIds([]);
      await onRefreshAll();
      onOpenConversation(res.conversation);
    } catch (err) {
      Alert.alert("Group Error", err instanceof Error ? err.message : "Could not create group");
    } finally {
      setCreatingChat(false);
    }
  };

  const handleRespondRequest = async (convId: string, action: "accept" | "decline") => {
    try {
      const res = await updateConversation(convId, { requestAction: action });
      if (res.conversation) {
        onConversationsChanged(
          conversations.map((c) => (c.id === convId ? res.conversation! : c))
        );
      } else {
        await onRefreshAll();
      }
    } catch (err) {
      Alert.alert("Request Error", err instanceof Error ? err.message : "Failed to update request");
    }
  };

  const handleCreateMeet = async () => {
    setCreatingMeet(true);
    try {
      const res = await startCall({
        title: meetTitle.trim() || undefined,
        agenda: meetAgenda.trim() || undefined,
        callCategory: meetCategory,
        mode: meetMode,
        isInstantMeet: true,
      });
      setMeetModalOpen(false);
      setMeetTitle("");
      setMeetAgenda("");
      onOpenCallStage(res.call);
    } catch (err) {
      Alert.alert("Meeting Error", err instanceof Error ? err.message : "Could not start meeting");
    } finally {
      setCreatingMeet(false);
    }
  };

  const handleJoinByCode = async () => {
    const code = joinCode.trim().toLowerCase();
    if (!code) return;
    try {
      const { callAction } = await import("../services/api");
      const res = await callAction(code, {
        action: "join",
        media: { audioEnabled: true, videoEnabled: true },
      });
      if (res.call) {
        setJoinCode("");
        onOpenCallStage(res.call);
      }
    } catch (err) {
      Alert.alert("Join Error", err instanceof Error ? err.message : "Could not join room code");
    }
  };

  const renderConversationRow = ({ item }: { item: CommConversationDTO }) => {
    const display = getConversationDisplay(item);
    const myEntry = item.participants.find((p) => p.userId === currentUser.id);
    const isIncomingReq =
      item.type === "direct" &&
      item.requestStatus === "pending" &&
      item.requestedBy !== currentUser.id;

    return (
      <Pressable
        onPress={() => onOpenConversation(item)}
        style={[
          styles.listCard,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderColor: palette.outlineVariant,
          },
        ]}
      >
        <CharacterAvatar
          name={display.name}
          userId={display.userId}
          avatarUrl={display.avatarUrl}
          isGroup={item.type === "group"}
          online={display.online}
          size={48}
          themeMode={palette.mode}
        />

        <View style={styles.listCenter}>
          <View style={styles.listTopRow}>
            <View style={styles.listTitleWrap}>
              {myEntry?.pinned && (
                <Ionicons name="pin" size={12} color={palette.primary} style={{ marginRight: 4 }} />
              )}
              <Text style={[styles.listTitle, { color: palette.onSurface }]} numberOfLines={1}>
                {display.name}
              </Text>
              {item.isWorkspaceChannel && (
                <View style={[styles.tagPill, { backgroundColor: palette.primaryContainer }]}>
                  <Text style={[styles.tagText, { color: palette.onPrimaryContainer }]}>Team</Text>
                </View>
              )}
            </View>
            <Text style={[styles.timeText, { color: palette.onSurfaceVariant }]}>
              {formatMessageTime(item.lastMessageAt)}
            </Text>
          </View>

          <View style={styles.listBottomRow}>
            <Text style={[styles.previewText, { color: palette.onSurfaceVariant }]} numberOfLines={1}>
              {item.lastMessage?.text || (item.type === "group" ? "Group conversation" : "Start chatting")}
            </Text>

            <View style={styles.rightBadges}>
              {myEntry?.muted && (
                <Ionicons name="volume-mute" size={14} color={palette.onSurfaceVariant} />
              )}
              {item.activeCall && (
                <Pressable
                  onPress={() => onOpenCallStage(item.activeCall!)}
                  style={[styles.liveJoinPill, { backgroundColor: palette.success }]}
                >
                  <Text style={[styles.liveJoinText, { color: palette.onSuccess }]}>Join</Text>
                </Pressable>
              )}
              {item.unreadCount > 0 && (
                <View style={[styles.unreadBadge, { backgroundColor: palette.primary }]}>
                  <Text style={[styles.unreadText, { color: palette.onPrimary }]}>
                    {item.unreadCount > 99 ? "99+" : item.unreadCount}
                  </Text>
                </View>
              )}
            </View>
          </View>

          {isIncomingReq && (
            <View style={styles.reqActionRow}>
              <Pressable
                onPress={() => void handleRespondRequest(item.id, "accept")}
                style={[styles.reqBtn, { backgroundColor: palette.success }]}
              >
                <Text style={[styles.reqBtnText, { color: palette.onSuccess }]}>Accept</Text>
              </Pressable>
              <Pressable
                onPress={() => void handleRespondRequest(item.id, "decline")}
                style={[styles.reqBtn, { backgroundColor: palette.errorContainer }]}
              >
                <Text style={[styles.reqBtnText, { color: palette.error }]}>Decline</Text>
              </Pressable>
            </View>
          )}
        </View>
      </Pressable>
    );
  };

  const tabs: Array<{ key: HomeTabKey; label: string; icon: keyof typeof Ionicons.glyphMap; badge?: number }> = [
    { key: "chats", label: "Chats", icon: "chatbubbles" },
    { key: "team", label: "Team", icon: "people-circle" },
    { key: "requests", label: "Requests", icon: "mail-unread", badge: pendingRequestCount },
    { key: "groups", label: "Groups", icon: "people" },
    { key: "calls", label: "Calls", icon: "call" },
  ];

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]} edges={[]}>
      {/* Compact Messages & Meet Action Bar (Unified PWA header lives above) */}
      <View
        style={[
          styles.header,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderBottomColor: palette.outlineVariant,
          },
        ]}
      >
        <View style={styles.headerLeft}>
          <View>
            <Text style={[styles.appTitle, { color: palette.onSurface }]}>Messages & Meet</Text>
            <Text style={[styles.appSub, { color: palette.onSurfaceVariant }]} numberOfLines={1}>
              {conversations.length} chats{archivedConversations.length > 0 ? ` · ${archivedConversations.length} archived` : ""}
            </Text>
          </View>
        </View>

        <View style={styles.headerActions}>
          {onOpenOfflineChat && (
            <Pressable
              onPress={onOpenOfflineChat}
              accessibilityLabel="Offline encrypted chat"
              style={[
                styles.headerPillBtn,
                {
                  backgroundColor: palette.surfaceContainerHigh,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <Ionicons name="shield-checkmark-outline" size={14} color={palette.primary} />
              <Text style={[styles.headerPillText, { color: palette.onSurface }]}>Offline</Text>
            </Pressable>
          )}
          <Pressable
            onPress={() => setMeetModalOpen(true)}
            accessibilityLabel="Start instant meeting"
            style={[styles.headerBtn, { backgroundColor: palette.primaryContainer }]}
          >
            <Ionicons name="videocam" size={18} color={palette.primary} />
          </Pressable>
          <Pressable
            onPress={() => setNewChatModal("dm")}
            accessibilityLabel="New chat"
            style={[styles.headerBtn, { backgroundColor: palette.surfaceContainerHigh }]}
          >
            <Ionicons name="create-outline" size={18} color={palette.onSurface} />
          </Pressable>
          <Pressable
            onPress={onOpenSoundSettings}
            accessibilityLabel="Sound and settings"
            style={[styles.headerBtn, { backgroundColor: palette.surfaceContainerHigh }]}
          >
            <Ionicons name="options-outline" size={18} color={palette.onSurface} />
          </Pressable>
        </View>
      </View>

      {/* Search Bar */}
      <View style={styles.searchWrap}>
        <View
          style={[
            styles.searchBox,
            {
              backgroundColor: palette.surfaceContainer,
              borderColor: palette.outlineVariant,
            },
          ]}
        >
          <Ionicons name="search" size={16} color={palette.onSurfaceVariant} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder={
              tab === "team" ? "Search teammates & users..." : "Search chats & messages..."
            }
            placeholderTextColor={palette.onSurfaceVariant}
            style={[styles.searchInput, { color: palette.onSurface }]}
          />
          {Boolean(search) && (
            <Pressable onPress={() => setSearch("")}>
              <Ionicons name="close-circle" size={16} color={palette.onSurfaceVariant} />
            </Pressable>
          )}
        </View>
      </View>

      {/* Tab Body */}
      {tab === "team" ? (
        <FlatList
          data={users}
          keyExtractor={(item) => item.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            loadingUsers ? (
              <ActivityIndicator style={{ marginTop: 32 }} color={palette.primary} />
            ) : search.trim().length < 2 ? (
              <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
                Type at least 2 characters in search above to find people.
              </Text>
            ) : (
              <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
                No matching people found.
              </Text>
            )
          }
          renderItem={({ item }) => (
            <View
              style={[
                styles.listCard,
                {
                  backgroundColor: palette.surfaceContainerLow,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <CharacterAvatar
                name={item.name}
                userId={item.id}
                avatarUrl={item.avatarUrl}
                online={item.online}
                size={44}
                themeMode={palette.mode}
              />
              <View style={styles.listCenter}>
                <View style={styles.listTitleWrap}>
                  <Text style={[styles.listTitle, { color: palette.onSurface }]} numberOfLines={1}>
                    {item.name}
                  </Text>
                  {item.isTeammate && (
                    <View style={[styles.tagPill, { backgroundColor: palette.primaryContainer }]}>
                      <Text style={[styles.tagText, { color: palette.onPrimaryContainer }]}>
                        Teammate
                      </Text>
                    </View>
                  )}
                </View>
                <Text style={[styles.previewText, { color: palette.onSurfaceVariant }]} numberOfLines={1}>
                  {item.email}
                </Text>
              </View>
              <Pressable
                onPress={() => void handleStartDm(item.id)}
                style={[styles.msgUserBtn, { backgroundColor: palette.primary }]}
              >
                <Ionicons name="chatbubble" size={15} color={palette.onPrimary} />
              </Pressable>
            </View>
          )}
        />
      ) : tab === "calls" ? (
        <ScrollView
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />}
        >
          <View
            style={[
              styles.meetBanner,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <Text style={[styles.meetBannerTitle, { color: palette.onSurface }]}>
              Instant & Professional Meetings
            </Text>
            <View style={styles.meetActionRow}>
              <Pressable
                onPress={() => setMeetModalOpen(true)}
                style={[styles.startMeetBtn, { backgroundColor: palette.primary }]}
              >
                <Ionicons name="videocam" size={16} color={palette.onPrimary} />
                <Text style={[styles.startMeetText, { color: palette.onPrimary }]}>
                  New Meeting
                </Text>
              </Pressable>
            </View>
            <View style={styles.joinCodeRow}>
              <TextInput
                value={joinCode}
                onChangeText={setJoinCode}
                placeholder="Enter room code (e.g. abc-defg)"
                placeholderTextColor={palette.onSurfaceVariant}
                autoCapitalize="none"
                style={[
                  styles.joinCodeInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />
              <Pressable
                onPress={() => void handleJoinByCode()}
                style={[styles.joinCodeBtn, { backgroundColor: palette.success }]}
              >
                <Text style={[styles.liveJoinText, { color: palette.onSuccess }]}>Join</Text>
              </Pressable>
            </View>
          </View>

          {activeCalls.length > 0 && (
            <View style={styles.sectionBlock}>
              <Text style={[styles.sectionHeaderText, { color: palette.success }]}>
                Active Calls ({activeCalls.length})
              </Text>
              {activeCalls.map((call) => (
                <Pressable
                  key={call.callId}
                  onPress={() => onOpenCallStage(call)}
                  style={[
                    styles.listCard,
                    {
                      backgroundColor: palette.surfaceContainerLow,
                      borderColor: palette.success,
                    },
                  ]}
                >
                  <View style={[styles.callBadgeBox, { backgroundColor: palette.primaryContainer }]}>
                    <Ionicons
                      name={call.mode === "video" ? "videocam" : "call"}
                      size={20}
                      color={palette.primary}
                    />
                  </View>
                  <View style={styles.listCenter}>
                    <Text style={[styles.listTitle, { color: palette.onSurface }]}>
                      {call.title}
                    </Text>
                    <Text style={[styles.previewText, { color: palette.onSurfaceVariant }]}>
                      {call.callCategory === "professional" ? "Professional" : "Direct"} ·{" "}
                      {call.participants.length} in call
                    </Text>
                  </View>
                  <View style={[styles.liveJoinPill, { backgroundColor: palette.success }]}>
                    <Text style={[styles.liveJoinText, { color: palette.onSuccess }]}>Join</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          )}

          <Text style={[styles.sectionHeaderText, { color: palette.onSurfaceVariant }]}>
            Recent Call History
          </Text>
          {loadingCalls ? (
            <ActivityIndicator style={{ marginTop: 20 }} color={palette.primary} />
          ) : callHistory.length === 0 ? (
            <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
              No recent calls yet.
            </Text>
          ) : (
            callHistory.map((item) => (
              <View
                key={item.id}
                style={[
                  styles.listCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <View style={[styles.callBadgeBox, { backgroundColor: palette.surfaceContainerHigh }]}>
                  <Ionicons
                    name={item.mode === "video" ? "videocam" : "call"}
                    size={18}
                    color={item.status === "missed" ? palette.error : palette.primary}
                  />
                </View>
                <View style={styles.listCenter}>
                  <Text style={[styles.listTitle, { color: palette.onSurface }]} numberOfLines={1}>
                    {item.title}
                  </Text>
                  <Text style={[styles.previewText, { color: palette.onSurfaceVariant }]}>
                    {item.status} ·{" "}
                    {item.durationSeconds > 0
                      ? formatCompactDuration(item.durationSeconds)
                      : formatMessageTime(item.startedAt)}
                  </Text>
                </View>
              </View>
            ))
          )}
        </ScrollView>
      ) : (
        <FlatList
          data={filteredConversations}
          keyExtractor={(item) => item.id}
          renderItem={renderConversationRow}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />}
          contentContainerStyle={styles.listContent}
          ListHeaderComponent={
            archivedConversations.length > 0 ? (
              <View
                style={[
                  styles.archiveBanner,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Pressable
                  onPress={() => setShowArchived((v) => !v)}
                  style={styles.archiveToggleBtn}
                >
                  <View style={styles.archiveToggleLeft}>
                    <Ionicons name="archive-outline" size={16} color={palette.primary} />
                    <Text style={[styles.archiveTitle, { color: palette.onSurface }]}>
                      Archived ({archivedConversations.length})
                    </Text>
                  </View>
                  <Ionicons
                    name={showArchived ? "chevron-up" : "chevron-down"}
                    size={16}
                    color={palette.onSurfaceVariant}
                  />
                </Pressable>

                {showArchived && (
                  <View style={[styles.archiveList, { borderTopColor: palette.outlineVariant }]}>
                    {archivedConversations.map((conv) => (
                      <View
                        key={conv.id}
                        style={[
                          styles.archiveRow,
                          {
                            backgroundColor: palette.surfaceContainer,
                            borderColor: palette.outlineVariant,
                          },
                        ]}
                      >
                        <Pressable
                          onPress={() => onOpenConversation(conv)}
                          style={styles.archiveRowMain}
                        >
                          <Text
                            style={[styles.archiveRowName, { color: palette.onSurface }]}
                            numberOfLines={1}
                          >
                            {conv.name}
                          </Text>
                          <Text
                            style={[styles.archiveRowSub, { color: palette.onSurfaceVariant }]}
                            numberOfLines={1}
                          >
                            {conv.lastMessage?.text || "Archived conversation"}
                          </Text>
                        </Pressable>
                        <Pressable
                          onPress={() => void handleUnarchiveConversation(conv.id)}
                          style={[
                            styles.unarchiveBtn,
                            { backgroundColor: palette.primaryContainer },
                          ]}
                        >
                          <Text
                            style={[
                              styles.unarchiveBtnText,
                              { color: palette.onPrimaryContainer },
                            ]}
                          >
                            Unarchive
                          </Text>
                        </Pressable>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            ) : null
          }
          ListEmptyComponent={
            <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
              {tab === "requests"
                ? "No pending message requests."
                : tab === "groups"
                  ? "No groups yet. Tap the compose icon to create one!"
                  : archivedConversations.length > 0
                    ? "All matching conversations are in Archived above."
                    : "No conversations yet."}
            </Text>
          }
        />
      )}

      {/* Bottom Tab Bar */}
      <View
        style={[
          styles.tabBar,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderTopColor: palette.outlineVariant,
          },
        ]}
      >
        {tabs.map((t) => {
          const active = tab === t.key;
          return (
            <Pressable
              key={t.key}
              onPress={() => setTab(t.key)}
              style={styles.tabItem}
            >
              <View style={styles.tabIconWrap}>
                <Ionicons
                  name={t.icon}
                  size={20}
                  color={active ? palette.primary : palette.onSurfaceVariant}
                />
                {Boolean(t.badge && t.badge > 0) && (
                  <View style={[styles.tabBadge, { backgroundColor: palette.error }]}>
                    <Text style={[styles.tabBadgeText, { color: palette.onError }]}>
                      {t.badge}
                    </Text>
                  </View>
                )}
              </View>
              <Text
                style={[
                  styles.tabLabel,
                  { color: active ? palette.primary : palette.onSurfaceVariant },
                ]}
              >
                {t.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* New DM / Group Modal */}
      <Modal
        visible={newChatModal !== null}
        animationType="slide"
        onRequestClose={() => setNewChatModal(null)}
      >
        <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]}>
          <View
            style={[
              styles.header,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderBottomColor: palette.outlineVariant,
              },
            ]}
          >
            <Pressable onPress={() => setNewChatModal(null)} style={{ padding: 4 }}>
              <Ionicons name="close" size={22} color={palette.onSurface} />
            </Pressable>
            <View style={styles.modeSwitch}>
              <Pressable
                onPress={() => setNewChatModal("dm")}
                style={[
                  styles.modePill,
                  {
                    backgroundColor:
                      newChatModal === "dm" ? palette.primary : palette.surfaceContainerHigh,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.modePillText,
                    { color: newChatModal === "dm" ? palette.onPrimary : palette.onSurface },
                  ]}
                >
                  Direct Chat
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setNewChatModal("group")}
                style={[
                  styles.modePill,
                  {
                    backgroundColor:
                      newChatModal === "group" ? palette.primary : palette.surfaceContainerHigh,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.modePillText,
                    { color: newChatModal === "group" ? palette.onPrimary : palette.onSurface },
                  ]}
                >
                  New Group
                </Text>
              </Pressable>
            </View>
            <View style={{ width: 26 }} />
          </View>

          <ScrollView contentContainerStyle={styles.modalScroll}>
            {newChatModal === "dm" ? (
              <TextInput
                value={dmIntro}
                onChangeText={setDmIntro}
                placeholder="Optional intro message (for non-teammate requests)..."
                placeholderTextColor={palette.onSurfaceVariant}
                style={[
                  styles.modalInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />
            ) : (
              <View style={{ gap: 10 }}>
                <TextInput
                  value={groupName}
                  onChangeText={setGroupName}
                  placeholder="Group Name"
                  placeholderTextColor={palette.onSurfaceVariant}
                  style={[
                    styles.modalInput,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                      color: palette.onSurface,
                    },
                  ]}
                />
                <TextInput
                  value={groupDesc}
                  onChangeText={setGroupDesc}
                  placeholder="Description (optional)"
                  placeholderTextColor={palette.onSurfaceVariant}
                  style={[
                    styles.modalInput,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                      color: palette.onSurface,
                    },
                  ]}
                />
              </View>
            )}

            <TextInput
              value={modalSearch}
              onChangeText={setModalSearch}
              placeholder="Search by name or email (min 2 chars)..."
              placeholderTextColor={palette.onSurfaceVariant}
              autoCapitalize="none"
              style={[
                styles.modalInput,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />

            <Text style={[styles.sectionHeaderText, { color: palette.onSurfaceVariant }]}>
              {newChatModal === "dm"
                ? "Select Person to Message"
                : `Select Members (${selectedMemberIds.length})`}
            </Text>

            {modalSearch.trim().length < 2 ? (
              <Text style={[styles.emptyText, { color: palette.onSurfaceVariant, marginTop: 12 }]}>
                Type at least 2 characters to search people.
              </Text>
            ) : loadingUsers ? (
              <ActivityIndicator style={{ marginTop: 20 }} color={palette.primary} />
            ) : users.length === 0 ? (
              <Text style={[styles.emptyText, { color: palette.onSurfaceVariant, marginTop: 12 }]}>
                No users matched your search.
              </Text>
            ) : (
              users.map((u) => {
                const selected = selectedMemberIds.includes(u.id);
                return (
                  <Pressable
                    key={u.id}
                    disabled={creatingChat}
                    onPress={() => {
                      if (newChatModal === "dm") {
                        void handleStartDm(u.id);
                      } else {
                        setSelectedMemberIds((prev) =>
                          prev.includes(u.id) ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                        );
                      }
                    }}
                    style={[
                      styles.listCard,
                      {
                        backgroundColor: selected
                          ? palette.primaryContainer
                          : palette.surfaceContainerLow,
                        borderColor: selected ? palette.primary : palette.outlineVariant,
                      },
                    ]}
                  >
                    <CharacterAvatar
                      name={u.name}
                      userId={u.id}
                      avatarUrl={u.avatarUrl}
                      online={u.online}
                      size={40}
                      themeMode={palette.mode}
                    />
                    <View style={styles.listCenter}>
                      <Text style={[styles.listTitle, { color: palette.onSurface }]}>{u.name}</Text>
                      <Text style={[styles.previewText, { color: palette.onSurfaceVariant }]}>
                        {u.email}
                      </Text>
                    </View>
                    {newChatModal === "group" && (
                      <Ionicons
                        name={selected ? "checkbox" : "square-outline"}
                        size={22}
                        color={selected ? palette.primary : palette.onSurfaceVariant}
                      />
                    )}
                  </Pressable>
                );
              })
            )}
          </ScrollView>

          {newChatModal === "group" && (
            <View style={{ padding: 16 }}>
              <Pressable
                onPress={() => void handleCreateGroup()}
                disabled={creatingChat}
                style={[styles.startMeetBtn, { backgroundColor: palette.primary }]}
              >
                {creatingChat ? (
                  <ActivityIndicator size="small" color={palette.onPrimary} />
                ) : (
                  <Text style={[styles.startMeetText, { color: palette.onPrimary }]}>
                    Create Group ({selectedMemberIds.length})
                  </Text>
                )}
              </Pressable>
            </View>
          )}
        </SafeAreaView>
      </Modal>

      {/* Instant Meet / Professional Meeting Creator Modal */}
      <Modal
        visible={meetModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setMeetModalOpen(false)}
      >
        <View style={styles.backdrop}>
          <View
            style={[
              styles.meetCardModal,
              {
                backgroundColor: palette.surfaceContainerHigh,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={styles.listTopRow}>
              <Text style={[styles.meetModalTitle, { color: palette.onSurface }]}>
                Start Manageo Meet
              </Text>
              <Pressable onPress={() => setMeetModalOpen(false)}>
                <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
              </Pressable>
            </View>

            <View style={styles.modeSwitch}>
              {(["professional", "direct"] as const).map((cat) => (
                <Pressable
                  key={cat}
                  onPress={() => setMeetCategory(cat)}
                  style={[
                    styles.modePill,
                    {
                      flex: 1,
                      backgroundColor:
                        meetCategory === cat ? palette.primary : palette.surfaceContainer,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.modePillText,
                      { color: meetCategory === cat ? palette.onPrimary : palette.onSurface },
                    ]}
                  >
                    {cat === "professional" ? "Professional" : "Direct"}
                  </Text>
                </Pressable>
              ))}
            </View>

            <View style={styles.modeSwitch}>
              {(["video", "audio"] as const).map((m) => (
                <Pressable
                  key={m}
                  onPress={() => setMeetMode(m)}
                  style={[
                    styles.modePill,
                    {
                      flex: 1,
                      backgroundColor:
                        meetMode === m ? palette.primaryContainer : palette.surfaceContainer,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.modePillText,
                      {
                        color:
                          meetMode === m ? palette.onPrimaryContainer : palette.onSurfaceVariant,
                      },
                    ]}
                  >
                    {m === "video" ? "Video Stage" : "Audio Only"}
                  </Text>
                </Pressable>
              ))}
            </View>

            <TextInput
              value={meetTitle}
              onChangeText={setMeetTitle}
              placeholder="Meeting title (e.g. Sprint Sync)"
              placeholderTextColor={palette.onSurfaceVariant}
              style={[
                styles.modalInput,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />

            <TextInput
              value={meetAgenda}
              onChangeText={setMeetAgenda}
              placeholder="Agenda / notes (optional)"
              placeholderTextColor={palette.onSurfaceVariant}
              multiline
              style={[
                styles.modalInput,
                {
                  height: 74,
                  textAlignVertical: "top",
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />

            <Pressable
              onPress={() => void handleCreateMeet()}
              disabled={creatingMeet}
              style={[styles.startMeetBtn, { backgroundColor: palette.primary }]}
            >
              {creatingMeet ? (
                <ActivityIndicator size="small" color={palette.onPrimary} />
              ) : (
                <>
                  <Ionicons name="videocam" size={18} color={palette.onPrimary} />
                  <Text style={[styles.startMeetText, { color: palette.onPrimary }]}>
                    Launch Meeting Room
                  </Text>
                </>
              )}
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  appTitle: { fontSize: 17, fontWeight: "800" },
  appSub: { fontSize: 11 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  headerPillBtn: {
    height: 36,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  headerPillText: { fontSize: 12, fontWeight: "700" },
  headerBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  archiveBanner: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    marginBottom: 4,
  },
  archiveToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  archiveToggleLeft: { flexDirection: "row", alignItems: "center", gap: 8 },
  archiveTitle: { fontSize: 13, fontWeight: "700" },
  archiveList: { borderTopWidth: 1, padding: 8, gap: 8 },
  archiveRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  archiveRowMain: { flex: 1, gap: 2 },
  archiveRowName: { fontSize: 13, fontWeight: "700" },
  archiveRowSub: { fontSize: 11 },
  unarchiveBtn: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 },
  unarchiveBtnText: { fontSize: 11, fontWeight: "700" },
  searchWrap: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 6 },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 42,
  },
  searchInput: { flex: 1, fontSize: 14 },
  listContent: { padding: 14, gap: 10, paddingBottom: 24 },
  listCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
  },
  listCenter: { flex: 1, gap: 3 },
  listTopRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  listTitleWrap: { flexDirection: "row", alignItems: "center", flex: 1, gap: 6 },
  listTitle: { fontSize: 15, fontWeight: "700", flexShrink: 1 },
  tagPill: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  tagText: { fontSize: 10, fontWeight: "700" },
  timeText: { fontSize: 11 },
  listBottomRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  previewText: { fontSize: 12, flex: 1 },
  rightBadges: { flexDirection: "row", alignItems: "center", gap: 6 },
  unreadBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 5,
  },
  unreadText: { fontSize: 11, fontWeight: "800" },
  liveJoinPill: { borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  liveJoinText: { fontSize: 11, fontWeight: "700" },
  reqActionRow: { flexDirection: "row", gap: 8, marginTop: 8 },
  reqBtn: { flex: 1, borderRadius: 10, paddingVertical: 7, alignItems: "center" },
  reqBtnText: { fontSize: 12, fontWeight: "700" },
  msgUserBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  meetBanner: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  meetBannerTitle: { fontSize: 15, fontWeight: "700" },
  meetActionRow: { flexDirection: "row", gap: 10 },
  startMeetBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 12,
    paddingVertical: 12,
  },
  startMeetText: { fontSize: 14, fontWeight: "700" },
  joinCodeRow: { flexDirection: "row", gap: 8 },
  joinCodeInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 40,
    fontSize: 13,
  },
  joinCodeBtn: {
    borderRadius: 12,
    paddingHorizontal: 16,
    justifyContent: "center",
  },
  sectionBlock: { gap: 8 },
  sectionHeaderText: { fontSize: 12, fontWeight: "700", marginTop: 4 },
  callBadgeBox: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyText: { textAlign: "center", marginTop: 40, fontSize: 13 },
  tabBar: {
    flexDirection: "row",
    borderTopWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  tabItem: { flex: 1, alignItems: "center", gap: 3 },
  tabIconWrap: { position: "relative" },
  tabBadge: {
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
  tabBadgeText: { fontSize: 9, fontWeight: "800" },
  tabLabel: { fontSize: 11, fontWeight: "600" },
  modeSwitch: { flexDirection: "row", gap: 8 },
  modePill: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
    alignItems: "center",
  },
  modePillText: { fontSize: 12, fontWeight: "700" },
  modalScroll: { padding: 16, gap: 12 },
  modalInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "center",
    padding: 20,
  },
  meetCardModal: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 18,
    gap: 12,
  },
  meetModalTitle: { fontSize: 17, fontWeight: "800" },
});
