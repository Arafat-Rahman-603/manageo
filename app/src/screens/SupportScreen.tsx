import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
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
import {
  askSupportAgent,
  createSupportTicket,
  getSupportTickets,
} from "../services/api";
import { useStitchTheme } from "../theme/stitch";
import type { SupportTicketDTO } from "../types/manageo";
import { formatDayLabel, formatMessageTime } from "../utils/format";

interface QuickLinkItem {
  label: string;
  href: string;
}

interface SupportChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  escalate?: boolean;
  links?: QuickLinkItem[];
}

interface RawSupportAgentResponse {
  reply?: string;
  escalate?: boolean;
  suggestTicket?: boolean;
  suggestedLinks?: QuickLinkItem[];
  quickLinks?: QuickLinkItem[];
}

interface RawTicketMessage {
  senderRole?: string;
  senderName?: string;
  body?: string;
  message?: string;
  createdAt?: string;
}

export interface SupportScreenProps {
  onOpenModule?: (moduleKey: string) => void;
}

const STARTER_PROMPTS = [
  "How do I create a Team Workspace?",
  "How does encrypted Vault work?",
  "How do I request a Pro plan upgrade?",
  "Why aren't my notifications arriving?",
];

const TICKET_CATEGORIES = [
  { key: "general", label: "General" },
  { key: "technical", label: "Technical" },
  { key: "billing", label: "Billing" },
  { key: "account", label: "Account" },
  { key: "feature_request", label: "Feature" },
] as const;

const TICKET_PRIORITIES = [
  { key: "low", label: "Low" },
  { key: "medium", label: "Medium" },
  { key: "high", label: "High" },
  { key: "urgent", label: "Urgent" },
] as const;

function mapHrefToModule(href: string): string | null {
  const lower = href.toLowerCase();
  if (lower.includes("workspace")) return "workspaces";
  if (lower.includes("vault")) return "vault";
  if (lower.includes("notification")) return "notifications";
  if (lower.includes("settings") || lower.includes("profile") || lower.includes("pricing")) {
    return "profile";
  }
  if (lower.includes("task")) return "tasks";
  if (lower.includes("finance") || lower.includes("money")) return "money";
  return null;
}

