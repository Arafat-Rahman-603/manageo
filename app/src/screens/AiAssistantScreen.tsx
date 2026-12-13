import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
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
import { Ionicons } from "@expo/vector-icons";
import {
  deleteAiConversation,
  getAiConversation,
  listAiConversations,
  sendAiChatMessage,
} from "../services/api";
import { useStitchTheme } from "../theme/stitch";
import type { AiConversationDTO, AiMessageDTO } from "../types/manageo";
import { formatDayLabel } from "../utils/format";

const QUICK_PROMPTS = [
  "Summarize my tasks and deadlines for today",
  "Check my monthly spending and balance",
  "Create a priority task for tomorrow",
  "Show my active routines and notes",
];

export interface AiAssistantScreenProps {
  onBack?: () => void;
}

export function AiAssistantScreen({ onBack }: AiAssistantScreenProps) {
  const { palette } = useStitchTheme();
  const [conversations, setConversations] = useState<AiConversationDTO[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiMessageDTO[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const listRef = useRef<FlatList<AiMessageDTO> | null>(null);

  const loadConversations = useCallback(async () => {
    try {
      const list = await listAiConversations();
      setConversations(list);
    } catch {
      // Keep UI responsive
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const openConversation = async (convId: string) => {
    setHistoryOpen(false);
    setLoading(true);
    try {
      const res = await getAiConversation(convId);
      setActiveConvId(convId);
      setMessages(res.messages || []);
    } catch (err) {
      Alert.alert(
        "AI History Error",
        err instanceof Error ? err.message : "Could not load conversation."
      );
    } finally {
      setLoading(false);
    }
  };

  const handleNewChat = () => {
    setActiveConvId(null);
    setMessages([]);
    setHistoryOpen(false);
  };

  const handleDeleteConversation = (convId: string) => {
    Alert.alert("Delete Chat", "Remove this AI conversation?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void (async () => {
            try {
              await deleteAiConversation(convId);
              setConversations((prev) => prev.filter((c) => c.id !== convId));
              if (activeConvId === convId) {
                setActiveConvId(null);
                setMessages([]);
              }
            } catch (err) {
              Alert.alert(
                "Delete Failed",
                err instanceof Error ? err.message : "Could not delete conversation."
              );
            }
          })();
        },
      },
    ]);
  };

  const handleSend = async (promptOverride?: string) => {
    const text = (promptOverride ?? input).trim();
    if (!text || sending) return;
    if (!promptOverride) setInput("");

    const tempUserMsg: AiMessageDTO = {
      id: `local-${Date.now()}`,
      role: "user",
      content: text,
    };
    setMessages((prev) => [...prev, tempUserMsg]);
    setSending(true);

    try {
      const res = await sendAiChatMessage({
        conversationId: activeConvId || undefined,
        message: text,
      });
      if (res.conversationId) {
        setActiveConvId(res.conversationId);
      }
      const assistantMsg: AiMessageDTO = {
        id: res.messageId || `assistant-${Date.now()}`,
        role: "assistant",
        content: res.reply,
        executedActions: res.executedActions || [],
      };
      setMessages((prev) => [...prev, assistantMsg]);
      void loadConversations();
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: "assistant",
          content:
            err instanceof Error
              ? `Could not reach Manageo AI: ${err.message}`
              : "Could not reach Manageo AI.",
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: palette.background }]}
      edges={onBack ? ["top"] : []}
    >
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={[styles.header, { borderBottomColor: palette.outlineVariant }]}>
          <View style={styles.headerLeft}>
            {onBack && (
              <Pressable onPress={onBack} style={styles.backBtn} accessibilityLabel="Go back">
                <Ionicons name="arrow-back" size={20} color={palette.onSurface} />
              </Pressable>
            )}
            <View style={[styles.botBadge, { backgroundColor: palette.primaryContainer }]}>
              <Ionicons name="hardware-chip-outline" size={18} color={palette.primary} />
            </View>
            <View style={styles.flex}>
              <Text style={[styles.title, { color: palette.onSurface }]}>Manageo AI</Text>
              <Text style={[styles.subtitle, { color: palette.onSurfaceVariant }]} numberOfLines={1}>
                Personal OS Copilot · Tasks, Money &amp; Workspace
              </Text>
            </View>
          </View>

          <View style={styles.headerBtns}>
            <Pressable
              onPress={() => setHistoryOpen(true)}
              accessibilityLabel="Conversation history"
              style={[
                styles.iconBtn,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <Ionicons name="time-outline" size={18} color={palette.onSurface} />
            </Pressable>
            <Pressable
              onPress={handleNewChat}
              accessibilityLabel="New AI chat"
              style={[styles.iconBtn, { backgroundColor: palette.primary }]}
            >
              <Ionicons name="add" size={19} color={palette.onPrimary} />
            </Pressable>
          </View>
        </View>

        {loading && messages.length === 0 ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={palette.primary} />
          </View>
        ) : (
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.chatContent}
            ListEmptyComponent={
              <View style={styles.emptyWrap}>
                <View style={[styles.heroOrb, { backgroundColor: palette.primaryContainer }]}>
                  <Ionicons name="chatbox-ellipses-outline" size={32} color={palette.primary} />
                </View>
                <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                  Ask Manageo Anything
                </Text>
                <Text style={[styles.emptySub, { color: palette.onSurfaceVariant }]}>
                  Manage tasks, check finances, query notes, or automate routines directly from your phone.
                </Text>
                <View style={styles.promptList}>
                  {QUICK_PROMPTS.map((prompt) => (
                    <Pressable
                      key={prompt}
                      onPress={() => void handleSend(prompt)}
                      style={[
                        styles.promptBtn,
                        {
                          backgroundColor: palette.surfaceContainerLow,
                          borderColor: palette.outlineVariant,
                        },
                      ]}
                    >
                      <Text style={[styles.promptText, { color: palette.onSurface }]}>
                        {prompt}
                      </Text>
                      <Ionicons name="arrow-forward" size={14} color={palette.primary} />
                    </Pressable>
                  ))}
                </View>
              </View>
            }
            renderItem={({ item }) => {
              const isUser = item.role === "user";
              return (
                <View
                  style={[
                    styles.bubble,
                    {
                      alignSelf: isUser ? "flex-end" : "flex-start",
                      backgroundColor: isUser
                        ? palette.primary
                        : palette.surfaceContainerLow,
                      borderColor: isUser ? palette.primary : palette.outlineVariant,
                      borderWidth: isUser ? 0 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.bubbleText,
                      { color: isUser ? palette.onPrimary : palette.onSurface },
                    ]}
                  >
                    {item.content}
                  </Text>
                  {Array.isArray(item.executedActions) && item.executedActions.length > 0 && (
                    <View style={styles.actionPills}>
                      {item.executedActions.map((act, idx) => (
                        <View
                          key={`${item.id}-act-${idx}`}
                          style={[
                            styles.actionPill,
                            { backgroundColor: palette.primaryContainer },
                          ]}
                        >
                          <Ionicons
                            name="checkmark-circle"
                            size={12}
                            color={palette.primary}
                          />
                          <Text
                            style={[
                              styles.actionPillText,
                              { color: palette.onPrimaryContainer },
                            ]}
                          >
                            {act.summary || act.name || act.tool || "Executed"}
                          </Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              );
            }}
          />
        )}

        <View
          style={[
            styles.composerRow,
            {
              backgroundColor: palette.surfaceContainerLow,
              borderTopColor: palette.outlineVariant,
            },
          ]}
        >
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder="Ask Manageo AI..."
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
          <Pressable
            onPress={() => void handleSend()}
            disabled={sending || !input.trim()}
            accessibilityLabel="Send message"
            style={[
              styles.sendBtn,
              {
                backgroundColor: palette.primary,
                opacity: sending || !input.trim() ? 0.5 : 1,
              },
            ]}
          >
            {sending ? (
              <ActivityIndicator size="small" color={palette.onPrimary} />
            ) : (
              <Ionicons name="send" size={17} color={palette.onPrimary} />
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>

      <Modal
        visible={historyOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setHistoryOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalSheet,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={[styles.modalHeader, { borderBottomColor: palette.outlineVariant }]}>
              <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
                AI Conversations
              </Text>
              <Pressable onPress={() => setHistoryOpen(false)}>
                <Ionicons name="close" size={20} color={palette.onSurface} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.modalList}>
              {conversations.length === 0 ? (
                <Text style={[styles.emptySub, { color: palette.onSurfaceVariant }]}>
                  No saved AI chats yet.
                </Text>
              ) : (
                conversations.map((c) => (
                  <View
                    key={c.id}
                    style={[
                      styles.convRow,
                      {
                        backgroundColor:
                          activeConvId === c.id
                            ? palette.primaryContainer
                            : palette.surfaceContainer,
                        borderColor: palette.outlineVariant,
                      },
                    ]}
                  >
                    <Pressable
                      onPress={() => void openConversation(c.id)}
                      style={styles.flex}
                    >
                      <Text
                        style={[styles.convTitle, { color: palette.onSurface }]}
                        numberOfLines={1}
                      >
                        {c.title}
                      </Text>
                      <Text style={[styles.convMeta, { color: palette.onSurfaceVariant }]}>
                        {c.messageCount} msgs
                        {c.lastMessageAt ? ` · ${formatDayLabel(c.lastMessageAt)}` : ""}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => handleDeleteConversation(c.id)}
                      style={styles.delConvBtn}
                    >
                      <Ionicons name="trash-outline" size={16} color={palette.error} />
                    </Pressable>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  backBtn: { padding: 4 },
  botBadge: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: 16, fontWeight: "800" },
  subtitle: { fontSize: 11 },
  headerBtns: { flexDirection: "row", alignItems: "center", gap: 8 },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  chatContent: { padding: 14, gap: 10, flexGrow: 1 },
  emptyWrap: { alignItems: "center", paddingTop: 28, gap: 10 },
  heroOrb: {
    width: 60,
    height: 60,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: { fontSize: 18, fontWeight: "800" },
  emptySub: { fontSize: 12, textAlign: "center", maxWidth: 300, lineHeight: 18 },
  promptList: { width: "100%", gap: 8, marginTop: 10 },
  promptBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 13,
    paddingVertical: 11,
    gap: 8,
  },
  promptText: { fontSize: 13, fontWeight: "600", flex: 1 },
  bubble: {
    maxWidth: "85%",
    borderRadius: 16,
    paddingHorizontal: 13,
    paddingVertical: 10,
    gap: 6,
  },
  bubbleText: { fontSize: 14, lineHeight: 20 },
  actionPills: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  actionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  actionPillText: { fontSize: 11, fontWeight: "700" },
  composerRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
  },
  composerInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 110,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    maxHeight: "75%",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
    borderBottomWidth: 1,
  },
  modalTitle: { fontSize: 16, fontWeight: "800" },
  modalList: { padding: 14, gap: 8 },
  convRow: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  convTitle: { fontSize: 14, fontWeight: "700" },
  convMeta: { fontSize: 11, marginTop: 2 },
  delConvBtn: { padding: 6 },
});
