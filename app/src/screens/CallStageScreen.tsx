import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Clipboard,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { Audio } from "expo-av";
import { CharacterAvatar } from "../components/CharacterAvatar";
import {
  callAction,
  getBaseUrl,
  getCallById,
  getConversations,
  sendMessage,
} from "../services/api";
import type { StitchPalette } from "../theme/stitch";
import type { ActiveCallDTO, CommConversationDTO } from "../types/comm";
import { deriveMobileCallStatus, formatCompactDuration } from "../utils/format";
import {
  buildMobileCallAudioMode,
  type MobileSpeakerMode,
} from "../utils/callAudio";
export { buildMobileCallAudioMode, type MobileSpeakerMode };

const CALL_REACTIONS = ["👍", "👏", "❤️", "🎉", "✋"];

function copyToClipboardSafely(text: string): boolean {
  try {
    if (typeof Clipboard?.setString === "function") {
      Clipboard.setString(text);
      return true;
    }
  } catch {
    // Fallback handled by caller
  }
  return false;
}

interface CallStageScreenProps {
  call: ActiveCallDTO;
  currentUserId: string;
  palette: StitchPalette;
  onCallUpdated: (next: ActiveCallDTO | null) => void;
  onMinimize?: () => void;
  onCloseStage: () => void;
}

