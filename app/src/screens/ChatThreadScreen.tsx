import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as ImagePicker from "expo-image-picker";
import { Ionicons } from "@expo/vector-icons";
import { CharacterAvatar } from "../components/CharacterAvatar";
import { ChatBubble } from "../components/ChatBubble";
import { VoiceNoteRecorder } from "../components/VoiceNoteBar";
import {
  blockUser,
  callAction,
  clearChat,
  deleteDraftUpload,
  deleteMessage,
  editMessage,
  getAssetAuthHeaders,
  getBaseUrl,
  getMessages,
  markRead,
  openViewOnceMessage,
  pinMessage,
  reactToMessage,
  resolveAssetUrl,
  sendMessage,
  sendTyping,
  startCall,
  unblockUser,
  updateConversation,
  uploadChatFile,
} from "../services/api";
import type { StitchPalette } from "../theme/stitch";
import type {
  ActiveCallDTO,
  CommAttachment,
  CommConversationDTO,
  CommMessageDTO,
  CommUser,
} from "../types/comm";
import {
  formatDayLabel,
  formatMessageTime,
  hasGroupPermission,
  isAudioAttachment,
  isImageAttachment,
} from "../utils/format";
import { GroupPermissionsModal } from "./GroupPermissionsModal";

interface ChatThreadScreenProps {
  conversation: CommConversationDTO;
  currentUser: CommUser;
  palette: StitchPalette;
  onBack: () => void;
  onConversationUpdated: (conv: CommConversationDTO) => void;
  onConversationRemoved: (convId: string) => void;
  onOpenCallStage: (call: ActiveCallDTO) => void;
}