export function SupportScreen({ onOpenModule }: SupportScreenProps) {
  const { palette } = useStitchTheme();
  const [activeTab, setActiveTab] = useState<"ai" | "tickets">("ai");

  // Instant AI state
  const [messages, setMessages] = useState<SupportChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Hello! I am the Manageo Instant Support Agent. Ask me about workspaces, tasks, finance, Vault security, billing, or troubleshooting — or escalate any issue to a human ticket in one tap.",
    },
  ]);
  const [inputText, setInputText] = useState("");
  const [sendingAi, setSendingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const chatScrollRef = useRef<ScrollView>(null);

  // My Tickets state
  const [tickets, setTickets] = useState<SupportTicketDTO[]>([]);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [refreshingTickets, setRefreshingTickets] = useState(false);
  const [ticketsError, setTicketsError] = useState<string | null>(null);
  const [selectedTicket, setSelectedTicket] = useState<SupportTicketDTO | null>(null);

  // Create Ticket modal state
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState<string>("general");
  const [priority, setPriority] = useState<string>("medium");
  const [ticketBody, setTicketBody] = useState("");
  const [submittingTicket, setSubmittingTicket] = useState(false);
  const [ticketFormError, setTicketFormError] = useState<string | null>(null);

  const loadTickets = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshingTickets(true);
    else setLoadingTickets(true);
    setTicketsError(null);
    try {
      const list = await getSupportTickets();
      setTickets(list);
    } catch (err) {
      setTicketsError(err instanceof Error ? err.message : "Could not load support tickets.");
    } finally {
      setLoadingTickets(false);
      setRefreshingTickets(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === "tickets") {
      void loadTickets(false);
    }
  }, [activeTab, loadTickets]);

  const handleSendAi = async (overrideText?: string) => {
    const trimmed = (overrideText ?? inputText).trim();
    if (!trimmed || sendingAi) return;

    const userMsg: SupportChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: trimmed,
    };
    const history = messages
      .filter((m) => m.id !== "welcome")
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    if (!overrideText) setInputText("");
    setSendingAi(true);
    setAiError(null);

    try {
      const res = (await askSupportAgent(trimmed, history)) as RawSupportAgentResponse;
      const assistantMsg: SupportChatMessage = {
        id: `a-${Date.now()}`,
        role: "assistant",
        content: res.reply || "I could not generate an answer right now. Please open a support ticket.",
        escalate: Boolean(res.escalate ?? res.suggestTicket),
        links: res.suggestedLinks || res.quickLinks || [],
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "Support agent unavailable.");
    } finally {
      setSendingAi(false);
      setTimeout(() => chatScrollRef.current?.scrollToEnd({ animated: true }), 80);
    }
  };

  const openEscalateModal = (assistantMsg?: SupportChatMessage) => {
    const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
    setSubject(lastUserMsg ? lastUserMsg.content.slice(0, 72) : "Support Request");
    const draft = [
      lastUserMsg ? `Question: ${lastUserMsg.content}` : "",
      assistantMsg ? `\nInstant Agent Note: ${assistantMsg.content}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    setTicketBody(draft);
    setCategory("general");
    setPriority("medium");
    setTicketFormError(null);
    setTicketModalOpen(true);
  };

  const handleCreateTicket = async () => {
    if (!subject.trim() || !ticketBody.trim()) {
      setTicketFormError("Please provide both a subject and a detailed message.");
      return;
    }
    setSubmittingTicket(true);
    setTicketFormError(null);
    try {
      const res = await createSupportTicket({
        subject: subject.trim(),
        category,
        priority,
        message: ticketBody.trim(),
      });
      if (res.ticket) {
        setTickets((prev) => [res.ticket, ...prev]);
      }
      setTicketModalOpen(false);
      setSubject("");
      setTicketBody("");
      setActiveTab("tickets");
      void loadTickets(false);
    } catch (err) {
      setTicketFormError(err instanceof Error ? err.message : "Could not create ticket.");
    } finally {
      setSubmittingTicket(false);
    }
  };

  const getStatusColors = (status: string) => {
    const s = status.toLowerCase();
    if (s === "resolved" || s === "closed") {
      return { bg: palette.primaryContainer, fg: palette.success };
    }
    if (s === "in_progress") {
      return { bg: palette.secondaryContainer, fg: palette.onSecondaryContainer };
    }
    return { bg: palette.tertiaryContainer, fg: palette.tertiary };
  };

  return (
    <View style={[styles.container, { backgroundColor: palette.background }]}>
      {/* Top Tabs */}
      <View
        style={[
          styles.topBar,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderBottomColor: palette.outlineVariant,
          },
        ]}
      >
        <View style={styles.tabRow}>
          <Pressable
            onPress={() => setActiveTab("ai")}
            style={[
              styles.tabPill,
              {
                backgroundColor: activeTab === "ai" ? palette.primary : palette.surfaceContainer,
                borderColor: activeTab === "ai" ? palette.primary : palette.outlineVariant,
              },
            ]}
          >
            <Ionicons
              name="headset-outline"
              size={15}
              color={activeTab === "ai" ? palette.onPrimary : palette.onSurfaceVariant}
            />
            <Text
              style={[
                styles.tabText,
                { color: activeTab === "ai" ? palette.onPrimary : palette.onSurfaceVariant },
              ]}
            >
              Instant AI
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setActiveTab("tickets")}
            style={[
              styles.tabPill,
              {
                backgroundColor:
                  activeTab === "tickets" ? palette.primary : palette.surfaceContainer,
                borderColor: activeTab === "tickets" ? palette.primary : palette.outlineVariant,
              },
            ]}
          >
            <Ionicons
              name="ticket-outline"
              size={15}
              color={activeTab === "tickets" ? palette.onPrimary : palette.onSurfaceVariant}
            />
            <Text
              style={[
                styles.tabText,
                { color: activeTab === "tickets" ? palette.onPrimary : palette.onSurfaceVariant },
              ]}
            >
              My Tickets ({tickets.length})
            </Text>
          </Pressable>
        </View>

        <Pressable
          onPress={() => openEscalateModal()}
          style={[styles.newTicketBtn, { backgroundColor: palette.primaryContainer }]}
        >
          <Ionicons name="add" size={16} color={palette.primary} />
          <Text style={[styles.newTicketBtnText, { color: palette.onPrimaryContainer }]}>
            Ticket
          </Text>
        </Pressable>
      </View>

      {activeTab === "ai" ? (
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <ScrollView
            ref={chatScrollRef}
            contentContainerStyle={styles.chatContent}
            keyboardShouldPersistTaps="handled"
          >
            {/* Starter Prompts */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.starterRow}
            >
              {STARTER_PROMPTS.map((prompt) => (
                <Pressable
                  key={prompt}
                  onPress={() => void handleSendAi(prompt)}
                  style={[
                    styles.starterChip,
                    {
                      backgroundColor: palette.surfaceContainerLow,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Text style={[styles.starterChipText, { color: palette.primary }]}>
                    {prompt}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>

            {messages.map((msg) => {
              const isUser = msg.role === "user";
              return (
                <View
                  key={msg.id}
                  style={[
                    styles.bubble,
                    {
                      alignSelf: isUser ? "flex-end" : "flex-start",
                      backgroundColor: isUser ? palette.bubbleOutgoing : palette.bubbleIncoming,
                      borderColor: isUser
                        ? palette.bubbleOutgoingBorder
                        : palette.bubbleIncomingBorder,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.bubbleRole,
                      {
                        color: isUser
                          ? palette.bubbleOutgoingMeta
                          : palette.primary,
                      },
                    ]}
                  >
                    {isUser ? "You" : "Instant Support Agent"}
                  </Text>
                  <Text
                    style={[
                      styles.bubbleText,
                      {
                        color: isUser ? palette.bubbleOutgoingText : palette.bubbleIncomingText,
                      },
                    ]}
                  >
                    {msg.content}
                  </Text>

                  {!isUser && msg.links && msg.links.length > 0 && (
                    <View style={styles.linksWrap}>
                      {msg.links.map((lk, idx) => {
                        const targetMod = mapHrefToModule(lk.href);
                        return (
                          <Pressable
                            key={`${lk.href}-${idx}`}
                            onPress={() => {
                              if (targetMod && onOpenModule) {
                                onOpenModule(targetMod);
                              }
                            }}
                            style={[
                              styles.quickLinkChip,
                              {
                                backgroundColor: palette.primaryContainer,
                                borderColor: palette.primary,
                              },
                            ]}
                          >
                            <Ionicons name="compass-outline" size={13} color={palette.primary} />
                            <Text
                              style={[
                                styles.quickLinkText,
                                { color: palette.onPrimaryContainer },
                              ]}
                            >
                              {lk.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  )}

                  {!isUser && msg.id !== "welcome" && (
                    <Pressable
                      onPress={() => openEscalateModal(msg)}
                      style={[
                        styles.escalateBtn,
                        {
                          backgroundColor: msg.escalate
                            ? palette.primary
                            : palette.surfaceContainer,
                          borderColor: msg.escalate ? palette.primary : palette.outlineVariant,
                        },
                      ]}
                    >
                      <Ionicons
                        name="arrow-up-circle-outline"
                        size={15}
                        color={msg.escalate ? palette.onPrimary : palette.primary}
                      />
                      <Text
                        style={[
                          styles.escalateText,
                          { color: msg.escalate ? palette.onPrimary : palette.onSurface },
                        ]}
                      >
                        Escalate to Ticket
                      </Text>
                    </Pressable>
                  )}
                </View>
              );
            })}

            {sendingAi && (
              <View
                style={[
                  styles.typingBox,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <ActivityIndicator size="small" color={palette.primary} />
                <Text style={[styles.typingText, { color: palette.onSurfaceVariant }]}>
                  Analyzing your workspace context...
                </Text>
              </View>
            )}

            {aiError && (
              <View
                style={[
                  styles.errorBox,
                  { backgroundColor: palette.errorContainer, borderColor: palette.error },
                ]}
              >
                <Text style={[styles.errorText, { color: palette.onErrorContainer }]}>
                  {aiError}
                </Text>
              </View>
            )}
          </ScrollView>

          <View
            style={[
              styles.composerBar,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderTopColor: palette.outlineVariant,
              },
            ]}
          >
            <TextInput
              value={inputText}
              onChangeText={setInputText}
              placeholder="Ask Manageo Support..."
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
              onPress={() => void handleSendAi()}
              disabled={sendingAi || !inputText.trim()}
              style={[
                styles.sendBtn,
                {
                  backgroundColor: palette.primary,
                  opacity: sendingAi || !inputText.trim() ? 0.5 : 1,
                },
              ]}
            >
              <Ionicons name="send" size={17} color={palette.onPrimary} />
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      ) : (
        <View style={styles.flex}>
          {ticketsError && (
            <View
              style={[
                styles.errorBox,
                {
                  margin: 14,
                  marginBottom: 0,
                  backgroundColor: palette.errorContainer,
                  borderColor: palette.error,
                },
              ]}
            >
              <Text style={[styles.errorText, { color: palette.onErrorContainer }]}>
                {ticketsError}
              </Text>
            </View>
          )}

          {loadingTickets && !refreshingTickets ? (
            <View style={styles.centered}>
              <ActivityIndicator size="large" color={palette.primary} />
            </View>
          ) : (
            <FlatList
              data={tickets}
              keyExtractor={(item, idx) => String(item._id || idx)}
              contentContainerStyle={styles.ticketList}
              refreshControl={
                <RefreshControl
                  refreshing={refreshingTickets}
                  onRefresh={() => void loadTickets(true)}
                  tintColor={palette.primary}
                />
              }
              ListEmptyComponent={
                <View style={styles.emptyBox}>
                  <Ionicons name="ticket-outline" size={38} color={palette.onSurfaceVariant} />
                  <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                    No support tickets
                  </Text>
                  <Text style={[styles.emptySub, { color: palette.onSurfaceVariant }]}>
                    Ask Instant AI first or tap + Ticket to reach the Manageo support team.
                  </Text>
                </View>
              }
              renderItem={({ item }) => {
                const statusColors = getStatusColors(item.status || "open");
                const firstMsg = (item.messages?.[0] as RawTicketMessage | undefined) || undefined;
                const preview = firstMsg?.body || firstMsg?.message || "";
                return (
                  <Pressable
                    onPress={() => setSelectedTicket(item)}
                    style={[
                      styles.ticketCard,
                      {
                        backgroundColor: palette.surfaceContainerLow,
                        borderColor: item.userHasUnread ? palette.primary : palette.outlineVariant,
                      },
                    ]}
                  >
                    <View style={styles.ticketTop}>
                      <Text style={[styles.ticketSubject, { color: palette.onSurface }]} numberOfLines={1}>
                        {item.subject}
                      </Text>
                      <View style={[styles.statusBadge, { backgroundColor: statusColors.bg }]}>
                        <Text style={[styles.statusText, { color: statusColors.fg }]}>
                          {(item.status || "open").replace(/_/g, " ").toUpperCase()}
                        </Text>
                      </View>
                    </View>

                    {Boolean(preview) && (
                      <Text
                        style={[styles.ticketPreview, { color: palette.onSurfaceVariant }]}
                        numberOfLines={2}
                      >
                        {preview}
                      </Text>
                    )}

                    <View style={styles.ticketMetaRow}>
                      <Text style={[styles.metaChip, { color: palette.onSurfaceVariant }]}>
                        {item.category || "general"} · {item.priority || "medium"}
                      </Text>
                      {Boolean(item.createdAt) && (
                        <Text style={[styles.metaChip, { color: palette.onSurfaceVariant }]}>
                          {formatDayLabel(item.createdAt!)}
                        </Text>
                      )}
                    </View>
                  </Pressable>
                );
              }}
            />
          )}
        </View>
      )}

      {/* Create Ticket Modal */}
      <Modal
        visible={ticketModalOpen}
        animationType="slide"
        onRequestClose={() => setTicketModalOpen(false)}
      >
        <SafeAreaView style={[styles.modalSafe, { backgroundColor: palette.background }]}>
          <View
            style={[
              styles.modalHeader,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderBottomColor: palette.outlineVariant,
              },
            ]}
          >
            <Pressable onPress={() => setTicketModalOpen(false)} style={{ padding: 4 }}>
              <Ionicons name="close" size={22} color={palette.onSurface} />
            </Pressable>
            <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
              Create Support Ticket
            </Text>
            <View style={{ width: 28 }} />
          </View>

          <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled">
            {ticketFormError && (
              <View
                style={[
                  styles.errorBox,
                  { backgroundColor: palette.errorContainer, borderColor: palette.error },
                ]}
              >
                <Text style={[styles.errorText, { color: palette.onErrorContainer }]}>
                  {ticketFormError}
                </Text>
              </View>
            )}

            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>Subject</Text>
            <TextInput
              value={subject}
              onChangeText={setSubject}
              placeholder="Brief summary of the issue"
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

            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>Category</Text>
            <View style={styles.chipGrid}>
              {TICKET_CATEGORIES.map((c) => {
                const active = category === c.key;
                return (
                  <Pressable
                    key={c.key}
                    onPress={() => setCategory(c.key)}
                    style={[
                      styles.selectChip,
                      {
                        backgroundColor: active ? palette.primary : palette.surfaceContainer,
                        borderColor: active ? palette.primary : palette.outlineVariant,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.selectChipText,
                        { color: active ? palette.onPrimary : palette.onSurface },
                      ]}
                    >
                      {c.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>Priority</Text>
            <View style={styles.chipGrid}>
              {TICKET_PRIORITIES.map((p) => {
                const active = priority === p.key;
                return (
                  <Pressable
                    key={p.key}
                    onPress={() => setPriority(p.key)}
                    style={[
                      styles.selectChip,
                      {
                        backgroundColor: active ? palette.primary : palette.surfaceContainer,
                        borderColor: active ? palette.primary : palette.outlineVariant,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.selectChipText,
                        { color: active ? palette.onPrimary : palette.onSurface },
                      ]}
                    >
                      {p.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>Details</Text>
            <TextInput
              value={ticketBody}
              onChangeText={setTicketBody}
              placeholder="Describe what happened and how we can help..."
              placeholderTextColor={palette.onSurfaceVariant}
              multiline
              style={[
                styles.modalInput,
                styles.modalTextarea,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />

            <Pressable
              onPress={() => void handleCreateTicket()}
              disabled={submittingTicket}
              style={[
                styles.submitBtn,
                { backgroundColor: palette.primary, opacity: submittingTicket ? 0.7 : 1 },
              ]}
            >
              {submittingTicket ? (
                <ActivityIndicator size="small" color={palette.onPrimary} />
              ) : (
                <Text style={[styles.submitBtnText, { color: palette.onPrimary }]}>
                  Submit Ticket
                </Text>
              )}
            </Pressable>
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* Ticket Detail Modal */}
      <Modal
        visible={selectedTicket !== null}
        animationType="slide"
        onRequestClose={() => setSelectedTicket(null)}
      >
        <SafeAreaView style={[styles.modalSafe, { backgroundColor: palette.background }]}>
          <View
            style={[
              styles.modalHeader,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderBottomColor: palette.outlineVariant,
              },
            ]}
          >
            <Pressable onPress={() => setSelectedTicket(null)} style={{ padding: 4 }}>
              <Ionicons name="close" size={22} color={palette.onSurface} />
            </Pressable>
            <Text style={[styles.modalTitle, { color: palette.onSurface }]} numberOfLines={1}>
              {selectedTicket?.subject || "Ticket"}
            </Text>
            <View style={{ width: 28 }} />
          </View>

          <ScrollView contentContainerStyle={styles.modalScroll}>
            {(selectedTicket?.messages || []).map((rawMsg, index) => {
              const msg = rawMsg as RawTicketMessage;
              const isUser = msg.senderRole === "user";
              return (
                <View
                  key={`tmsg-${index}`}
                  style={[
                    styles.ticketMsgCard,
                    {
                      backgroundColor: isUser
                        ? palette.surfaceContainer
                        : palette.primaryContainer,
                      borderColor: isUser ? palette.outlineVariant : palette.primary,
                    },
                  ]}
                >
                  <View style={styles.ticketTop}>
                    <Text style={[styles.ticketMsgSender, { color: palette.onSurface }]}>
                      {msg.senderName || (isUser ? "You" : "Manageo Support")}
                    </Text>
                    {Boolean(msg.createdAt) && (
                      <Text style={[styles.metaChip, { color: palette.onSurfaceVariant }]}>
                        {formatMessageTime(msg.createdAt!)}
                      </Text>
                    )}
                  </View>
                  <Text style={[styles.ticketMsgBody, { color: palette.onSurface }]}>
                    {msg.body || msg.message || ""}
                  </Text>
                </View>
              );
            })}
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  tabRow: { flexDirection: "row", gap: 8, flex: 1 },
  tabPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  tabText: { fontSize: 12, fontWeight: "700" },
  newTicketBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 12,
  },
  newTicketBtnText: { fontSize: 12, fontWeight: "700" },
  chatContent: { padding: 14, gap: 12, paddingBottom: 24 },
  starterRow: { gap: 8, paddingBottom: 4 },
  starterChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  starterChipText: { fontSize: 12, fontWeight: "600" },
  bubble: {
    maxWidth: "88%",
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 6,
  },
  bubbleRole: { fontSize: 11, fontWeight: "800" },
  bubbleText: { fontSize: 14, lineHeight: 20 },
  linksWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 },
  quickLinkChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  quickLinkText: { fontSize: 11, fontWeight: "700" },
  escalateBtn: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginTop: 4,
  },
  escalateText: { fontSize: 12, fontWeight: "700" },
  typingBox: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  typingText: { fontSize: 12, fontWeight: "600" },
  composerBar: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
  },
  composerInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 9,
    maxHeight: 110,
    fontSize: 14,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  centered: { flex: 1, alignItems: "center", justifyContent: "center" },
  ticketList: { padding: 14, gap: 10, paddingBottom: 24 },
  ticketCard: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    gap: 7,
  },
  ticketTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  ticketSubject: { fontSize: 15, fontWeight: "700", flex: 1 },
  statusBadge: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 },
  statusText: { fontSize: 10, fontWeight: "800" },
  ticketPreview: { fontSize: 13, lineHeight: 18 },
  ticketMetaRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  metaChip: { fontSize: 11, fontWeight: "600" },
  emptyBox: { alignItems: "center", paddingTop: 64, paddingHorizontal: 28, gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: "800" },
  emptySub: { fontSize: 13, textAlign: "center", lineHeight: 19 },
  errorBox: { borderWidth: 1, borderRadius: 12, padding: 10 },
  errorText: { fontSize: 12, fontWeight: "600" },
  modalSafe: { flex: 1 },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  modalTitle: { fontSize: 16, fontWeight: "800", flex: 1, textAlign: "center" },
  modalScroll: { padding: 16, gap: 12 },
  fieldLabel: { fontSize: 12, fontWeight: "700", marginTop: 4 },
  modalInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  modalTextarea: { height: 130, textAlignVertical: "top" },
  chipGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  selectChip: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  selectChipText: { fontSize: 12, fontWeight: "700" },
  submitBtn: {
    marginTop: 10,
    height: 48,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  submitBtnText: { fontSize: 15, fontWeight: "700" },
  ticketMsgCard: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 6 },
  ticketMsgSender: { fontSize: 13, fontWeight: "800" },
  ticketMsgBody: { fontSize: 14, lineHeight: 20 },
});
