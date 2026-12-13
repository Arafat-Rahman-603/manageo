import React, { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Clipboard,
  FlatList,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as SecureStore from "expo-secure-store";
import { Ionicons } from "@expo/vector-icons";
import { useStitchTheme } from "../theme/stitch";
import {
  computeOfflineSafetyNumber,
  decryptOfflineMobilePacket,
  encryptOfflineMobilePacket,
  pruneMobileOfflineMessages,
  type OfflineMobileBurnPolicy,
} from "../utils/offlineCrypto";

const OFFLINE_STORAGE_KEY = "manageo_offline_chat_rooms_v1";

interface OfflineMobileMessage {
  id: string;
  senderName: string;
  text: string;
  packet?: string;
  seq: number;
  createdAt: number;
  isMine: boolean;
}

interface OfflineMobileRoom {
  id: string;
  name: string;
  roomCode: string;
  passphrase: string;
  alias: string;
  burnPolicy: OfflineMobileBurnPolicy;
  outSeq: number;
  maxInSeq: number;
  messages: OfflineMobileMessage[];
}

interface OfflineChatScreenProps {
  onBack: () => void;
}

export function OfflineChatScreen({ onBack }: OfflineChatScreenProps) {
  const { palette } = useStitchTheme();
  const [rooms, setRooms] = useState<OfflineMobileRoom[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  // New / Join Room draft
  const [roomName, setRoomName] = useState("Local Offline Chat");
  const [roomCode, setRoomCode] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [alias, setAlias] = useState("My Phone");
  const [burnPolicy, setBurnPolicy] = useState<OfflineMobileBurnPolicy>("24h");

  // Compose & Import Peer Packet
  const [draftText, setDraftText] = useState("");
  const [smsPhone, setSmsPhone] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [incomingPacket, setIncomingPacket] = useState("");
  const [lastPacket, setLastPacket] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void SecureStore.getItemAsync(OFFLINE_STORAGE_KEY)
      .then((raw) => {
        if (!active || !raw) return;
        const parsed = JSON.parse(raw) as OfflineMobileRoom[];
        if (Array.isArray(parsed)) {
          const cleaned = parsed.map((r) => ({
            ...r,
            messages: pruneMobileOfflineMessages(r.messages || [], r.burnPolicy),
          }));
          setRooms(cleaned);
          if (cleaned[0]) setActiveRoomId(cleaned[0].id);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const persistRooms = (next: OfflineMobileRoom[]) => {
    setRooms(next);
    void SecureStore.setItemAsync(OFFLINE_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
  };

  const activeRoom = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) || null,
    [rooms, activeRoomId]
  );

  const safetyNumber = useMemo(() => {
    if (!activeRoom) return null;
    try {
      return computeOfflineSafetyNumber(activeRoom.roomCode, activeRoom.passphrase);
    } catch {
      return null;
    }
  }, [activeRoom]);

  const handleCreateOrJoinRoom = () => {
    const cleanCode =
      roomCode.trim().toUpperCase() ||
      `OFF-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    if (passphrase.trim().length < 4) {
      Alert.alert("Passphrase Required", "Enter a shared passphrase (min 4 characters).");
      return;
    }
    const created: OfflineMobileRoom = {
      id: `${cleanCode}_${Date.now()}`,
      name: roomName.trim() || `Room ${cleanCode}`,
      roomCode: cleanCode,
      passphrase: passphrase.trim(),
      alias: alias.trim() || "My Phone",
      burnPolicy,
      outSeq: 0,
      maxInSeq: 0,
      messages: [],
    };
    persistRooms([created, ...rooms]);
    setActiveRoomId(created.id);
    setCreateOpen(false);
    setRoomCode("");
    setPassphrase("");
    setLastPacket(null);
  };

  const handleSendOfflineMessage = async () => {
    if (!activeRoom || !draftText.trim()) return;
    try {
      const nextSeq = activeRoom.outSeq + 1;
      const packet = encryptOfflineMobilePacket({
        roomCode: activeRoom.roomCode,
        passphrase: activeRoom.passphrase,
        senderName: activeRoom.alias,
        seq: nextSeq,
        text: draftText.trim(),
      });
      const msg: OfflineMobileMessage = {
        id: `out_${nextSeq}_${Date.now()}`,
        senderName: activeRoom.alias,
        text: draftText.trim(),
        packet,
        seq: nextSeq,
        createdAt: Date.now(),
        isMine: true,
      };
      const updated = rooms.map((r) =>
        r.id === activeRoom.id
          ? {
              ...r,
              outSeq: nextSeq,
              messages: pruneMobileOfflineMessages([...r.messages, msg], r.burnPolicy),
            }
          : r
      );
      persistRooms(updated);
      setDraftText("");
      setLastPacket(packet);
    } catch (err) {
      Alert.alert("Encrypt Error", err instanceof Error ? err.message : "Could not encrypt");
    }
  };

  const handleImportPeerPacket = () => {
    if (!activeRoom || !incomingPacket.trim()) return;
    try {
      const dec = decryptOfflineMobilePacket({
        packet: incomingPacket.trim(),
        expectedRoomCode: activeRoom.roomCode,
        passphrase: activeRoom.passphrase,
        minExpectedSeq: activeRoom.maxInSeq,
      });
      const msg: OfflineMobileMessage = {
        id: `in_${dec.seq}_${Date.now()}`,
        senderName: dec.senderName,
        text: dec.text,
        seq: dec.seq,
        createdAt: dec.sentAt,
        isMine: false,
      };
      const updated = rooms.map((r) =>
        r.id === activeRoom.id
          ? {
              ...r,
              maxInSeq: dec.seq,
              messages: pruneMobileOfflineMessages([...r.messages, msg], r.burnPolicy),
            }
          : r
      );
      persistRooms(updated);
      setIncomingPacket("");
      setImportOpen(false);
    } catch (err) {
      Alert.alert(
        "Verification Failed",
        err instanceof Error ? err.message : "Could not verify encrypted offline packet"
      );
    }
  };

  const handleSharePacket = async (pkt: string) => {
    try {
      await Share.share({
        title: `Manageo Offline Encrypted Packet (${activeRoom?.roomCode || ""})`,
        message: pkt,
      });
    } catch {
      if (typeof Clipboard?.setString === "function") {
        Clipboard.setString(pkt);
        Alert.alert("Copied", "Encrypted packet copied to clipboard.");
      }
    }
  };

  const handleSendViaOfflineSms = async (pkt: string) => {
    const cleanPhone = smsPhone.replace(/[^\d+*#]/g, "");
    const url = `sms:${cleanPhone}?body=${encodeURIComponent(pkt)}`;
    try {
      await Linking.openURL(url);
    } catch {
      await handleSharePacket(pkt);
    }
  };

  const handlePanicWipe = () => {
    Alert.alert(
      "Burn All Offline Chats?",
      "This permanently erases all local offline rooms and encrypted history on this phone. Online Manageo chats are NOT affected.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Burn All",
          style: "destructive",
          onPress: () => {
            setRooms([]);
            setActiveRoomId(null);
            setLastPacket(null);
            void SecureStore.deleteItemAsync(OFFLINE_STORAGE_KEY).catch(() => {});
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: palette.background }]}
      edges={["top", "bottom"]}
    >
      {/* Header */}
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
          onPress={activeRoom ? () => setActiveRoomId(null) : onBack}
          style={[styles.iconBtn, { backgroundColor: palette.surfaceContainer }]}
          accessibilityLabel="Back"
        >
          <Ionicons name="arrow-back" size={20} color={palette.onSurface} />
        </Pressable>

        <View style={styles.headerCenter}>
          <Text style={[styles.headerTitle, { color: palette.onSurface }]} numberOfLines={1}>
            {activeRoom ? activeRoom.name : "Offline Encrypted Chat"}
          </Text>
          <Text style={[styles.headerSub, { color: palette.onSurfaceVariant }]} numberOfLines={1}>
            {activeRoom && safetyNumber
              ? `Room ${activeRoom.roomCode} · Safety ${safetyNumber}`
              : "Isolated from online chats · Zero Internet E2EE"}
          </Text>
        </View>

        <Pressable
          onPress={handlePanicWipe}
          style={[styles.iconBtn, { backgroundColor: palette.errorContainer }]}
          accessibilityLabel="Panic wipe offline data"
        >
          <Ionicons name="flame-outline" size={19} color={palette.error} />
        </Pressable>
      </View>

      {!activeRoom ? (
        <ScrollView contentContainerStyle={styles.body}>
          <View
            style={[
              styles.heroCard,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={[styles.badge, { backgroundColor: palette.primaryContainer }]}>
              <Ionicons name="shield-checkmark" size={15} color={palette.primary} />
              <Text style={[styles.badgeText, { color: palette.onPrimaryContainer }]}>
                HARDWARE KEYSTORE ISOLATED · NO SERVER
              </Text>
            </View>
            <Text style={[styles.heroTitle, { color: palette.onSurface }]}>
              Separate End-to-End Encrypted Offline Messaging
            </Text>
            <Text style={[styles.heroDesc, { color: palette.onSurfaceVariant }]}>
              Messages never touch Manageo servers or online chats. Share encrypted MOE1 packets over Bluetooth, Nearby Share, Wi-Fi Direct, or local transfer even without internet.
            </Text>
            <Pressable
              onPress={() => setCreateOpen(true)}
              style={[styles.primaryBtn, { backgroundColor: palette.primary }]}
            >
              <Ionicons name="add-circle-outline" size={18} color={palette.onPrimary} />
              <Text style={[styles.primaryBtnText, { color: palette.onPrimary }]}>
                Create or Join Offline Room
              </Text>
            </Pressable>
          </View>

          {rooms.map((r) => (
            <Pressable
              key={r.id}
              onPress={() => {
                setActiveRoomId(r.id);
                setLastPacket(null);
              }}
              style={[
                styles.roomCard,
                {
                  backgroundColor: palette.surfaceContainerLow,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <View style={styles.flex}>
                <Text style={[styles.roomTitle, { color: palette.onSurface }]}>{r.name}</Text>
                <Text style={[styles.roomSub, { color: palette.onSurfaceVariant }]}>
                  Code: {r.roomCode} · {r.messages.length} encrypted messages
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={palette.onSurfaceVariant} />
            </Pressable>
          ))}
        </ScrollView>
      ) : (
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          {/* Room Quick Actions */}
          <View
            style={[
              styles.actionStrip,
              {
                backgroundColor: palette.surfaceContainer,
                borderBottomColor: palette.outlineVariant,
              },
            ]}
          >
            <Pressable
              onPress={() => setImportOpen(true)}
              style={[styles.stripBtn, { backgroundColor: palette.primaryContainer }]}
            >
              <Ionicons name="download-outline" size={15} color={palette.primary} />
              <Text style={[styles.stripBtnText, { color: palette.onPrimaryContainer }]}>
                Receive / Decrypt Packet
              </Text>
            </Pressable>
            {lastPacket && (
              <>
                <Pressable
                  onPress={() => void handleSendViaOfflineSms(lastPacket)}
                  style={[styles.stripBtn, { backgroundColor: palette.primary }]}
                >
                  <Ionicons name="chatbox-ellipses-outline" size={15} color={palette.onPrimary} />
                  <Text style={[styles.stripBtnText, { color: palette.onPrimary }]}>
                    Send Offline SMS (Unlimited)
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleSharePacket(lastPacket)}
                  style={[styles.stripBtn, { backgroundColor: palette.surfaceContainerHigh }]}
                >
                  <Ionicons name="share-social-outline" size={15} color={palette.onSurface} />
                  <Text style={[styles.stripBtnText, { color: palette.onSurface }]}>
                    Nearby / Share
                  </Text>
                </Pressable>
              </>
            )}
          </View>
          <View
            style={[
              styles.smsPhoneBar,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderBottomColor: palette.outlineVariant,
              },
            ]}
          >
            <Ionicons name="call-outline" size={14} color={palette.onSurfaceVariant} />
            <TextInput
              value={smsPhone}
              onChangeText={setSmsPhone}
              placeholder="Optional recipient phone for 1-tap Offline SMS..."
              placeholderTextColor={palette.onSurfaceVariant}
              keyboardType="phone-pad"
              style={[styles.smsPhoneInput, { color: palette.onSurface }]}
            />
          </View>

          <FlatList
            data={activeRoom.messages}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.msgList}
            ListEmptyComponent={
              <Text style={[styles.emptyHint, { color: palette.onSurfaceVariant }]}>
                Send a message to generate a signed MOE1 encrypted packet, or tap Receive to decrypt a peer&apos;s packet.
              </Text>
            }
            renderItem={({ item }) => (
              <View style={[styles.bubbleWrap, item.isMine ? styles.mineWrap : styles.peerWrap]}>
                <View
                  style={[
                    styles.bubble,
                    {
                      backgroundColor: item.isMine ? palette.primary : palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                      borderWidth: item.isMine ? 0 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.bubbleSender,
                      { color: item.isMine ? palette.onPrimary : palette.primary },
                    ]}
                  >
                    {item.senderName} · #{item.seq}
                  </Text>
                  <Text
                    style={[
                      styles.bubbleText,
                      { color: item.isMine ? palette.onPrimary : palette.onSurface },
                    ]}
                  >
                    {item.text}
                  </Text>
                  {item.packet && (
                    <View style={styles.packetActionsRow}>
                      <Pressable
                        onPress={() => void handleSendViaOfflineSms(item.packet!)}
                        style={styles.packetLink}
                      >
                        <Ionicons
                          name="chatbox-ellipses-outline"
                          size={12}
                          color={palette.onPrimary}
                        />
                        <Text style={[styles.packetLinkText, { color: palette.onPrimary }]}>
                          Send via Offline SMS
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => void handleSharePacket(item.packet!)}
                        style={styles.packetLink}
                      >
                        <Ionicons
                          name="paper-plane-outline"
                          size={12}
                          color={palette.onPrimary}
                        />
                        <Text style={[styles.packetLinkText, { color: palette.onPrimary }]}>
                          Bluetooth / Nearby
                        </Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              </View>
            )}
          />

          <View
            style={[
              styles.composer,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderTopColor: palette.outlineVariant,
              },
            ]}
          >
            <TextInput
              value={draftText}
              onChangeText={setDraftText}
              placeholder="Write offline encrypted message..."
              placeholderTextColor={palette.onSurfaceVariant}
              style={[
                styles.input,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />
            <Pressable
              onPress={() => void handleSendOfflineMessage()}
              style={[styles.sendBtn, { backgroundColor: palette.primary }]}
              accessibilityLabel="Encrypt and send offline message"
            >
              <Ionicons name="lock-closed" size={18} color={palette.onPrimary} />
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      )}

      {/* Create / Join Room Modal */}
      <Modal visible={createOpen} animationType="slide" onRequestClose={() => setCreateOpen(false)}>
        <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]}>
          <View style={styles.modalHeader}>
            <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
              Create or Join Offline Room
            </Text>
            <Pressable onPress={() => setCreateOpen(false)}>
              <Ionicons name="close" size={22} color={palette.onSurface} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.modalBody}>
            <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Room Name</Text>
            <TextInput
              value={roomName}
              onChangeText={setRoomName}
              style={[
                styles.modalInput,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />
            <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>
              Room Code (share same code with peer, or leave blank to auto-generate)
            </Text>
            <TextInput
              value={roomCode}
              onChangeText={setRoomCode}
              autoCapitalize="characters"
              placeholder="e.g. OFF-7X92"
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
            <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>
              Shared Secret Passphrase (required on both devices)
            </Text>
            <TextInput
              value={passphrase}
              onChangeText={setPassphrase}
              secureTextEntry
              placeholder="Min 4 characters..."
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
            <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Your Alias</Text>
            <TextInput
              value={alias}
              onChangeText={setAlias}
              style={[
                styles.modalInput,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />
            <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Auto-Burn Timer</Text>
            <View style={styles.burnRow}>
              {(["off", "1h", "24h"] as const).map((policy) => (
                <Pressable
                  key={policy}
                  onPress={() => setBurnPolicy(policy)}
                  style={[
                    styles.burnChip,
                    {
                      backgroundColor:
                        burnPolicy === policy
                          ? palette.primaryContainer
                          : palette.surfaceContainer,
                      borderColor:
                        burnPolicy === policy ? palette.primary : palette.outlineVariant,
                    },
                  ]}
                >
                  <Text style={{ color: palette.onSurface, fontWeight: "600", fontSize: 12 }}>
                    {policy === "off" ? "Keep" : `Burn ${policy}`}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable
              onPress={handleCreateOrJoinRoom}
              style={[styles.primaryBtn, { backgroundColor: palette.primary, marginTop: 18 }]}
            >
              <Text style={[styles.primaryBtnText, { color: palette.onPrimary }]}>
                Open Encrypted Offline Room
              </Text>
            </Pressable>
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* Receive / Decrypt Peer Packet Modal */}
      <Modal visible={importOpen} animationType="slide" onRequestClose={() => setImportOpen(false)}>
        <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]}>
          <View style={styles.modalHeader}>
            <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
              Decrypt Peer Offline Packet
            </Text>
            <Pressable onPress={() => setImportOpen(false)}>
              <Ionicons name="close" size={22} color={palette.onSurface} />
            </Pressable>
          </View>
          <View style={styles.modalBody}>
            <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>
              Paste received MOE1:... encrypted packet:
            </Text>
            <TextInput
              value={incomingPacket}
              onChangeText={setIncomingPacket}
              multiline
              placeholder="MOE1:..."
              placeholderTextColor={palette.onSurfaceVariant}
              style={[
                styles.modalInput,
                {
                  minHeight: 120,
                  textAlignVertical: "top",
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />
            <Pressable
              onPress={handleImportPeerPacket}
              style={[styles.primaryBtn, { backgroundColor: palette.primary, marginTop: 14 }]}
            >
              <Text style={[styles.primaryBtnText, { color: palette.onPrimary }]}>
                Verify HMAC &amp; Decrypt Message
              </Text>
            </Pressable>
          </View>
        </SafeAreaView>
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
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  headerCenter: { flex: 1 },
  headerTitle: { fontSize: 15, fontWeight: "700" },
  headerSub: { fontSize: 11, marginTop: 2 },
  body: { padding: 16, gap: 12 },
  heroCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
    gap: 10,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  badgeText: { fontSize: 10, fontWeight: "700" },
  heroTitle: { fontSize: 17, fontWeight: "700" },
  heroDesc: { fontSize: 13, lineHeight: 19 },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 14,
  },
  primaryBtnText: { fontSize: 14, fontWeight: "700" },
  roomCard: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
  },
  roomTitle: { fontSize: 14, fontWeight: "700" },
  roomSub: { fontSize: 12, marginTop: 2 },
  actionStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  stripBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
  },
  stripBtnText: { fontSize: 12, fontWeight: "600" },
  msgList: { padding: 14, gap: 10, flexGrow: 1 },
  emptyHint: { textAlign: "center", fontSize: 13, marginTop: 32, paddingHorizontal: 20 },
  bubbleWrap: { flexDirection: "row" },
  mineWrap: { justifyContent: "flex-end" },
  peerWrap: { justifyContent: "flex-start" },
  bubble: { maxWidth: "82%", borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8 },
  bubbleSender: { fontSize: 10, fontWeight: "700", marginBottom: 3 },
  bubbleText: { fontSize: 14, lineHeight: 20 },
  packetActionsRow: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 6 },
  packetLink: { flexDirection: "row", alignItems: "center", gap: 4, opacity: 0.92 },
  packetLinkText: { fontSize: 11, fontWeight: "600", textDecorationLine: "underline" },
  smsPhoneBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  smsPhoneInput: { flex: 1, fontSize: 12, paddingVertical: 2 },
  composer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 10,
    borderTopWidth: 1,
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 9,
    fontSize: 14,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
  },
  modalTitle: { fontSize: 17, fontWeight: "700" },
  modalBody: { padding: 16, gap: 10 },
  label: { fontSize: 12, fontWeight: "600", marginTop: 6 },
  modalInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  burnRow: { flexDirection: "row", gap: 8, marginTop: 4 },
  burnChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
});