export function ChatThreadScreen({
  conversation,
  currentUser,
  palette,
  onBack,
  onConversationUpdated,
  onConversationRemoved,
  onOpenCallStage,
}: ChatThreadScreenProps) {
  const [messages, setMessages] = useState<CommMessageDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  const [draft, setDraft] = useState("");
  const [stagedAttachments, setStagedAttachments] = useState<CommAttachment[]>([]);
  const [viewOnceDraft, setViewOnceDraft] = useState(false);
  const [previewViewOnce, setPreviewViewOnce] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [replyTarget, setReplyTarget] = useState<CommMessageDTO | null>(null);
  const [editingMsg, setEditingMsg] = useState<CommMessageDTO | null>(null);

  // Header three-dot menu & secondary modals
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<CommMessageDTO[] | null>(null);
  const [mediaDrawerOpen, setMediaDrawerOpen] = useState(false);
  const [mediaMessages, setMediaMessages] = useState<CommMessageDTO[]>([]);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [pinnedModalOpen, setPinnedModalOpen] = useState(false);
  const [pinnedMessages, setPinnedMessages] = useState<CommMessageDTO[]>([]);
  const [loadingPinned, setLoadingPinned] = useState(false);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<CommAttachment | null>(null);

  const flatListRef = useRef<FlatList<
    { kind: "day"; id: string; label: string } | { kind: "msg"; id: string; message: CommMessageDTO }
  > | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSentRef = useRef(0);
  const composerInputRef = useRef<TextInput | null>(null);

  const peer =
    conversation.type === "direct"
      ? conversation.participants.find((p) => p.userId !== currentUser.id) ||
        conversation.participants[0]
      : null;
  const displayName = conversation.type === "group" ? conversation.name : peer?.name || conversation.name;
  const myEntry = conversation.participants.find((p) => p.userId === currentUser.id);
  const isGroupAdmin = conversation.type === "group" && myEntry?.role === "admin";
  const canSend = hasGroupPermission(conversation, currentUser.id, "sendMessages");
  const canStartCalls = hasGroupPermission(conversation, currentUser.id, "startCalls");
  const canEditGroupInfo = hasGroupPermission(conversation, currentUser.id, "editGroupInfo");
  const canAddMembers = hasGroupPermission(conversation, currentUser.id, "addMembers");
  const canPinMessages = hasGroupPermission(conversation, currentUser.id, "pinMessages");
  const isSendLocked = conversation.type === "group" && !canSend;

  const isDirectPending =
    conversation.type === "direct" && conversation.requestStatus === "pending";
  const isIncomingRequest =
    isDirectPending && conversation.requestedBy !== currentUser.id;
  const isSenderRequestLimitReached =
    isDirectPending &&
    conversation.requestedBy === currentUser.id &&
    (conversation.requestMessageCount || 0) >= 1;
  const isBlocked = Boolean(conversation.isBlockedByMe || conversation.isBlockedByPeer);

  const composerLocked =
    isSendLocked || isIncomingRequest || isSenderRequestLimitReached || isBlocked;

  const loadPinnedMessages = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingPinned(true);
      try {
        const res = await getMessages(conversation.id, { pinnedOnly: true, limit: 30 });
        setPinnedMessages(res.messages);
      } catch {
        // Ignore transient network error
      } finally {
        if (!silent) setLoadingPinned(false);
      }
    },
    [conversation.id]
  );

  const loadLatestMessages = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [res, pinnedRes] = await Promise.all([
          getMessages(conversation.id, { limit: 40 }),
          getMessages(conversation.id, { pinnedOnly: true, limit: 30 }).catch(() => null),
        ]);
        setMessages(res.messages);
        setHasMore(res.hasMore);
        setNextCursor(res.nextCursor);
        if (pinnedRes) setPinnedMessages(pinnedRes.messages);
        void markRead(conversation.id).catch(() => {});
      } catch {
        // Ignore transient network error
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [conversation.id]
  );

  useEffect(() => {
    void loadLatestMessages(false);
    const interval = setInterval(() => {
      void loadLatestMessages(true);
    }, 3500);
    return () => {
      clearInterval(interval);
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      void sendTyping(conversation.id, false).catch(() => {});
    };
  }, [conversation.id, loadLatestMessages]);

  const handleLoadOlder = async () => {
    if (!hasMore || !nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await getMessages(conversation.id, { cursor: nextCursor, limit: 40 });
      setMessages((prev) => [...res.messages, ...prev]);
      setHasMore(res.hasMore);
      setNextCursor(res.nextCursor);
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleDraftChange = (val: string) => {
    setDraft(val);
    const now = Date.now();
    if (val.trim() && now - lastTypingSentRef.current > 2200) {
      lastTypingSentRef.current = now;
      void sendTyping(conversation.id, true).catch(() => {});
    }
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      void sendTyping(conversation.id, false).catch(() => {});
    }, 2500);
  };

  const handleSendText = async () => {
    const trimmed = draft.trim();
    if ((!trimmed && stagedAttachments.length === 0) || sending || composerLocked) return;
    setSending(true);
    try {
      if (editingMsg) {
        if (!trimmed) return;
        const res = await editMessage(conversation.id, editingMsg.id, trimmed);
        setMessages((prev) => prev.map((m) => (m.id === editingMsg.id ? res.message : m)));
        setEditingMsg(null);
      } else {
        const res = await sendMessage(conversation.id, {
          ...(trimmed ? { content: trimmed } : {}),
          ...(stagedAttachments.length > 0 ? { attachments: stagedAttachments } : {}),
          ...(viewOnceDraft && stagedAttachments.length > 0 ? { viewOnce: true } : {}),
          replyToMessageId: replyTarget?.id,
        });
        setMessages((prev) => [...prev, res.message]);
        setReplyTarget(null);
        setStagedAttachments([]);
        setViewOnceDraft(false);
      }
      setDraft("");
      void sendTyping(conversation.id, false).catch(() => {});
    } catch (err) {
      Alert.alert("Send Failed", err instanceof Error ? err.message : "Could not send message");
    } finally {
      setSending(false);
    }
  };

  const handlePickPhoto = async () => {
    if (composerLocked || uploadingImage) return;
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert("Permission Required", "Allow photo library access to send photos or videos.");
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images", "videos"],
        quality: 0.85,
      });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      setUploadingImage(true);
      const isVid = asset.type === "video" || (asset.mimeType || "").startsWith("video/");
      const uploaded = await uploadChatFile(
        asset.uri,
        asset.fileName || (isVid ? `video-${Date.now()}.mp4` : `photo-${Date.now()}.jpg`),
        asset.mimeType || (isVid ? "video/mp4" : "image/jpeg")
      );
      setStagedAttachments((prev) => [...prev, uploaded]);
    } catch (err) {
      Alert.alert("Upload Failed", err instanceof Error ? err.message : "Could not upload media");
    } finally {
      setUploadingImage(false);
    }
  };

  const handleRemoveStagedAttachment = (index: number) => {
    setStagedAttachments((prev) => {
      const removed = prev[index];
      if (removed?.publicId) {
        void deleteDraftUpload(removed.publicId, removed.resourceType).catch(() => {});
      }
      const next = prev.filter((_, i) => i !== index);
      if (next.length === 0) setViewOnceDraft(false);
      return next;
    });
  };

  const handleOpenViewOnce = async (msg: CommMessageDTO) => {
    try {
      const res = await openViewOnceMessage(conversation.id, msg.id);
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? res.message : m)));
      if (res.attachments?.[0]) {
        setPreviewViewOnce(true);
        setPreviewAttachment(res.attachments[0]);
      }
    } catch (err) {
      Alert.alert("View-Once", err instanceof Error ? err.message : "Could not open media");
    }
  };

  const handleSendVoiceNote = async (attachment: CommAttachment) => {
    const sent = await sendMessage(conversation.id, {
      attachments: [attachment],
      replyToMessageId: replyTarget?.id,
    });
    setMessages((prev) => [...prev, sent.message]);
    setReplyTarget(null);
  };

  const handleReact = async (messageId: string, emoji: string) => {
    try {
      const res = await reactToMessage(conversation.id, messageId, emoji);
      setMessages((prev) => prev.map((m) => (m.id === messageId ? res.message : m)));
    } catch {
      // Ignore transient failure
    }
  };

  const handleDeleteMessage = async (messageId: string, scope: "me" | "everyone") => {
    try {
      await deleteMessage(conversation.id, messageId, scope);
      if (scope === "me") {
        setMessages((prev) => prev.filter((m) => m.id !== messageId));
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? { ...m, isDeleted: true, content: "", attachments: [], reactions: [] }
              : m
          )
        );
      }
    } catch (err) {
      Alert.alert("Delete Failed", err instanceof Error ? err.message : "Could not delete message");
    }
  };

  const handlePinMessageToggle = async (messageId: string, pinned: boolean) => {
    if (!canPinMessages) {
      Alert.alert("Restricted", "You do not have permission to pin messages in this group.");
      return;
    }
    try {
      const res = await pinMessage(conversation.id, messageId, pinned);
      setMessages((prev) => prev.map((m) => (m.id === messageId ? res.message : m)));
      setPinnedMessages((prev) => {
        if (!pinned) return prev.filter((m) => m.id !== messageId);
        const without = prev.filter((m) => m.id !== messageId);
        return [res.message, ...without];
      });
      void loadPinnedMessages(true);
    } catch (err) {
      Alert.alert("Pin Error", err instanceof Error ? err.message : "Could not update pin state");
    }
  };

  const handleStartConversationCall = async (
    mode: "audio" | "video",
    category: "direct" | "professional" = "direct"
  ) => {
    if (!canStartCalls) {
      Alert.alert("Restricted", "You do not have permission to start calls in this group.");
      return;
    }
    try {
      const res = await startCall({
        conversationId: conversation.id,
        mode,
        callCategory: category,
        title: category === "professional" ? `${displayName} — Meeting` : displayName,
      });
      onOpenCallStage(res.call);
    } catch (err) {
      Alert.alert("Call Error", err instanceof Error ? err.message : "Could not start call");
    }
  };

  const handleJoinCallByIdOrCode = async (idOrCode: string) => {
    try {
      const res = await callAction(idOrCode, {
        action: "join",
        media: { audioEnabled: true, videoEnabled: true },
      });
      if (res.call) onOpenCallStage(res.call);
    } catch (err) {
      Alert.alert("Join Error", err instanceof Error ? err.message : "Could not join call");
    }
  };

  const handleRunSearch = async () => {
    if (!searchQuery.trim()) {
      setSearchResults(null);
      return;
    }
    try {
      const res = await getMessages(conversation.id, { q: searchQuery.trim(), limit: 50 });
      setSearchResults(res.messages);
    } catch {
      // Ignore search failure
    }
  };

  const handleOpenMediaDrawer = async () => {
    setOverflowOpen(false);
    setMediaDrawerOpen(true);
    setLoadingMedia(true);
    try {
      const res = await getMessages(conversation.id, { mediaOnly: true, limit: 60 });
      setMediaMessages(res.messages);
    } finally {
      setLoadingMedia(false);
    }
  };

  const handleOpenPinnedModal = () => {
    setOverflowOpen(false);
    setPinnedModalOpen(true);
    void loadPinnedMessages(false);
  };

  const handleTogglePin = async () => {
    setOverflowOpen(false);
    try {
      const res = await updateConversation(conversation.id, { pinned: !myEntry?.pinned });
      if (res.conversation) onConversationUpdated(res.conversation);
    } catch {
      // Ignore
    }
  };

  const handleToggleMute = async () => {
    setOverflowOpen(false);
    try {
      const res = await updateConversation(conversation.id, { muted: !myEntry?.muted });
      if (res.conversation) onConversationUpdated(res.conversation);
    } catch {
      // Ignore
    }
  };

  const handleToggleArchive = async () => {
    setOverflowOpen(false);
    const nextArchived = !conversation.isArchived;
    try {
      const res = await updateConversation(conversation.id, { archived: nextArchived });
      if (res.conversation) {
        onConversationUpdated(res.conversation);
      } else {
        onConversationUpdated({ ...conversation, isArchived: nextArchived });
      }
      if (nextArchived) {
        onBack();
      }
    } catch (err) {
      Alert.alert("Archive Error", err instanceof Error ? err.message : "Could not update archive status");
    }
  };

  const handleClearChat = () => {
    setOverflowOpen(false);
    Alert.alert("Clear Chat", "Clear all messages in this chat for yourself?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Clear",
        style: "destructive",
        onPress: () => {
          void clearChat(conversation.id).then(() => setMessages([]));
        },
      },
    ]);
  };

  const handleBlockToggle = async () => {
    if (!peer) return;
    setOverflowOpen(false);
    try {
      if (conversation.isBlockedByMe) {
        await unblockUser(peer.userId);
        onConversationUpdated({ ...conversation, isBlockedByMe: false });
      } else {
        await blockUser(peer.userId);
        onConversationUpdated({ ...conversation, isBlockedByMe: true });
      }
    } catch (err) {
      Alert.alert("Error", err instanceof Error ? err.message : "Failed to update block status");
    }
  };

  const handleRespondRequest = async (action: "accept" | "decline") => {
    try {
      const res = await updateConversation(conversation.id, { requestAction: action });
      if (res.conversation) onConversationUpdated(res.conversation);
      if (action === "decline") onBack();
    } catch (err) {
      Alert.alert("Request Error", err instanceof Error ? err.message : "Action failed");
    }
  };

  const displayedMessages = searchResults ?? messages;

  const listData = useMemo(() => {
    const items: Array<{ kind: "day"; id: string; label: string } | { kind: "msg"; id: string; message: CommMessageDTO }> = [];
    let lastDay = "";
    for (const m of displayedMessages) {
      const day = formatDayLabel(m.createdAt);
      if (day && day !== lastDay) {
        items.push({ kind: "day", id: `day-${day}-${m.id}`, label: day });
        lastDay = day;
      }
      items.push({ kind: "msg", id: m.id, message: m });
    }
    return items;
  }, [displayedMessages]);

  const handleJumpToMessage = (messageId: string) => {
    setPinnedModalOpen(false);
    if (searchResults) {
      setSearchResults(null);
      setSearchQuery("");
      setSearchOpen(false);
    }
    const idx = listData.findIndex((item) => item.kind === "msg" && item.message.id === messageId);
    if (idx === -1) {
      Alert.alert(
        "Older Message",
        "This pinned message is earlier in the history. Tap 'Load older messages' above the chat to load it."
      );
      return;
    }
    setTimeout(() => {
      flatListRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.5 });
    }, 120);
  };

  const topPinnedMessage = pinnedMessages[0] || null;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]}>
      {/* Clean Header: Audio Call, Video Call, Three-Dot Menu */}
      <View
        style={[
          styles.header,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderBottomColor: palette.outlineVariant,
          },
        ]}
      >
        <Pressable onPress={onBack} style={styles.iconBtn} accessibilityLabel="Back to chats">
          <Ionicons name="arrow-back" size={22} color={palette.onSurface} />
        </Pressable>

        <CharacterAvatar
          name={displayName}
          userId={peer?.userId || conversation.id}
          avatarUrl={peer?.avatarUrl}
          isGroup={conversation.type === "group"}
          online={Boolean(peer?.online)}
          size={38}
          themeMode={palette.mode}
        />

        <View style={styles.headerText}>
          <Text style={[styles.headerTitle, { color: palette.onSurface }]} numberOfLines={1}>
            {displayName}
          </Text>
          <Text style={[styles.headerSub, { color: palette.onSurfaceVariant }]} numberOfLines={1}>
            {conversation.type === "group"
              ? `${conversation.participants.length} members`
              : peer?.online
                ? "Online"
                : peer?.email || "Direct chat"}
          </Text>
        </View>

        <Pressable
          onPress={() => void handleStartConversationCall("audio")}
          disabled={!canStartCalls}
          accessibilityLabel="Audio call"
          style={[
            styles.callIconBtn,
            { backgroundColor: palette.surfaceContainerHigh, opacity: canStartCalls ? 1 : 0.4 },
          ]}
        >
          <Ionicons name="call" size={18} color={palette.primary} />
        </Pressable>

        <Pressable
          onPress={() => void handleStartConversationCall("video")}
          disabled={!canStartCalls}
          accessibilityLabel="Video call"
          style={[
            styles.callIconBtn,
            { backgroundColor: palette.surfaceContainerHigh, opacity: canStartCalls ? 1 : 0.4 },
          ]}
        >
          <Ionicons name="videocam" size={18} color={palette.primary} />
        </Pressable>

        <Pressable
          onPress={() => setOverflowOpen(true)}
          accessibilityLabel="More options"
          style={[styles.callIconBtn, { backgroundColor: palette.surfaceContainerHigh }]}
        >
          <Ionicons name="ellipsis-vertical" size={18} color={palette.onSurface} />
        </Pressable>
      </View>

      {/* Sticky Pinned Message Banner */}
      {topPinnedMessage && (
        <View
          style={[
            styles.pinnedBanner,
            {
              backgroundColor: palette.surfaceContainer,
              borderBottomColor: palette.outlineVariant,
            },
          ]}
        >
          <Pressable
            onPress={handleOpenPinnedModal}
            style={styles.pinnedBannerMain}
            accessibilityLabel="Open pinned messages"
          >
            <View style={[styles.pinnedIconBadge, { backgroundColor: palette.primaryContainer }]}>
              <Ionicons name="pin" size={14} color={palette.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.pinnedBannerTitle, { color: palette.primary }]} numberOfLines={1}>
                Pinned Message{pinnedMessages.length > 1 ? ` (${pinnedMessages.length})` : ""} ·{" "}
                {topPinnedMessage.senderName}
              </Text>
              <Text style={[styles.pinnedBannerPreview, { color: palette.onSurface }]} numberOfLines={1}>
                {topPinnedMessage.content ||
                  (topPinnedMessage.attachments.length > 0 ? "Attachment" : "Message")}
              </Text>
            </View>
          </Pressable>
          {canPinMessages && (
            <Pressable
              onPress={() => void handlePinMessageToggle(topPinnedMessage.id, false)}
              accessibilityLabel="Unpin message"
              style={styles.pinnedUnpinBtn}
            >
              <Ionicons name="close" size={16} color={palette.onSurfaceVariant} />
            </Pressable>
          )}
        </View>
      )}

      {/* Search Bar (toggled from three-dot menu) */}
      {searchOpen && (
        <View
          style={[
            styles.searchBar,
            {
              backgroundColor: palette.surfaceContainer,
              borderBottomColor: palette.outlineVariant,
            },
          ]}
        >
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            onSubmitEditing={() => void handleRunSearch()}
            placeholder="Search in conversation..."
            placeholderTextColor={palette.onSurfaceVariant}
            style={[styles.searchInput, { color: palette.onSurface }]}
            returnKeyType="search"
          />
          <Pressable onPress={() => void handleRunSearch()} style={{ paddingHorizontal: 8 }}>
            <Ionicons name="search" size={18} color={palette.primary} />
          </Pressable>
          <Pressable
            onPress={() => {
              setSearchOpen(false);
              setSearchQuery("");
              setSearchResults(null);
            }}
          >
            <Ionicons name="close" size={18} color={palette.onSurfaceVariant} />
          </Pressable>
        </View>
      )}

      {/* Ongoing Call Banner */}
      {conversation.activeCall && (
        <View style={[styles.ongoingBanner, { backgroundColor: palette.primaryContainer }]}>
          <View style={styles.ongoingLeft}>
            <Ionicons name="radio" size={16} color={palette.success} />
            <Text style={[styles.ongoingText, { color: palette.onPrimaryContainer }]}>
              Ongoing {conversation.activeCall.mode} call ({conversation.activeCall.participants.length})
            </Text>
          </View>
          <Pressable
            onPress={() => void handleJoinCallByIdOrCode(conversation.activeCall!.callId)}
            style={[styles.joinCallBtn, { backgroundColor: palette.success }]}
          >
            <Text style={[styles.joinCallText, { color: palette.onSuccess }]}>Join Call</Text>
          </Pressable>
        </View>
      )}

      {/* Message Request Banner */}
      {isIncomingRequest && (
        <View
          style={[
            styles.requestBanner,
            {
              backgroundColor: palette.surfaceContainer,
              borderBottomColor: palette.outlineVariant,
            },
          ]}
        >
          <Text style={[styles.requestText, { color: palette.onSurface }]}>
            {displayName} wants to message you. Accept to reply and enable calls.
          </Text>
          <View style={styles.reqBtns}>
            <Pressable
              onPress={() => void handleRespondRequest("accept")}
              style={[styles.reqActionBtn, { backgroundColor: palette.success }]}
            >
              <Text style={[styles.joinCallText, { color: palette.onSuccess }]}>Accept</Text>
            </Pressable>
            <Pressable
              onPress={() => void handleRespondRequest("decline")}
              style={[styles.reqActionBtn, { backgroundColor: palette.errorContainer }]}
            >
              <Text style={[styles.joinCallText, { color: palette.error }]}>Decline</Text>
            </Pressable>
          </View>
        </View>
      )}

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={Platform.OS === "ios" ? 10 : 0}
      >
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={palette.primary} />
          </View>
        ) : (
          <FlatList
            ref={flatListRef}
            data={listData}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.messagesList}
            onScrollToIndexFailed={(info) => {
              setTimeout(() => {
                flatListRef.current?.scrollToIndex({
                  index: info.index,
                  animated: true,
                  viewPosition: 0.5,
                });
              }, 160);
            }}
            ListHeaderComponent={
              hasMore && !searchResults ? (
                <Pressable
                  onPress={() => void handleLoadOlder()}
                  disabled={loadingOlder}
                  style={[styles.olderBtn, { backgroundColor: palette.surfaceContainer }]}
                >
                  <Text style={[styles.olderText, { color: palette.primary }]}>
                    {loadingOlder ? "Loading older..." : "Load older messages"}
                  </Text>
                </Pressable>
              ) : null
            }
            ListEmptyComponent={
              <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
                {searchResults ? "No matching messages." : "Say hello to start chatting!"}
              </Text>
            }
            renderItem={({ item }) =>
              item.kind === "day" ? (
                <View style={styles.dayRow}>
                  <View style={[styles.dayPill, { backgroundColor: palette.surfaceContainer }]}>
                    <Text style={[styles.dayText, { color: palette.onSurfaceVariant }]}>
                      {item.label}
                    </Text>
                  </View>
                </View>
              ) : (
                <ChatBubble
                  message={item.message}
                  isMine={item.message.senderId === currentUser.id}
                  isGroup={conversation.type === "group"}
                  isGroupAdmin={isGroupAdmin}
                  canPinMessages={canPinMessages}
                  currentUserId={currentUser.id}
                  palette={palette}
                  onReply={(m) => {
                    setEditingMsg(null);
                    setReplyTarget(m);
                    setTimeout(() => composerInputRef.current?.focus(), 60);
                  }}
                  onEdit={(m) => {
                    setReplyTarget(null);
                    setEditingMsg(m);
                    setDraft(m.content);
                    setTimeout(() => composerInputRef.current?.focus(), 60);
                  }}
                  onReact={(msgId, emoji) => void handleReact(msgId, emoji)}
                  onDelete={(msgId, scope) => void handleDeleteMessage(msgId, scope)}
                  onPinToggle={(msgId, nextPinned) => void handlePinMessageToggle(msgId, nextPinned)}
                  onJoinCall={(code) => void handleJoinCallByIdOrCode(code)}
                  onOpenAttachment={(att) => {
                    setPreviewViewOnce(false);
                    setPreviewAttachment(att);
                  }}
                  onOpenViewOnce={(m) => void handleOpenViewOnce(m)}
                />
              )
            }
          />
        )}

        {/* Reply / Edit Context Strip */}
        {(replyTarget || editingMsg) && (
          <View
            style={[
              styles.replyStrip,
              {
                backgroundColor: palette.surfaceContainer,
                borderTopColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.replyStripTitle, { color: palette.primary }]}>
                {editingMsg ? "Editing message" : `Replying to ${replyTarget?.senderName}`}
              </Text>
              <Text style={[styles.replyStripSub, { color: palette.onSurfaceVariant }]} numberOfLines={1}>
                {editingMsg?.content || replyTarget?.content || "Attachment"}
              </Text>
            </View>
            <Pressable
              onPress={() => {
                setReplyTarget(null);
                setEditingMsg(null);
                if (editingMsg) setDraft("");
              }}
            >
              <Ionicons name="close" size={18} color={palette.onSurfaceVariant} />
            </Pressable>
          </View>
        )}

        {/* Staged Attachments & View-Once Toggle Strip */}
        {stagedAttachments.length > 0 && !composerLocked && (
          <View
            style={[
              styles.stagedBar,
              {
                backgroundColor: palette.surfaceContainer,
                borderTopColor: palette.outlineVariant,
              },
            ]}
          >
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.stagedList}>
              {stagedAttachments.map((att, idx) => (
                <View
                  key={`${att.publicId}-${idx}`}
                  style={[
                    styles.stagedChip,
                    {
                      backgroundColor: palette.surfaceContainerHigh,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons
                    name={att.resourceType === "video" ? "videocam" : "image"}
                    size={14}
                    color={palette.primary}
                  />
                  <Text style={[styles.stagedChipText, { color: palette.onSurface }]} numberOfLines={1}>
                    {att.originalFilename || "Media"}
                  </Text>
                  <Pressable onPress={() => handleRemoveStagedAttachment(idx)} accessibilityLabel="Remove media">
                    <Ionicons name="close-circle" size={16} color={palette.onSurfaceVariant} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
            <Pressable
              onPress={() => setViewOnceDraft((v) => !v)}
              style={[
                styles.viewOnceToggleBtn,
                {
                  backgroundColor: viewOnceDraft
                    ? palette.primaryContainer
                    : palette.surfaceContainerHigh,
                  borderColor: viewOnceDraft ? palette.primary : palette.outlineVariant,
                },
              ]}
            >
              <Ionicons
                name="eye-outline"
                size={14}
                color={viewOnceDraft ? palette.primary : palette.onSurfaceVariant}
              />
              <Text
                style={[
                  styles.viewOnceToggleText,
                  { color: viewOnceDraft ? palette.onPrimaryContainer : palette.onSurfaceVariant },
                ]}
              >
                1-Time {viewOnceDraft ? "ON" : "OFF"}
              </Text>
            </Pressable>
          </View>
        )}

        {/* Composer or Locked Banner */}
        {composerLocked ? (
          <View
            style={[
              styles.lockedBar,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderTopColor: palette.outlineVariant,
              },
            ]}
          >
            <Ionicons name="lock-closed" size={15} color={palette.onSurfaceVariant} />
            <Text style={[styles.lockedText, { color: palette.onSurfaceVariant }]}>
              {isBlocked
                ? "Messaging is unavailable while a block is active."
                : isSendLocked
                  ? "You do not have permission to send messages in this group."
                  : isSenderRequestLimitReached
                    ? "Intro request sent. Waiting for acceptance."
                    : "Accept the message request above to reply."}
            </Text>
          </View>
        ) : (
          <View
            style={[
              styles.composerBar,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderTopColor: palette.outlineVariant,
              },
            ]}
          >
            {isRecordingVoice ? (
              <VoiceNoteRecorder
                palette={palette}
                onSendVoiceNote={handleSendVoiceNote}
                onRecordingStateChange={setIsRecordingVoice}
              />
            ) : (
              <>
                <Pressable
                  onPress={() => void handlePickPhoto()}
                  disabled={uploadingImage}
                  accessibilityLabel="Attach photo"
                  style={[styles.composerBtn, { backgroundColor: palette.surfaceContainerHigh }]}
                >
                  {uploadingImage ? (
                    <ActivityIndicator size="small" color={palette.primary} />
                  ) : (
                    <Ionicons name="image" size={20} color={palette.primary} />
                  )}
                </Pressable>

                <TextInput
                  ref={composerInputRef}
                  value={draft}
                  onChangeText={handleDraftChange}
                  placeholder={editingMsg ? "Edit your message..." : "Message..."}
                  placeholderTextColor={palette.onSurfaceVariant}
                  multiline
                  style={[
                    styles.composerInput,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                      color: palette.onSurface,
                    },
                  ]}
                />

                {draft.trim() || stagedAttachments.length > 0 || editingMsg ? (
                  <Pressable
                    onPress={() => void handleSendText()}
                    disabled={sending || (!draft.trim() && stagedAttachments.length === 0)}
                    accessibilityLabel="Send message"
                    style={[styles.composerBtn, { backgroundColor: palette.primary }]}
                  >
                    {sending ? (
                      <ActivityIndicator size="small" color={palette.onPrimary} />
                    ) : (
                      <Ionicons name="send" size={18} color={palette.onPrimary} />
                    )}
                  </Pressable>
                ) : (
                  <VoiceNoteRecorder
                    palette={palette}
                    onSendVoiceNote={handleSendVoiceNote}
                    onRecordingStateChange={setIsRecordingVoice}
                  />
                )}
              </>
            )}
          </View>
        )}
      </KeyboardAvoidingView>

      {/* Three-Dot Overflow Menu */}
      <Modal
        visible={overflowOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setOverflowOpen(false)}
      >
        <Pressable style={styles.menuBackdrop} onPress={() => setOverflowOpen(false)}>
          <View
            style={[
              styles.overflowCard,
              {
                backgroundColor: palette.surfaceContainerHigh,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <Pressable
              onPress={() => {
                setOverflowOpen(false);
                setSearchOpen(true);
              }}
              style={styles.overflowItem}
            >
              <Ionicons name="search" size={18} color={palette.onSurface} />
              <Text style={[styles.overflowText, { color: palette.onSurface }]}>Search Messages</Text>
            </Pressable>

            <Pressable onPress={handleOpenPinnedModal} style={styles.overflowItem}>
              <Ionicons name="pin" size={18} color={palette.primary} />
              <Text style={[styles.overflowText, { color: palette.onSurface }]}>
                Pinned Messages{pinnedMessages.length > 0 ? ` (${pinnedMessages.length})` : ""}
              </Text>
            </Pressable>

            <Pressable onPress={() => void handleOpenMediaDrawer()} style={styles.overflowItem}>
              <Ionicons name="albums-outline" size={18} color={palette.onSurface} />
              <Text style={[styles.overflowText, { color: palette.onSurface }]}>
                Shared Media & Voice
              </Text>
            </Pressable>

            {canStartCalls && (
              <Pressable
                onPress={() => {
                  setOverflowOpen(false);
                  void handleStartConversationCall("video", "professional");
                }}
                style={styles.overflowItem}
              >
                <Ionicons name="briefcase-outline" size={18} color={palette.primary} />
                <Text style={[styles.overflowText, { color: palette.onSurface }]}>
                  Start Professional Meeting
                </Text>
              </Pressable>
            )}

            <Pressable onPress={() => void handleTogglePin()} style={styles.overflowItem}>
              <Ionicons name="pin-outline" size={18} color={palette.onSurface} />
              <Text style={[styles.overflowText, { color: palette.onSurface }]}>
                {myEntry?.pinned ? "Unpin Chat" : "Pin Chat"}
              </Text>
            </Pressable>

            <Pressable onPress={() => void handleToggleMute()} style={styles.overflowItem}>
              <Ionicons
                name={myEntry?.muted ? "notifications-outline" : "notifications-off-outline"}
                size={18}
                color={palette.onSurface}
              />
              <Text style={[styles.overflowText, { color: palette.onSurface }]}>
                {myEntry?.muted ? "Unmute Notifications" : "Mute Notifications"}
              </Text>
            </Pressable>

            <Pressable onPress={() => void handleToggleArchive()} style={styles.overflowItem}>
              <Ionicons
                name="archive-outline"
                size={18}
                color={palette.primary}
              />
              <Text style={[styles.overflowText, { color: palette.onSurface }]}>
                {conversation.isArchived ? "Unarchive Chat" : "Archive Chat"}
              </Text>
            </Pressable>

            {conversation.type === "group" && (
              <Pressable
                onPress={() => {
                  setOverflowOpen(false);
                  setGroupModalOpen(true);
                }}
                style={styles.overflowItem}
              >
                <Ionicons name="shield-checkmark-outline" size={18} color={palette.primary} />
                <Text style={[styles.overflowText, { color: palette.onSurface }]}>
                  {isGroupAdmin || canEditGroupInfo || canAddMembers
                    ? "Group Info & Permissions"
                    : "Group Info & Members"}
                </Text>
              </Pressable>
            )}

            <Pressable onPress={handleClearChat} style={styles.overflowItem}>
              <Ionicons name="trash-outline" size={18} color={palette.onSurfaceVariant} />
              <Text style={[styles.overflowText, { color: palette.onSurfaceVariant }]}>
                Clear Chat for Me
              </Text>
            </Pressable>

            {conversation.type === "direct" && peer && (
              <Pressable onPress={() => void handleBlockToggle()} style={styles.overflowItem}>
                <Ionicons name="ban" size={18} color={palette.error} />
                <Text style={[styles.overflowText, { color: palette.error }]}>
                  {conversation.isBlockedByMe ? "Unblock User" : "Block User"}
                </Text>
              </Pressable>
            )}
          </View>
        </Pressable>
      </Modal>

      {/* Pinned Messages Modal */}
      <Modal
        visible={pinnedModalOpen}
        animationType="slide"
        onRequestClose={() => setPinnedModalOpen(false)}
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
            <Pressable onPress={() => setPinnedModalOpen(false)} style={styles.iconBtn}>
              <Ionicons name="close" size={22} color={palette.onSurface} />
            </Pressable>
            <Text style={[styles.headerTitle, { color: palette.onSurface, flex: 1 }]}>
              Pinned Messages ({pinnedMessages.length})
            </Text>
            <View style={{ width: 28 }} />
          </View>

          {loadingPinned ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={palette.primary} />
            </View>
          ) : (
            <ScrollView contentContainerStyle={{ padding: 16, gap: 10 }}>
              {pinnedMessages.length === 0 ? (
                <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
                  No pinned messages in this conversation yet.
                </Text>
              ) : (
                pinnedMessages.map((msg) => (
                  <View
                    key={msg.id}
                    style={[
                      styles.pinnedCard,
                      {
                        backgroundColor: palette.surfaceContainerLow,
                        borderColor: palette.outlineVariant,
                      },
                    ]}
                  >
                    <View style={styles.pinnedCardTop}>
                      <Text style={[styles.pinnedCardSender, { color: palette.primary }]} numberOfLines={1}>
                        {msg.senderName}
                      </Text>
                      <Text style={[styles.headerSub, { color: palette.onSurfaceVariant }]}>
                        {formatDayLabel(msg.createdAt)} · {formatMessageTime(msg.createdAt)}
                      </Text>
                    </View>
                    <Text style={[styles.pinnedCardBody, { color: palette.onSurface }]}>
                      {msg.content ||
                        (msg.attachments.length > 0
                          ? `Attachment (${msg.attachments[0].originalFilename || "file"})`
                          : "Message")}
                    </Text>
                    {Boolean(msg.pinnedByName) && (
                      <Text style={[styles.headerSub, { color: palette.onSurfaceVariant }]}>
                        Pinned by {msg.pinnedByName}
                      </Text>
                    )}
                    <View style={styles.pinnedCardActions}>
                      <Pressable
                        onPress={() => handleJumpToMessage(msg.id)}
                        style={[styles.pinnedActionBtn, { backgroundColor: palette.primaryContainer }]}
                      >
                        <Ionicons name="locate-outline" size={14} color={palette.primary} />
                        <Text style={[styles.pinnedActionText, { color: palette.onPrimaryContainer }]}>
                          Jump
                        </Text>
                      </Pressable>
                      {canPinMessages && (
                        <Pressable
                          onPress={() => void handlePinMessageToggle(msg.id, false)}
                          style={[styles.pinnedActionBtn, { backgroundColor: palette.errorContainer }]}
                        >
                          <Ionicons name="pin-outline" size={14} color={palette.error} />
                          <Text style={[styles.pinnedActionText, { color: palette.error }]}>
                            Unpin
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  </View>
                ))
              )}
            </ScrollView>
          )}
        </SafeAreaView>
      </Modal>

      {/* Shared Media & Voice Drawer */}
      <Modal
        visible={mediaDrawerOpen}
        animationType="slide"
        onRequestClose={() => setMediaDrawerOpen(false)}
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
            <Pressable onPress={() => setMediaDrawerOpen(false)} style={styles.iconBtn}>
              <Ionicons name="close" size={22} color={palette.onSurface} />
            </Pressable>
            <Text style={[styles.headerTitle, { color: palette.onSurface }]}>
              Shared Media & Voice
            </Text>
            <View style={{ width: 28 }} />
          </View>

          {loadingMedia ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={palette.primary} />
            </View>
          ) : (
            <ScrollView contentContainerStyle={{ padding: 16, gap: 10 }}>
              {mediaMessages.length === 0 ? (
                <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
                  No shared media or voice notes yet.
                </Text>
              ) : (
                mediaMessages.map((msg) =>
                  msg.attachments.map((att, idx) => {
                    const isImg = isImageAttachment(att);
                    const isAud = isAudioAttachment(att);
                    return (
                      <Pressable
                        key={`${msg.id}-${idx}`}
                        onPress={() => setPreviewAttachment(att)}
                        style={[
                          styles.mediaRow,
                          {
                            backgroundColor: palette.surfaceContainerLow,
                            borderColor: palette.outlineVariant,
                          },
                        ]}
                      >
                        <Ionicons
                          name={isImg ? "image" : isAud ? "mic" : "document-text"}
                          size={20}
                          color={palette.primary}
                        />
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.mediaTitle, { color: palette.onSurface }]} numberOfLines={1}>
                            {att.originalFilename || (isAud ? "Voice Note" : "Attachment")}
                          </Text>
                          <Text style={[styles.headerSub, { color: palette.onSurfaceVariant }]}>
                            Sent by {msg.senderName}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })
                )
              )}
            </ScrollView>
          )}
        </SafeAreaView>
      </Modal>

      {/* Attachment Preview Modal */}
      <Modal
        visible={Boolean(previewAttachment)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setPreviewAttachment(null);
          setPreviewViewOnce(false);
        }}
      >
        <View style={styles.previewBackdrop}>
          <Pressable
            onPress={() => {
              setPreviewAttachment(null);
              setPreviewViewOnce(false);
            }}
            style={styles.previewClose}
          >
            <Ionicons name="close" size={28} color="#ffffff" />
          </Pressable>
          {previewViewOnce && (
            <View style={styles.viewOnceBanner}>
              <Ionicons name="eye-outline" size={14} color="#ffffff" />
              <Text style={styles.viewOnceBannerText}>View-once · Closes permanently</Text>
            </View>
          )}
          {previewAttachment && isImageAttachment(previewAttachment) ? (
            <Image
              source={
                previewAttachment.url.includes("/api/assets/")
                  ? {
                      uri: resolveAssetUrl(getBaseUrl(), previewAttachment.url),
                      headers: getAssetAuthHeaders(),
                    }
                  : { uri: resolveAssetUrl(getBaseUrl(), previewAttachment.url) }
              }
              style={styles.fullImage}
              resizeMode="contain"
            />
          ) : previewAttachment && previewViewOnce ? (
            <Pressable
              onPress={() => {
                void Linking.openURL(resolveAssetUrl(getBaseUrl(), previewAttachment.url));
              }}
              style={[styles.openFileBtn, { backgroundColor: palette.primary }]}
            >
              <Ionicons name="play" size={18} color={palette.onPrimary} />
              <Text style={[styles.joinCallText, { color: palette.onPrimary }]}>
                Play Once
              </Text>
            </Pressable>
          ) : previewAttachment ? (
            <Pressable
              onPress={() =>
                void Linking.openURL(resolveAssetUrl(getBaseUrl(), previewAttachment.url))
              }
              style={[styles.openFileBtn, { backgroundColor: palette.primary }]}
            >
              <Ionicons name="open-outline" size={18} color={palette.onPrimary} />
              <Text style={[styles.joinCallText, { color: palette.onPrimary }]}>
                Open {previewAttachment.originalFilename || "File"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </Modal>

      {/* Group Permissions Modal */}
      {conversation.type === "group" && (
        <GroupPermissionsModal
          visible={groupModalOpen}
          conversation={conversation}
          currentUserId={currentUser.id}
          palette={palette}
          onClose={() => setGroupModalOpen(false)}
          onUpdated={onConversationUpdated}
          onLeftGroup={onConversationRemoved}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderBottomWidth: 1,
    gap: 8,
  },
  iconBtn: { padding: 6 },
  headerText: { flex: 1 },
  headerTitle: { fontSize: 16, fontWeight: "700" },
  headerSub: { fontSize: 11 },
  callIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 14 },
  ongoingBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  ongoingLeft: { flexDirection: "row", alignItems: "center", gap: 8 },
  ongoingText: { fontSize: 12, fontWeight: "700" },
  joinCallBtn: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 },
  joinCallText: { fontSize: 12, fontWeight: "700" },
  requestBanner: {
    padding: 12,
    borderBottomWidth: 1,
    gap: 8,
  },
  requestText: { fontSize: 12, fontWeight: "600" },
  reqBtns: { flexDirection: "row", gap: 8 },
  reqActionBtn: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 8,
    alignItems: "center",
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  messagesList: { paddingVertical: 10 },
  olderBtn: {
    alignSelf: "center",
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 6,
    marginBottom: 8,
  },
  olderText: { fontSize: 12, fontWeight: "700" },
  emptyText: { textAlign: "center", marginTop: 40, fontSize: 13 },
  dayRow: { alignItems: "center", marginVertical: 8 },
  dayPill: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 },
  dayText: { fontSize: 11, fontWeight: "600" },
  replyStrip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderTopWidth: 1,
    gap: 10,
  },
  replyStripTitle: { fontSize: 11, fontWeight: "700" },
  replyStripSub: { fontSize: 12 },
  lockedBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderTopWidth: 1,
  },
  lockedText: { fontSize: 12, fontWeight: "600" },
  composerBar: {
    flexDirection: "row",
    alignItems: "flex-end",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: 1,
    gap: 8,
  },
  composerBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  composerInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 112,
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
    lineHeight: 20,
    textAlignVertical: "center",
  },
  menuBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.35)",
    alignItems: "flex-end",
    paddingTop: 58,
    paddingRight: 12,
  },
  overflowCard: {
    width: 245,
    borderRadius: 18,
    borderWidth: 1,
    paddingVertical: 6,
  },
  overflowItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  overflowText: { fontSize: 14, fontWeight: "600" },
  mediaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
  },
  mediaTitle: { fontSize: 14, fontWeight: "600" },
  previewBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.92)",
    justifyContent: "center",
    alignItems: "center",
  },
  previewClose: {
    position: "absolute",
    top: 48,
    right: 20,
    zIndex: 10,
    padding: 8,
  },
  fullImage: {
    width: "95%",
    height: "78%",
  },
  openFileBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 14,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  pinnedBanner: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 8,
  },
  pinnedBannerMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  pinnedIconBadge: {
    width: 26,
    height: 26,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  pinnedBannerTitle: { fontSize: 11, fontWeight: "700" },
  pinnedBannerPreview: { fontSize: 12 },
  pinnedUnpinBtn: { padding: 6 },
  pinnedCard: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    gap: 6,
  },
  pinnedCardTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  pinnedCardSender: { fontSize: 13, fontWeight: "700", flexShrink: 1 },
  pinnedCardBody: { fontSize: 13, lineHeight: 19 },
  pinnedCardActions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 4,
  },
  pinnedActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  pinnedActionText: { fontSize: 12, fontWeight: "700" },
  stagedBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: 1,
    gap: 8,
  },
  stagedList: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  stagedChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: 180,
  },
  stagedChipText: { fontSize: 12, fontWeight: "600", flexShrink: 1 },
  viewOnceToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  viewOnceToggleText: { fontSize: 11, fontWeight: "700" },
  viewOnceBanner: {
    position: "absolute",
    top: 52,
    left: 20,
    zIndex: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(0,0,0,0.65)",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  viewOnceBannerText: { color: "#ffffff", fontSize: 12, fontWeight: "600" },
});
