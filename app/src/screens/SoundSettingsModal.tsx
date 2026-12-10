import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import { Ionicons } from "@expo/vector-icons";
import { CharacterAvatar } from "../components/CharacterAvatar";
import {
  deleteCustomRingtone,
  getBlocks,
  unblockUser,
  updatePreferences,
  uploadCustomRingtone,
} from "../services/api";
import type { StitchPalette, ThemeMode } from "../theme/stitch";
import {
  RINGTONE_PRESETS,
  type CommRingtonePreset,
  type CommSettingsDTO,
  type CommUserSummary,
} from "../types/comm";
import { mobileRingtone } from "../utils/ringtoneAudio";

interface SoundSettingsModalProps {
  visible: boolean;
  settings: CommSettingsDTO;
  themeMode: ThemeMode;
  palette: StitchPalette;
  onToggleTheme: () => void;
  onClose: () => void;
  onSettingsUpdated: (next: CommSettingsDTO) => void;
  onLogout: () => void;
}

const VOLUME_STEPS = [0, 0.25, 0.5, 0.8, 1];

export function SoundSettingsModal({
  visible,
  settings,
  themeMode,
  palette,
  onToggleTheme,
  onClose,
  onSettingsUpdated,
  onLogout,
}: SoundSettingsModalProps) {
  const [busy, setBusy] = useState(false);
  const [blockedUsers, setBlockedUsers] = useState<CommUserSummary[]>([]);
  const [loadingBlocks, setLoadingBlocks] = useState(false);
  const [blockedSearch, setBlockedSearch] = useState("");

  const filteredBlockedUsers = useMemo(() => {
    const q = blockedSearch.trim().toLowerCase();
    if (!q) return blockedUsers;
    return blockedUsers.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q)
    );
  }, [blockedUsers, blockedSearch]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoadingBlocks(true);
    void getBlocks()
      .then((list) => {
        if (active) setBlockedUsers(list);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingBlocks(false);
      });
    return () => {
      active = false;
      void mobileRingtone.stop();
    };
  }, [visible]);

  const handleSelectPreset = async (preset: CommRingtonePreset) => {
    setBusy(true);
    try {
      const res = await updatePreferences({ ringtone: preset });
      onSettingsUpdated(res.commSettings);
      if (preset !== "silent") {
        void mobileRingtone.playPreview(
          preset,
          res.commSettings.ringtoneVolume,
          res.commSettings.customRingtoneUrl
        );
      } else {
        void mobileRingtone.stop();
      }
    } catch (err) {
      Alert.alert("Settings Error", err instanceof Error ? err.message : "Failed to save preset");
    } finally {
      setBusy(false);
    }
  };

  const handleSetVolume = async (vol: number) => {
    setBusy(true);
    try {
      const res = await updatePreferences({ ringtoneVolume: vol });
      onSettingsUpdated(res.commSettings);
      void mobileRingtone.playPreview(
        res.commSettings.ringtone,
        vol,
        res.commSettings.customRingtoneUrl
      );
    } catch (err) {
      Alert.alert("Volume Error", err instanceof Error ? err.message : "Failed to save volume");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleChime = async (muteMessageChime: boolean) => {
    setBusy(true);
    try {
      const res = await updatePreferences({ muteMessageChime });
      onSettingsUpdated(res.commSettings);
    } catch (err) {
      Alert.alert("Settings Error", err instanceof Error ? err.message : "Failed to update chime");
    } finally {
      setBusy(false);
    }
  };

  const handlePickCustomRingtone = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["audio/*"],
        copyToCacheDirectory: true,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      setBusy(true);
      const res = await uploadCustomRingtone(
        asset.uri,
        asset.name || "custom-ringtone.mp3",
        asset.mimeType || "audio/mpeg"
      );
      onSettingsUpdated(res.commSettings);
      void mobileRingtone.playPreview(
        "custom",
        res.commSettings.ringtoneVolume,
        res.commSettings.customRingtoneUrl
      );
    } catch (err) {
      Alert.alert(
        "Upload Failed",
        err instanceof Error ? err.message : "Could not upload custom ringtone."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCustomRingtone = async () => {
    setBusy(true);
    try {
      await mobileRingtone.stop();
      const res = await deleteCustomRingtone();
      onSettingsUpdated(res.commSettings);
    } catch (err) {
      Alert.alert(
        "Remove Failed",
        err instanceof Error ? err.message : "Could not remove custom ringtone."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleUnblock = async (userId: string) => {
    setBusy(true);
    try {
      await unblockUser(userId);
      setBlockedUsers((prev) => prev.filter((u) => u.id !== userId));
    } catch (err) {
      Alert.alert("Unblock Failed", err instanceof Error ? err.message : "Could not unblock user");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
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
          <Pressable onPress={onClose} style={styles.iconBtn}>
            <Ionicons name="close" size={22} color={palette.onSurface} />
          </Pressable>
          <Text style={[styles.headerTitle, { color: palette.onSurface }]}>
            Sound, Ringtones & Privacy
          </Text>
          {busy ? <ActivityIndicator size="small" color={palette.primary} /> : <View style={{ width: 24 }} />}
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          {/* Appearance */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={styles.rowBetween}>
              <View style={styles.rowLeft}>
                <Ionicons
                  name={themeMode === "dark" ? "moon" : "sunny"}
                  size={18}
                  color={palette.primary}
                />
                <View>
                  <Text style={[styles.cardTitle, { color: palette.onSurface }]}>
                    Stitch Dark Mode
                  </Text>
                  <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                    Switch between Stitch Dark and Light palettes
                  </Text>
                </View>
              </View>
              <Switch
                value={themeMode === "dark"}
                onValueChange={onToggleTheme}
                trackColor={{ false: palette.outlineVariant, true: palette.primary }}
              />
            </View>
          </View>

          {/* Ringtone Presets */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={styles.sectionTitleRow}>
              <Ionicons name="musical-notes" size={18} color={palette.primary} />
              <Text style={[styles.cardTitle, { color: palette.onSurface }]}>
                Call Ringtone Presets
              </Text>
            </View>

            {RINGTONE_PRESETS.map((preset) => {
              const selected = settings.ringtone === preset.id;
              return (
                <Pressable
                  key={preset.id}
                  onPress={() => void handleSelectPreset(preset.id)}
                  style={[
                    styles.presetRow,
                    {
                      backgroundColor: selected
                        ? palette.primaryContainer
                        : palette.surfaceContainer,
                      borderColor: selected ? palette.primary : palette.outlineVariant,
                    },
                  ]}
                >
                  <View style={styles.presetTextCol}>
                    <Text
                      style={[
                        styles.presetLabel,
                        { color: selected ? palette.onPrimaryContainer : palette.onSurface },
                      ]}
                    >
                      {preset.label}
                    </Text>
                    <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                      {preset.description}
                    </Text>
                  </View>
                  <View style={styles.presetActions}>
                    {preset.id !== "silent" && (
                      <Pressable
                        onPress={() =>
                          void mobileRingtone.playPreview(preset.id, settings.ringtoneVolume)
                        }
                        style={[styles.previewBtn, { backgroundColor: palette.surfaceContainerHigh }]}
                      >
                        <Ionicons name="play" size={14} color={palette.primary} />
                      </Pressable>
                    )}
                    <Ionicons
                      name={selected ? "radio-button-on" : "radio-button-off"}
                      size={20}
                      color={selected ? palette.primary : palette.onSurfaceVariant}
                    />
                  </View>
                </Pressable>
              );
            })}

            {/* Custom Ringtone */}
            <View style={[styles.customBox, { borderTopColor: palette.outlineVariant }]}>
              <Text style={[styles.customTitle, { color: palette.onSurface }]}>
                Custom Ringtone (MP3 / WAV / M4A)
              </Text>
              {settings.customRingtoneUrl ? (
                <View
                  style={[
                    styles.presetRow,
                    {
                      backgroundColor:
                        settings.ringtone === "custom"
                          ? palette.primaryContainer
                          : palette.surfaceContainer,
                      borderColor:
                        settings.ringtone === "custom"
                          ? palette.primary
                          : palette.outlineVariant,
                    },
                  ]}
                >
                  <Pressable
                    onPress={() => void handleSelectPreset("custom")}
                    style={styles.presetTextCol}
                  >
                    <Text style={[styles.presetLabel, { color: palette.onSurface }]} numberOfLines={1}>
                      {settings.customRingtoneName || "Custom Audio"}
                    </Text>
                    <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                      Tap to activate custom ringtone
                    </Text>
                  </Pressable>
                  <View style={styles.presetActions}>
                    <Pressable
                      onPress={() =>
                        void mobileRingtone.playPreview(
                          "custom",
                          settings.ringtoneVolume,
                          settings.customRingtoneUrl
                        )
                      }
                      style={[styles.previewBtn, { backgroundColor: palette.surfaceContainerHigh }]}
                    >
                      <Ionicons name="play" size={14} color={palette.primary} />
                    </Pressable>
                    <Pressable
                      onPress={() => void handleDeleteCustomRingtone()}
                      style={[styles.previewBtn, { backgroundColor: palette.errorContainer }]}
                    >
                      <Ionicons name="trash" size={14} color={palette.error} />
                    </Pressable>
                  </View>
                </View>
              ) : null}

              <Pressable
                onPress={() => void handlePickCustomRingtone()}
                disabled={busy}
                style={[styles.uploadBtn, { backgroundColor: palette.primaryContainer }]}
              >
                <Ionicons name="cloud-upload-outline" size={18} color={palette.primary} />
                <Text style={[styles.uploadBtnText, { color: palette.onPrimaryContainer }]}>
                  {settings.customRingtoneUrl ? "Replace Custom Ringtone" : "Upload Custom Ringtone"}
                </Text>
              </Pressable>
            </View>

            {/* Volume & Chime */}
            <View style={[styles.customBox, { borderTopColor: palette.outlineVariant }]}>
              <Text style={[styles.customTitle, { color: palette.onSurface }]}>
                Ringtone Volume ({Math.round((settings.ringtoneVolume ?? 0.8) * 100)}%)
              </Text>
              <View style={styles.volRow}>
                {VOLUME_STEPS.map((step) => {
                  const active = Math.abs((settings.ringtoneVolume ?? 0.8) - step) < 0.08;
                  return (
                    <Pressable
                      key={step}
                      onPress={() => void handleSetVolume(step)}
                      style={[
                        styles.volPill,
                        {
                          backgroundColor: active
                            ? palette.primary
                            : palette.surfaceContainerHigh,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.volPillText,
                          { color: active ? palette.onPrimary : palette.onSurface },
                        ]}
                      >
                        {Math.round(step * 100)}%
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={[styles.rowBetween, { marginTop: 8 }]}>
                <View style={styles.presetTextCol}>
                  <Text style={[styles.presetLabel, { color: palette.onSurface }]}>
                    Mute Message Chime
                  </Text>
                  <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                    Silence subtle incoming message alerts
                  </Text>
                </View>
                <Switch
                  value={Boolean(settings.muteMessageChime)}
                  onValueChange={(val) => void handleToggleChime(val)}
                  trackColor={{ false: palette.outlineVariant, true: palette.primary }}
                />
              </View>
            </View>
          </View>

          {/* Blocked Users */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={styles.sectionTitleRow}>
              <Ionicons name="ban" size={18} color={palette.error} />
              <Text style={[styles.cardTitle, { color: palette.onSurface }]}>
                Blocked Users ({blockedUsers.length})
              </Text>
            </View>

            {blockedUsers.length > 0 && (
              <View
                style={[
                  styles.searchBox,
                  {
                    backgroundColor: palette.surfaceContainer,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Ionicons name="search" size={15} color={palette.onSurfaceVariant} />
                <TextInput
                  value={blockedSearch}
                  onChangeText={setBlockedSearch}
                  placeholder="Search blocked users by name or email..."
                  placeholderTextColor={palette.onSurfaceVariant}
                  autoCapitalize="none"
                  style={[styles.searchInput, { color: palette.onSurface }]}
                />
                {Boolean(blockedSearch) && (
                  <Pressable onPress={() => setBlockedSearch("")}>
                    <Ionicons name="close-circle" size={16} color={palette.onSurfaceVariant} />
                  </Pressable>
                )}
              </View>
            )}

            {loadingBlocks ? (
              <ActivityIndicator size="small" color={palette.primary} />
            ) : blockedUsers.length === 0 ? (
              <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                You haven&apos;t blocked anyone.
              </Text>
            ) : filteredBlockedUsers.length === 0 ? (
              <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                No blocked users match &ldquo;{blockedSearch.trim()}&rdquo;.
              </Text>
            ) : (
              filteredBlockedUsers.map((u) => (
                <View key={u.id} style={styles.blockedRow}>
                  <CharacterAvatar
                    name={u.name}
                    userId={u.id}
                    avatarUrl={u.avatarUrl}
                    size={36}
                    themeMode={palette.mode}
                  />
                  <View style={styles.presetTextCol}>
                    <Text style={[styles.presetLabel, { color: palette.onSurface }]}>{u.name}</Text>
                    <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                      {u.email}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => void handleUnblock(u.id)}
                    style={[styles.unblockBtn, { backgroundColor: palette.surfaceContainerHigh }]}
                  >
                    <Text style={[styles.unblockText, { color: palette.primary }]}>Unblock</Text>
                  </Pressable>
                </View>
              ))
            )}
          </View>

          {/* Sign Out */}
          <Pressable
            onPress={onLogout}
            style={[styles.logoutBtn, { backgroundColor: palette.errorContainer }]}
          >
            <Ionicons name="log-out-outline" size={18} color={palette.error} />
            <Text style={[styles.logoutText, { color: palette.error }]}>Sign Out</Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  iconBtn: { padding: 4 },
  headerTitle: { fontSize: 16, fontWeight: "700" },
  content: { padding: 16, gap: 14 },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  rowBetween: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  rowLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  sectionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cardTitle: { fontSize: 15, fontWeight: "700" },
  cardSub: { fontSize: 11, marginTop: 1 },
  presetRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  presetTextCol: { flex: 1 },
  presetLabel: { fontSize: 13, fontWeight: "700" },
  presetActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  previewBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  customBox: {
    borderTopWidth: 1,
    paddingTop: 10,
    gap: 8,
  },
  customTitle: { fontSize: 12, fontWeight: "700" },
  uploadBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 12,
    paddingVertical: 11,
  },
  uploadBtnText: { fontSize: 13, fontWeight: "700" },
  volRow: { flexDirection: "row", gap: 8 },
  volPill: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 8,
    borderRadius: 10,
  },
  volPillText: { fontSize: 12, fontWeight: "700" },
  blockedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 4,
  },
  unblockBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
  },
  unblockText: { fontSize: 12, fontWeight: "700" },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    paddingVertical: 0,
  },
  logoutBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    paddingVertical: 13,
    marginBottom: 16,
  },
  logoutText: { fontSize: 14, fontWeight: "700" },
});