export function CallStageScreen({
  call,
  currentUserId,
  palette,
  onCallUpdated,
  onMinimize,
  onCloseStage,
}: CallStageScreenProps) {
  const [busy, setBusy] = useState(false);
  const [upgradedToPro, setUpgradedToPro] = useState(false);
  const [speakerMode, setSpeakerMode] = useState<MobileSpeakerMode>(
    call.mode === "video" ? "loudspeaker" : "earpiece"
  );
  const [elapsedSec, setElapsedSec] = useState(0);

  // Pro Meeting UI state
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesDraft, setNotesDraft] = useState("");
  const [copiedNotes, setCopiedNotes] = useState(false);
  const [postingNotes, setPostingNotes] = useState(false);
  const [postedNotesToast, setPostedNotesToast] = useState(false);

  // Share Invite Modal & Chat Picker state
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareMode, setShareMode] = useState<"invite" | "post_notes">("invite");
  const [shareSearch, setShareSearch] = useState("");
  const [shareConversations, setShareConversations] = useState<CommConversationDTO[]>([]);
  const [loadingShareConvs, setLoadingShareConvs] = useState(false);
  const [sentConvIds, setSentConvIds] = useState<Record<string, boolean>>({});

  // Pulsing halo animation for Direct Call avatar
  const pulseAnim = useRef(new Animated.Value(0)).current;

  const isProMeeting = call.callCategory === "professional" || call.isGroup || upgradedToPro;

  const myParticipant = call.participants.find((p) => p.userId === currentUserId);
  const peerParticipant =
    call.participants.find((p) => p.userId !== currentUserId) || call.participants[0];
  const isJoined = Boolean(myParticipant);
  const isHost = call.hostId === currentUserId;
  const audioOn = myParticipant?.media.audioEnabled ?? true;
  const videoOn = myParticipant?.media.videoEnabled ?? call.mode === "video";
  const handRaised = myParticipant?.media.handRaised ?? false;
  const meetUrl = `${getBaseUrl()}/dashboard/messages/meet/${call.roomCode}`;

  const callStatus = useMemo(
    () => deriveMobileCallStatus(call, currentUserId),
    [call, currentUserId]
  );

  useEffect(() => {
    if (!callStatus.showTimer || callStatus.connectedAt === null) {
      setElapsedSec(0);
      return;
    }
    const connectedAtMs = callStatus.connectedAt;
    const tick = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - connectedAtMs) / 1000)));
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [callStatus.showTimer, callStatus.connectedAt]);

  // Apply loudspeaker vs earpiece audio routing on Android / iOS
  useEffect(() => {
    void Audio.setAudioModeAsync(buildMobileCallAudioMode(speakerMode)).catch(() => {});
    return () => {
      void Audio.setAudioModeAsync(buildMobileCallAudioMode("loudspeaker")).catch(() => {});
    };
  }, [speakerMode]);

  useEffect(() => {
    if (isProMeeting) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 1300,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0,
          duration: 1300,
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [isProMeeting, pulseAnim]);

  // Keep call participants & lock state fresh while on stage
  useEffect(() => {
    const poller = setInterval(() => {
      void getCallById(call.callId)
        .then((res) => {
          if (res.call) {
            onCallUpdated(res.call);
          } else if (["ended", "missed", "declined"].includes(res.session.status)) {
            onCallUpdated(null);
            onCloseStage();
          }
        })
        .catch(() => {});
    }, 3500);
    return () => clearInterval(poller);
  }, [call.callId, onCallUpdated, onCloseStage]);

  // Load all conversations when Share Invite or Post Notes picker opens
  useEffect(() => {
    if (!shareModalOpen) return;
    let active = true;
    setLoadingShareConvs(true);
    void getConversations()
      .then((list) => {
        if (!active) return;
        setShareConversations(
          list.filter(
            (c) =>
              c.requestStatus !== "declined" &&
              !c.isBlockedByMe &&
              !c.isBlockedByPeer
          )
        );
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingShareConvs(false);
      });
    return () => {
      active = false;
    };
  }, [shareModalOpen]);

  const filteredShareConversations = useMemo(() => {
    const q = shareSearch.trim().toLowerCase();
    if (!q) return [];
    return shareConversations.filter((c) => {
      if (c.name.toLowerCase().includes(q)) return true;
      return c.participants.some(
        (p) =>
          p.userId !== currentUserId &&
          (p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q))
      );
    });
  }, [shareConversations, shareSearch, currentUserId]);

  const handleJoin = async () => {
    setBusy(true);
    try {
      const res = await callAction(call.callId, {
        action: "join",
        media: { audioEnabled: true, videoEnabled: call.mode === "video" },
      });
      if (res.call) onCallUpdated(res.call);
    } catch (err) {
      Alert.alert("Join Error", err instanceof Error ? err.message : "Could not join call");
    } finally {
      setBusy(false);
    }
  };

  const handleHangup = async () => {
    setBusy(true);
    try {
      const action = !call.isGroup || isHost ? "end" : "leave";
      await callAction(call.callId, { action });
      onCallUpdated(null);
      onCloseStage();
    } catch (err) {
      Alert.alert("Call Error", err instanceof Error ? err.message : "Could not exit call");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMedia = async (patch: {
    audioEnabled?: boolean;
    videoEnabled?: boolean;
    handRaised?: boolean;
  }) => {
    if (!isJoined) return;
    try {
      await callAction(call.callId, { action: "media", media: patch });
      onCallUpdated({
        ...call,
        participants: call.participants.map((p) =>
          p.userId === currentUserId ? { ...p, media: { ...p.media, ...patch } } : p
        ),
      });
    } catch {
      // Ignore transient media toggle failure
    }
  };

  const handleHostMuteAll = async () => {
    if (!isHost) return;
    setBusy(true);
    try {
      const res = await callAction(call.callId, { action: "mute_all" });
      if (res.call) onCallUpdated(res.call);
    } catch (err) {
      Alert.alert("Mute All Failed", err instanceof Error ? err.message : "Could not mute all");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleLock = async () => {
    if (!isHost) return;
    setBusy(true);
    try {
      const res = await callAction(call.callId, {
        action: "lock",
        locked: !call.isLocked,
      });
      if (res.call) onCallUpdated(res.call);
    } catch (err) {
      Alert.alert("Lock Failed", err instanceof Error ? err.message : "Could not lock room");
    } finally {
      setBusy(false);
    }
  };

  const handleKick = (targetUserId: string, name: string) => {
    if (!isHost) return;
    Alert.alert("Remove Participant", `Remove ${name} from this meeting?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          void callAction(call.callId, { action: "kick", targetUserId })
            .then((res) => {
              if (res.call) onCallUpdated(res.call);
            })
            .catch(() => {});
        },
      },
    ]);
  };

  const handleReaction = async (emoji: string) => {
    if (!isJoined) return;
    try {
      await callAction(call.callId, { action: "reaction", emoji });
    } catch {
      // Ignore reaction error
    }
  };

  const handleCopyRoomCode = () => {
    if (copyToClipboardSafely(call.roomCode)) {
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } else {
      void Share.share({ message: call.roomCode });
    }
  };

  const handleCopyMeetLink = () => {
    if (copyToClipboardSafely(meetUrl)) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } else {
      void Share.share({ message: meetUrl, url: meetUrl });
    }
  };

  const handleNativeShare = async () => {
    try {
      await Share.share({
        message: `Join my Manageo meeting "${call.title}" (Room: ${call.roomCode}): ${meetUrl}`,
        url: meetUrl,
      });
    } catch {
      // Ignore share cancellation
    }
  };

  const formatMeetingMinutes = () => {
    const body = notesDraft.trim();
    const lines = [
      `Meeting Notes — ${call.title}`,
      `Room: ${call.roomCode} · Host: ${call.hostName}`,
      ...(call.agenda ? [`Agenda: ${call.agenda}`] : []),
      "",
      body,
    ];
    return lines.join("\n");
  };

  const handleCopyNotes = () => {
    if (!notesDraft.trim()) {
      Alert.alert("Empty Notes", "Write some meeting notes first before copying.");
      return;
    }
    const formatted = formatMeetingMinutes();
    if (copyToClipboardSafely(formatted)) {
      setCopiedNotes(true);
      setTimeout(() => setCopiedNotes(false), 1800);
    } else {
      void Share.share({ message: formatted });
    }
  };

  const handlePostNotesToChat = async () => {
    if (!notesDraft.trim()) {
      Alert.alert("Empty Notes", "Write some meeting notes first before posting.");
      return;
    }
    if (!call.conversationId) {
      setShareMode("post_notes");
      setShareSearch("");
      setSentConvIds({});
      setShareModalOpen(true);
      return;
    }
    setPostingNotes(true);
    try {
      await sendMessage(call.conversationId, { content: formatMeetingMinutes() });
      setPostedNotesToast(true);
      setTimeout(() => setPostedNotesToast(false), 2200);
    } catch (err) {
      Alert.alert("Post Failed", err instanceof Error ? err.message : "Could not post notes to chat");
    } finally {
      setPostingNotes(false);
    }
  };

  const handleSendToConversation = async (convId: string) => {
    const content =
      shareMode === "post_notes"
        ? formatMeetingMinutes()
        : `Join Manageo Meet "${call.title}" (Code: ${call.roomCode})\n${meetUrl}`;
    try {
      await sendMessage(convId, { content });
      setSentConvIds((prev) => ({ ...prev, [convId]: true }));
    } catch (err) {
      Alert.alert("Send Failed", err instanceof Error ? err.message : "Could not send to conversation");
    }
  };

  const handleOpenWebRtcStage = async () => {
    try {
      await Linking.openURL(meetUrl);
    } catch {
      Alert.alert("Browser Error", `Could not open ${meetUrl}`);
    }
  };

  const getConversationDisplayName = (conv: CommConversationDTO) => {
    if (conv.type === "group") return conv.name;
    const peer = conv.participants.find((p) => p.userId !== currentUserId) || conv.participants[0];
    return peer?.name || conv.name;
  };

  // --- DIRECT PERSONAL CALL STAGE (minimal, warm, zero boardroom clutter) ---
  if (!isProMeeting) {
    const haloScale = pulseAnim.interpolate({
      inputRange: [0, 1],
      outputRange: [1, 1.24],
    });
    const haloOpacity = pulseAnim.interpolate({
      inputRange: [0, 1],
      outputRange: [0.42, 0.08],
    });
    const directDisplayName =
      peerParticipant && peerParticipant.userId !== currentUserId
        ? peerParticipant.name
        : call.title;

    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]}>
        <View style={styles.directTopBar}>
          <Pressable
            onPress={onMinimize ?? onCloseStage}
            style={styles.iconBtn}
            accessibilityLabel="Minimize call"
          >
            <Ionicons name="chevron-down" size={24} color={palette.onSurface} />
          </Pressable>
          <View style={[styles.directPill, { backgroundColor: palette.surfaceContainer }]}>
            <Ionicons
              name={call.mode === "video" ? "videocam" : "call"}
              size={13}
              color={palette.primary}
            />
            <Text style={[styles.directPillText, { color: palette.onSurface }]}>
              {call.mode === "video" ? "Direct Video Call" : "Direct Voice Call"}
            </Text>
          </View>
          <View style={{ width: 34 }} />
        </View>

        <View style={styles.directStageCenter}>
          <View style={styles.avatarPulseWrap}>
            <Animated.View
              style={[
                styles.avatarPulseHalo,
                {
                  backgroundColor: palette.primaryContainer,
                  transform: [{ scale: haloScale }],
                  opacity: haloOpacity,
                },
              ]}
            />
            <CharacterAvatar
              name={directDisplayName}
              userId={peerParticipant?.userId || call.hostId}
              avatarUrl={peerParticipant?.avatarUrl}
              size={96}
              online
              themeMode={palette.mode}
            />
          </View>

          <Text style={[styles.directName, { color: palette.onSurface }]} numberOfLines={1}>
            {directDisplayName}
          </Text>
          <Text style={[styles.directStatus, { color: palette.onSurfaceVariant }]}>
            {callStatus.showTimer
              ? `Connected · ${formatCompactDuration(elapsedSec)}`
              : callStatus.label}{" "}
            · {speakerMode === "loudspeaker" ? "Loud Speaker" : "Earpiece"}
          </Text>

          {!isJoined ? (
            <Pressable
              onPress={() => void handleJoin()}
              disabled={busy}
              style={[styles.directUpgradeBtn, { backgroundColor: palette.success }]}
            >
              {busy ? (
                <ActivityIndicator size="small" color={palette.onSuccess} />
              ) : (
                <>
                  <Ionicons name="call" size={16} color={palette.onSuccess} />
                  <Text style={[styles.directUpgradeText, { color: palette.onSuccess }]}>
                    Join Call
                  </Text>
                </>
              )}
            </Pressable>
          ) : (
            <Pressable
              onPress={() => setUpgradedToPro(true)}
              style={[
                styles.directUpgradeBtn,
                {
                  backgroundColor: palette.primaryContainer,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <Ionicons name="briefcase-outline" size={16} color={palette.primary} />
              <Text style={[styles.directUpgradeText, { color: palette.onPrimaryContainer }]}>
                Upgrade to Meet
              </Text>
            </Pressable>
          )}
        </View>

        {/* Compact Direct Call Dock: Mic, Camera, Hang Up */}
        <View
          style={[
            styles.directDock,
            {
              backgroundColor: palette.surfaceContainerLow,
              borderTopColor: palette.outlineVariant,
            },
          ]}
        >
          <Pressable
            onPress={() => void handleToggleMedia({ audioEnabled: !audioOn })}
            disabled={!isJoined}
            accessibilityLabel={audioOn ? "Mute microphone" : "Unmute microphone"}
            style={[
              styles.dockBtn,
              {
                backgroundColor: audioOn ? palette.surfaceContainerHigh : palette.errorContainer,
              },
            ]}
          >
            <Ionicons
              name={audioOn ? "mic" : "mic-off"}
              size={22}
              color={audioOn ? palette.onSurface : palette.error}
            />
          </Pressable>

          <Pressable
            onPress={() => void handleToggleMedia({ videoEnabled: !videoOn })}
            disabled={!isJoined}
            accessibilityLabel={videoOn ? "Turn camera off" : "Turn camera on"}
            style={[
              styles.dockBtn,
              {
                backgroundColor: videoOn ? palette.surfaceContainerHigh : palette.surfaceContainer,
              },
            ]}
          >
            <Ionicons
              name={videoOn ? "videocam" : "videocam-off"}
              size={22}
              color={videoOn ? palette.primary : palette.onSurfaceVariant}
            />
          </Pressable>

          <Pressable
            onPress={() =>
              setSpeakerMode((prev) => (prev === "loudspeaker" ? "earpiece" : "loudspeaker"))
            }
            accessibilityLabel={
              speakerMode === "loudspeaker"
                ? "Loud Speaker active, tap for Earpiece"
                : "Earpiece active, tap for Loud Speaker"
            }
            style={[
              styles.dockBtn,
              {
                backgroundColor:
                  speakerMode === "loudspeaker"
                    ? palette.primaryContainer
                    : palette.surfaceContainerHigh,
              },
            ]}
          >
            <Ionicons
              name={speakerMode === "loudspeaker" ? "volume-high" : "ear-outline"}
              size={21}
              color={speakerMode === "loudspeaker" ? palette.primary : palette.onSurface}
            />
          </Pressable>

          <Pressable
            onPress={() => void handleHangup()}
            disabled={busy}
            accessibilityLabel="Hang up"
            style={[styles.hangupBtn, { backgroundColor: palette.error }]}
          >
            <Ionicons
              name="call"
              size={20}
              color={palette.onError}
              style={{ transform: [{ rotate: "135deg" }] }}
            />
            <Text style={[styles.hangupText, { color: palette.onError }]}>Hang Up</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  // --- PROFESSIONAL MEETING STAGE ---
  return (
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
        <Pressable
          onPress={onMinimize ?? onCloseStage}
          style={styles.iconBtn}
          accessibilityLabel="Minimize meeting"
        >
          <Ionicons name="chevron-down" size={24} color={palette.onSurface} />
        </Pressable>

        <View style={styles.headerCenter}>
          <View style={styles.badgesRow}>
            <View style={[styles.catBadge, { backgroundColor: palette.tertiaryContainer }]}>
              <Ionicons name="briefcase" size={11} color={palette.tertiary} />
              <Text style={[styles.catBadgeText, { color: palette.tertiary }]}>PRO MEETING</Text>
            </View>
            {call.isLocked && (
              <View style={[styles.catBadge, { backgroundColor: palette.errorContainer }]}>
                <Ionicons name="lock-closed" size={11} color={palette.error} />
                <Text style={[styles.catBadgeText, { color: palette.error }]}>Locked</Text>
              </View>
            )}
          </View>
          <Text style={[styles.title, { color: palette.onSurface }]} numberOfLines={1}>
            {call.title}
          </Text>
          <View style={styles.roomMetaRow}>
            <Pressable
              onPress={handleCopyRoomCode}
              style={[
                styles.roomCodePill,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <Text style={[styles.roomCodeText, { color: palette.onSurface }]}>
                {call.roomCode}
              </Text>
              <Ionicons
                name={copiedCode ? "checkmark" : "copy-outline"}
                size={12}
                color={copiedCode ? palette.success : palette.primary}
              />
            </Pressable>
            <Text style={[styles.subtitle, { color: palette.onSurfaceVariant }]}>
              ·{" "}
              {callStatus.showTimer
                ? formatCompactDuration(elapsedSec)
                : callStatus.label}
            </Text>
          </View>
        </View>

        <Pressable
          onPress={() => {
            setShareMode("invite");
            setShareSearch("");
            setSentConvIds({});
            setShareModalOpen(true);
          }}
          style={[styles.shareHeaderBtn, { backgroundColor: palette.primaryContainer }]}
          accessibilityLabel="Share meeting invite"
        >
          <Ionicons name="share-social-outline" size={18} color={palette.primary} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.body}>
        {/* Prominent Agenda Bar */}
        <View
          style={[
            styles.agendaCard,
            {
              backgroundColor: palette.primaryContainer,
              borderColor: palette.primary,
            },
          ]}
        >
          <View style={styles.agendaHeaderRow}>
            <Ionicons name="clipboard-outline" size={15} color={palette.primary} />
            <Text style={[styles.agendaLabel, { color: palette.primary }]}>MEETING AGENDA</Text>
            <Text style={[styles.agendaHostText, { color: palette.onPrimaryContainer }]}>
              Host: {call.hostName}
            </Text>
          </View>
          <Text style={[styles.agendaText, { color: palette.onPrimaryContainer }]}>
            {call.agenda?.trim() || "Open team sync & live collaboration session"}
          </Text>
        </View>

        {/* Open live WebRTC stage in browser */}
        <Pressable
          onPress={() => void handleOpenWebRtcStage()}
          style={[styles.browserBtn, { backgroundColor: palette.surfaceContainerHigh }]}
        >
          <Ionicons name="videocam" size={18} color={palette.primary} />
          <Text style={[styles.browserBtnText, { color: palette.onSurface }]}>
            Open Live WebRTC Audio/Video Stage in Browser
          </Text>
          <Ionicons name="open-outline" size={16} color={palette.primary} />
        </Pressable>

        {!isJoined && (
          <Pressable
            onPress={() => void handleJoin()}
            disabled={busy}
            style={[styles.joinNowBtn, { backgroundColor: palette.success }]}
          >
            {busy ? (
              <ActivityIndicator size="small" color={palette.onSuccess} />
            ) : (
              <>
                <Ionicons name="call" size={18} color={palette.onSuccess} />
                <Text style={[styles.joinNowText, { color: palette.onSuccess }]}>
                  1-Click Join Stage
                </Text>
              </>
            )}
          </Pressable>
        )}

        {/* Participants Grid */}
        <Text style={[styles.sectionLabel, { color: palette.onSurfaceVariant }]}>
          Active Participants ({call.participants.length})
        </Text>
        <View style={styles.participantsGrid}>
          {call.participants.map((p) => (
            <View
              key={p.userId}
              style={[
                styles.participantTile,
                {
                  backgroundColor: palette.surfaceContainerLow,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <CharacterAvatar
                name={p.name}
                userId={p.userId}
                avatarUrl={p.avatarUrl}
                size={52}
                online
                themeMode={palette.mode}
              />
              <Text style={[styles.partName, { color: palette.onSurface }]} numberOfLines={1}>
                {p.name} {p.userId === currentUserId ? "(You)" : ""}
              </Text>
              <View style={styles.partIcons}>
                <Ionicons
                  name={p.media.audioEnabled ? "mic" : "mic-off"}
                  size={14}
                  color={p.media.audioEnabled ? palette.success : palette.error}
                />
                <Ionicons
                  name={p.media.videoEnabled ? "videocam" : "videocam-off"}
                  size={14}
                  color={p.media.videoEnabled ? palette.primary : palette.onSurfaceVariant}
                />
                {p.media.handRaised && (
                  <Ionicons name="hand-left" size={14} color={palette.warning} />
                )}
              </View>
              {isHost && p.userId !== currentUserId && (
                <Pressable
                  onPress={() => handleKick(p.userId, p.name)}
                  style={[styles.kickChip, { backgroundColor: palette.errorContainer }]}
                >
                  <Text style={[styles.kickText, { color: palette.error }]}>Remove</Text>
                </Pressable>
              )}
            </View>
          ))}
        </View>

        {/* Host Controls */}
        {isHost && (
          <View
            style={[
              styles.hostCard,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <Text style={[styles.sectionLabel, { color: palette.onSurfaceVariant }]}>
              Host Controls
            </Text>
            <View style={styles.hostRow}>
              <Pressable
                onPress={() => void handleHostMuteAll()}
                style={[styles.hostBtn, { backgroundColor: palette.surfaceContainerHigh }]}
              >
                <Ionicons name="mic-off" size={16} color={palette.warning} />
                <Text style={[styles.hostBtnText, { color: palette.onSurface }]}>Mute All</Text>
              </Pressable>
              <Pressable
                onPress={() => void handleToggleLock()}
                style={[
                  styles.hostBtn,
                  {
                    backgroundColor: call.isLocked
                      ? palette.errorContainer
                      : palette.surfaceContainerHigh,
                  },
                ]}
              >
                <Ionicons
                  name={call.isLocked ? "lock-open" : "lock-closed"}
                  size={16}
                  color={call.isLocked ? palette.error : palette.primary}
                />
                <Text style={[styles.hostBtnText, { color: palette.onSurface }]}>
                  {call.isLocked ? "Unlock Room" : "Lock Room"}
                </Text>
              </Pressable>
            </View>
          </View>
        )}

        {/* Live Meeting Notes / Minutes Drawer Section */}
        <View
          style={[
            styles.notesCard,
            {
              backgroundColor: palette.surfaceContainerLow,
              borderColor: palette.outlineVariant,
            },
          ]}
        >
          <Pressable
            onPress={() => setNotesOpen((v) => !v)}
            style={styles.notesHeaderRow}
          >
            <View style={styles.notesHeaderLeft}>
              <Ionicons name="document-text-outline" size={17} color={palette.primary} />
              <Text style={[styles.notesTitle, { color: palette.onSurface }]}>
                Live Meeting Notes / Minutes
              </Text>
            </View>
            <Ionicons
              name={notesOpen ? "chevron-up" : "chevron-down"}
              size={18}
              color={palette.onSurfaceVariant}
            />
          </Pressable>

          {notesOpen && (
            <View style={styles.notesBody}>
              <TextInput
                value={notesDraft}
                onChangeText={setNotesDraft}
                placeholder="Capture decisions, action items, and key takeaways..."
                placeholderTextColor={palette.onSurfaceVariant}
                multiline
                style={[
                  styles.notesInput,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                    color: palette.onSurface,
                  },
                ]}
              />
              <View style={styles.notesActions}>
                <Pressable
                  onPress={handleCopyNotes}
                  style={[styles.notesBtn, { backgroundColor: palette.surfaceContainerHigh }]}
                >
                  <Ionicons
                    name={copiedNotes ? "checkmark" : "copy-outline"}
                    size={15}
                    color={copiedNotes ? palette.success : palette.onSurface}
                  />
                  <Text style={[styles.notesBtnText, { color: palette.onSurface }]}>
                    {copiedNotes ? "Copied" : "Copy"}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => void handlePostNotesToChat()}
                  disabled={postingNotes}
                  style={[styles.notesBtn, { backgroundColor: palette.primary }]}
                >
                  {postingNotes ? (
                    <ActivityIndicator size="small" color={palette.onPrimary} />
                  ) : (
                    <>
                      <Ionicons
                        name={postedNotesToast ? "checkmark" : "send"}
                        size={14}
                        color={palette.onPrimary}
                      />
                      <Text style={[styles.notesBtnText, { color: palette.onPrimary }]}>
                        {postedNotesToast
                          ? "Posted!"
                          : call.conversationId
                            ? "Post to Chat"
                            : "Post to a Chat"}
                      </Text>
                    </>
                  )}
                </Pressable>
              </View>
            </View>
          )}
        </View>

        {/* Live Reactions */}
        {isJoined && (
          <View style={styles.reactBar}>
            {CALL_REACTIONS.map((emoji) => (
              <Pressable
                key={emoji}
                onPress={() => void handleReaction(emoji)}
                style={[styles.reactPill, { backgroundColor: palette.surfaceContainer }]}
              >
                <Text style={{ fontSize: 18 }}>{emoji}</Text>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>

      {/* Bottom Pro Meeting Dock */}
      <View
        style={[
          styles.dock,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderTopColor: palette.outlineVariant,
          },
        ]}
      >
        <Pressable
          onPress={() => void handleToggleMedia({ audioEnabled: !audioOn })}
          disabled={!isJoined}
          style={[
            styles.dockBtn,
            {
              backgroundColor: audioOn ? palette.surfaceContainerHigh : palette.errorContainer,
            },
          ]}
        >
          <Ionicons
            name={audioOn ? "mic" : "mic-off"}
            size={22}
            color={audioOn ? palette.onSurface : palette.error}
          />
        </Pressable>

        <Pressable
          onPress={() => void handleToggleMedia({ videoEnabled: !videoOn })}
          disabled={!isJoined}
          style={[
            styles.dockBtn,
            {
              backgroundColor: videoOn ? palette.surfaceContainerHigh : palette.surfaceContainer,
            },
          ]}
        >
          <Ionicons
            name={videoOn ? "videocam" : "videocam-off"}
            size={22}
            color={videoOn ? palette.primary : palette.onSurfaceVariant}
          />
        </Pressable>

        <Pressable
          onPress={() =>
            setSpeakerMode((prev) => (prev === "loudspeaker" ? "earpiece" : "loudspeaker"))
          }
          accessibilityLabel={
            speakerMode === "loudspeaker"
              ? "Loud Speaker active, tap for Earpiece"
              : "Earpiece active, tap for Loud Speaker"
          }
          style={[
            styles.dockBtn,
            {
              backgroundColor:
                speakerMode === "loudspeaker"
                  ? palette.primaryContainer
                  : palette.surfaceContainerHigh,
            },
          ]}
        >
          <Ionicons
            name={speakerMode === "loudspeaker" ? "volume-high" : "ear-outline"}
            size={21}
            color={speakerMode === "loudspeaker" ? palette.primary : palette.onSurface}
          />
        </Pressable>

        <Pressable
          onPress={() => void handleToggleMedia({ handRaised: !handRaised })}
          disabled={!isJoined}
          style={[
            styles.dockBtn,
            {
              backgroundColor: handRaised ? palette.primaryContainer : palette.surfaceContainerHigh,
            },
          ]}
        >
          <Ionicons
            name="hand-left"
            size={20}
            color={handRaised ? palette.primary : palette.onSurface}
          />
        </Pressable>

        <Pressable
          onPress={() => setNotesOpen((v) => !v)}
          style={[
            styles.dockBtn,
            {
              backgroundColor: notesOpen ? palette.primaryContainer : palette.surfaceContainerHigh,
            },
          ]}
          accessibilityLabel="Toggle meeting notes"
        >
          <Ionicons
            name="document-text-outline"
            size={20}
            color={notesOpen ? palette.primary : palette.onSurface}
          />
        </Pressable>

        <Pressable
          onPress={() => void handleHangup()}
          disabled={busy}
          style={[styles.hangupBtn, { backgroundColor: palette.error }]}
        >
          <Ionicons
            name="call"
            size={20}
            color={palette.onError}
            style={{ transform: [{ rotate: "135deg" }] }}
          />
          <Text style={[styles.hangupText, { color: palette.onError }]}>
            {!call.isGroup || isHost ? "End" : "Leave"}
          </Text>
        </Pressable>
      </View>

      {/* Share Invite / Post Notes Modal with live TextInput search across ALL chats & groups */}
      <Modal
        visible={shareModalOpen}
        animationType="slide"
        onRequestClose={() => setShareModalOpen(false)}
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
            <Pressable onPress={() => setShareModalOpen(false)} style={styles.iconBtn}>
              <Ionicons name="close" size={22} color={palette.onSurface} />
            </Pressable>
            <Text style={[styles.title, { color: palette.onSurface, flex: 1 }]}>
              {shareMode === "post_notes" ? "Post Notes to Chat" : "Share Meeting Invite"}
            </Text>
            <View style={{ width: 28 }} />
          </View>

          <View style={styles.shareModalContent}>
            {shareMode === "invite" && (
              <View
                style={[
                  styles.shareLinkCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Text style={[styles.shareLinkUrl, { color: palette.onSurface }]} numberOfLines={1}>
                  {meetUrl}
                </Text>
                <View style={styles.shareQuickRow}>
                  <Pressable
                    onPress={handleCopyMeetLink}
                    style={[styles.shareQuickBtn, { backgroundColor: palette.primary }]}
                  >
                    <Ionicons
                      name={copiedLink ? "checkmark" : "copy-outline"}
                      size={14}
                      color={palette.onPrimary}
                    />
                    <Text style={[styles.shareQuickText, { color: palette.onPrimary }]}>
                      {copiedLink ? "Link Copied" : "Copy Link"}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={handleCopyRoomCode}
                    style={[styles.shareQuickBtn, { backgroundColor: palette.surfaceContainerHigh }]}
                  >
                    <Ionicons
                      name={copiedCode ? "checkmark" : "key-outline"}
                      size={14}
                      color={palette.primary}
                    />
                    <Text style={[styles.shareQuickText, { color: palette.onSurface }]}>
                      {copiedCode ? "Copied" : call.roomCode}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleNativeShare()}
                    style={[styles.shareQuickBtn, { backgroundColor: palette.surfaceContainerHigh }]}
                  >
                    <Ionicons name="share-outline" size={14} color={palette.primary} />
                    <Text style={[styles.shareQuickText, { color: palette.onSurface }]}>Share</Text>
                  </Pressable>
                </View>
              </View>
            )}

            {/* Live TextInput Search */}
            <View
              style={[
                styles.shareSearchBox,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <Ionicons name="search" size={16} color={palette.onSurfaceVariant} />
              <TextInput
                value={shareSearch}
                onChangeText={setShareSearch}
                placeholder="Search all chats & groups..."
                placeholderTextColor={palette.onSurfaceVariant}
                autoCapitalize="none"
                style={[styles.shareSearchInput, { color: palette.onSurface }]}
              />
              {Boolean(shareSearch) && (
                <Pressable onPress={() => setShareSearch("")}>
                  <Ionicons name="close-circle" size={16} color={palette.onSurfaceVariant} />
                </Pressable>
              )}
            </View>

            {loadingShareConvs ? (
              <ActivityIndicator style={{ marginTop: 28 }} color={palette.primary} />
            ) : (
              <ScrollView contentContainerStyle={{ gap: 8, paddingBottom: 24 }}>
                {!shareSearch.trim() ? (
                  <Text style={[styles.emptySearchText, { color: palette.onSurfaceVariant }]}>
                    Type a chat or group name to find recipients.
                  </Text>
                ) : filteredShareConversations.length === 0 ? (
                  <Text style={[styles.emptySearchText, { color: palette.onSurfaceVariant }]}>
                    No matching chats or groups found.
                  </Text>
                ) : (
                  filteredShareConversations.map((conv) => {
                    const convName = getConversationDisplayName(conv);
                    const peer =
                      conv.type === "direct"
                        ? conv.participants.find((p) => p.userId !== currentUserId) ||
                          conv.participants[0]
                        : null;
                    const alreadySent = Boolean(sentConvIds[conv.id]);
                    return (
                      <View
                        key={conv.id}
                        style={[
                          styles.shareConvRow,
                          {
                            backgroundColor: palette.surfaceContainerLow,
                            borderColor: palette.outlineVariant,
                          },
                        ]}
                      >
                        <CharacterAvatar
                          name={convName}
                          userId={peer?.userId || conv.id}
                          avatarUrl={peer?.avatarUrl}
                          isGroup={conv.type === "group"}
                          online={Boolean(peer?.online)}
                          size={38}
                          themeMode={palette.mode}
                        />
                        <View style={{ flex: 1 }}>
                          <Text
                            style={[styles.shareConvName, { color: palette.onSurface }]}
                            numberOfLines={1}
                          >
                            {convName}
                          </Text>
                          <Text style={[styles.subtitle, { color: palette.onSurfaceVariant }]}>
                            {conv.type === "group"
                              ? `Group · ${conv.participants.length} members`
                              : "Direct chat"}
                          </Text>
                        </View>
                        <Pressable
                          onPress={() => void handleSendToConversation(conv.id)}
                          disabled={alreadySent}
                          style={[
                            styles.shareSendBtn,
                            {
                              backgroundColor: alreadySent
                                ? palette.surfaceContainerHigh
                                : palette.primary,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.shareSendText,
                              {
                                color: alreadySent ? palette.success : palette.onPrimary,
                              },
                            ]}
                          >
                            {alreadySent
                              ? "Sent"
                              : shareMode === "post_notes"
                                ? "Post"
                                : "Invite"}
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })
                )}
              </ScrollView>
            )}
          </View>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

interface IncomingCallModalProps {
  call: ActiveCallDTO | null;
  palette: StitchPalette;
  onAccept: (call: ActiveCallDTO) => void;
  onDecline: (call: ActiveCallDTO) => void;
}

export function IncomingCallModal({
  call,
  palette,
  onAccept,
  onDecline,
}: IncomingCallModalProps) {
  if (!call) return null;

  const isProInvite = call.callCategory === "professional" || call.isGroup;

  return (
    <Modal visible={Boolean(call)} animationType="fade" transparent>
      <View style={styles.incomingBackdrop}>
        <View
          style={[
            styles.incomingCard,
            {
              backgroundColor: palette.surfaceContainerHigh,
              borderColor: isProInvite ? palette.tertiary : palette.outlineVariant,
            },
          ]}
        >
          <View
            style={[
              styles.catBadge,
              {
                backgroundColor: isProInvite
                  ? palette.tertiaryContainer
                  : palette.primaryContainer,
              },
            ]}
          >
            <Ionicons
              name={
                isProInvite
                  ? "briefcase"
                  : call.mode === "video"
                    ? "videocam"
                    : "call"
              }
              size={12}
              color={isProInvite ? palette.tertiary : palette.primary}
            />
            <Text
              style={[
                styles.catBadgeText,
                {
                  color: isProInvite ? palette.tertiary : palette.primary,
                },
              ]}
            >
              {isProInvite
                ? "PRO MEETING INVITE"
                : call.mode === "video"
                  ? "DIRECT VIDEO CALL"
                  : "DIRECT VOICE CALL"}
            </Text>
          </View>

          <CharacterAvatar
            name={call.hostName}
            userId={call.hostId}
            size={80}
            online
            themeMode={palette.mode}
          />

          <Text style={[styles.incomingTitle, { color: palette.onSurface }]}>{call.title}</Text>

          {isProInvite ? (
            <>
              <View
                style={[
                  styles.incomingMetaBox,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Text style={[styles.incomingMetaText, { color: palette.onSurface }]}>
                  Host: {call.hostName} · Room {call.roomCode}
                </Text>
                <Text style={[styles.incomingSub, { color: palette.onSurfaceVariant }]}>
                  {call.mode === "video" ? "Video Meeting" : "Audio Meeting"} ·{" "}
                  {call.participants.length} participant
                  {call.participants.length === 1 ? "" : "s"} in room
                </Text>
              </View>
              {Boolean(call.agenda) && (
                <View
                  style={[
                    styles.incomingAgendaBox,
                    {
                      backgroundColor: palette.primaryContainer,
                      borderColor: palette.primary,
                    },
                  ]}
                >
                  <Text style={[styles.incomingAgendaLabel, { color: palette.primary }]}>
                    AGENDA
                  </Text>
                  <Text style={[styles.incomingAgenda, { color: palette.onPrimaryContainer }]}>
                    {call.agenda}
                  </Text>
                </View>
              )}
            </>
          ) : (
            <Text style={[styles.incomingSub, { color: palette.onSurfaceVariant }]}>
              {call.hostName} is calling you directly...
            </Text>
          )}

          <View style={styles.incomingBtns}>
            <Pressable
              onPress={() => onDecline(call)}
              style={[styles.incomingAction, { backgroundColor: palette.error }]}
            >
              <Ionicons
                name="call"
                size={20}
                color={palette.onError}
                style={{ transform: [{ rotate: "135deg" }] }}
              />
              <Text style={[styles.incomingActionText, { color: palette.onError }]}>Decline</Text>
            </Pressable>

            <Pressable
              onPress={() => onAccept(call)}
              style={[styles.incomingAction, { backgroundColor: palette.success }]}
            >
              <Ionicons
                name={call.mode === "video" ? "videocam" : "call"}
                size={20}
                color={palette.onSuccess}
              />
              <Text style={[styles.incomingActionText, { color: palette.onSuccess }]}>
                {isProInvite ? "Join Meet" : "Accept"}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  directTopBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  directPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  directPillText: { fontSize: 12, fontWeight: "700" },
  directStageCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 12,
  },
  avatarPulseWrap: {
    width: 132,
    height: 132,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarPulseHalo: {
    position: "absolute",
    width: 120,
    height: 120,
    borderRadius: 60,
  },
  directName: { fontSize: 24, fontWeight: "800", textAlign: "center", marginTop: 4 },
  directStatus: { fontSize: 14, fontWeight: "500" },
  directUpgradeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "transparent",
    paddingHorizontal: 18,
    paddingVertical: 11,
  },
  directUpgradeText: { fontSize: 14, fontWeight: "700" },
  directDock: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 18,
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderTopWidth: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  iconBtn: { padding: 6 },
  shareHeaderBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  headerCenter: { flex: 1, alignItems: "center", gap: 3 },
  badgesRow: { flexDirection: "row", gap: 6 },
  catBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  catBadgeText: { fontSize: 10, fontWeight: "800", letterSpacing: 0.4 },
  title: { fontSize: 16, fontWeight: "800" },
  roomMetaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  roomCodePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  roomCodeText: { fontSize: 11, fontWeight: "700" },
  subtitle: { fontSize: 11 },
  body: { padding: 16, gap: 14 },
  agendaCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 5,
  },
  agendaHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  agendaLabel: { fontSize: 11, fontWeight: "800", flex: 1, letterSpacing: 0.5 },
  agendaHostText: { fontSize: 11, fontWeight: "600" },
  agendaText: { fontSize: 13, fontWeight: "600", lineHeight: 19 },
  browserBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  browserBtnText: { fontSize: 12, fontWeight: "700", flexShrink: 1 },
  joinNowBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    paddingVertical: 13,
  },
  joinNowText: { fontSize: 14, fontWeight: "700" },
  sectionLabel: { fontSize: 12, fontWeight: "700" },
  participantsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  participantTile: {
    width: "48%",
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    alignItems: "center",
    gap: 6,
  },
  partName: { fontSize: 13, fontWeight: "700" },
  partIcons: { flexDirection: "row", gap: 10 },
  kickChip: {
    marginTop: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  kickText: { fontSize: 11, fontWeight: "700" },
  hostCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  hostRow: { flexDirection: "row", gap: 10 },
  hostBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 12,
    paddingVertical: 10,
  },
  hostBtnText: { fontSize: 13, fontWeight: "700" },
  notesCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  notesHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  notesHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  notesTitle: { fontSize: 13, fontWeight: "700" },
  notesBody: { gap: 10 },
  notesInput: {
    minHeight: 96,
    maxHeight: 180,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    textAlignVertical: "top",
  },
  notesActions: { flexDirection: "row", gap: 10 },
  notesBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 12,
    paddingVertical: 10,
  },
  notesBtnText: { fontSize: 13, fontWeight: "700" },
  reactBar: {
    flexDirection: "row",
    justifyContent: "space-around",
  },
  reactPill: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  dock: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderTopWidth: 1,
  },
  dockBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  hangupBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 24,
    paddingHorizontal: 18,
    height: 48,
  },
  hangupText: { fontSize: 14, fontWeight: "700" },
  shareModalContent: {
    flex: 1,
    padding: 16,
    gap: 12,
  },
  shareLinkCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  shareLinkUrl: { fontSize: 12, fontWeight: "600" },
  shareQuickRow: { flexDirection: "row", gap: 8 },
  shareQuickBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 8,
  },
  shareQuickText: { fontSize: 11, fontWeight: "700" },
  shareSearchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  shareSearchInput: { flex: 1, fontSize: 14, paddingVertical: 0 },
  emptySearchText: { textAlign: "center", marginTop: 28, fontSize: 13 },
  shareConvRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 14,
    borderWidth: 1,
    padding: 10,
  },
  shareConvName: { fontSize: 14, fontWeight: "700" },
  shareSendBtn: {
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  shareSendText: { fontSize: 12, fontWeight: "700" },
  incomingBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.68)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  incomingCard: {
    width: "100%",
    maxWidth: 350,
    borderRadius: 26,
    borderWidth: 1,
    padding: 22,
    alignItems: "center",
    gap: 10,
  },
  incomingTitle: { fontSize: 20, fontWeight: "800", textAlign: "center", marginTop: 4 },
  incomingSub: { fontSize: 13, textAlign: "center" },
  incomingMetaBox: {
    width: "100%",
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    alignItems: "center",
    gap: 2,
  },
  incomingMetaText: { fontSize: 12, fontWeight: "700", textAlign: "center" },
  incomingAgendaBox: {
    width: "100%",
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 2,
  },
  incomingAgendaLabel: { fontSize: 10, fontWeight: "800", letterSpacing: 0.5 },
  incomingAgenda: { fontSize: 12, fontWeight: "600", textAlign: "left" },
  incomingBtns: { flexDirection: "row", gap: 12, marginTop: 10, width: "100%" },
  incomingAction: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 16,
    paddingVertical: 13,
  },
  incomingActionText: { fontSize: 14, fontWeight: "700" },
});
