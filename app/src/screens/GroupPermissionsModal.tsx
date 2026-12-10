import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { CharacterAvatar } from "../components/CharacterAvatar";
import { getUsers, updateConversation } from "../services/api";
import type { StitchPalette } from "../theme/stitch";
import type {
  CommConversationDTO,
  CommUserSummary,
  GroupPermissionKey,
  GroupPermissionScope,
} from "../types/comm";
import {
  PERMISSION_ALLOWLIST_MAP,
  hasGroupPermission,
  normalizeGroupPermissions,
} from "../utils/format";

const PERMISSION_ITEMS: Array<{
  key: GroupPermissionKey;
  label: string;
  sub: string;
}> = [
  { key: "sendMessages", label: "Send messages", sub: "Who can post messages in this group" },
  { key: "editGroupInfo", label: "Edit group info", sub: "Who can update group name & description" },
  { key: "addMembers", label: "Add members", sub: "Who can invite new people" },
  { key: "startCalls", label: "Start calls", sub: "Who can start group audio or video calls" },
  { key: "pinMessages", label: "Pin messages", sub: "Who can pin or unpin messages" },
];

const SCOPE_OPTIONS: Array<{ scope: GroupPermissionScope; label: string }> = [
  { scope: "everyone", label: "Everyone" },
  { scope: "admins_only", label: "Admins Only" },
  { scope: "selected_members", label: "Specific" },
];

interface GroupPermissionsModalProps {
  visible: boolean;
  conversation: CommConversationDTO;
  currentUserId: string;
  palette: StitchPalette;
  onClose: () => void;
  onUpdated: (conv: CommConversationDTO) => void;
  onLeftGroup: (convId: string) => void;
}

export function GroupPermissionsModal({
  visible,
  conversation,
  currentUserId,
  palette,
  onClose,
  onUpdated,
  onLeftGroup,
}: GroupPermissionsModalProps) {
  const [busy, setBusy] = useState(false);
  const [showAddPicker, setShowAddPicker] = useState(false);
  const [addMemberSearch, setAddMemberSearch] = useState("");
  const [permSearch, setPermSearch] = useState<Record<string, string>>({});
  const [availableUsers, setAvailableUsers] = useState<CommUserSummary[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [groupNameDraft, setGroupNameDraft] = useState(conversation.name);
  const [groupDescDraft, setGroupDescDraft] = useState(conversation.description || "");

  const myEntry = conversation.participants.find((p) => p.userId === currentUserId);
  const isAdmin = myEntry?.role === "admin";

  const perms = normalizeGroupPermissions(conversation.groupPermissions);
  const canEditGroupInfo = hasGroupPermission(conversation, currentUserId, "editGroupInfo");
  const canAddMembers = hasGroupPermission(conversation, currentUserId, "addMembers");
  const nonAdminMembers = conversation.participants.filter((p) => p.role !== "admin");

  useEffect(() => {
    if (!visible) return;
    setGroupNameDraft(conversation.name);
    setGroupDescDraft(conversation.description || "");
  }, [visible, conversation.id, conversation.name, conversation.description]);

  useEffect(() => {
    if (!visible || !showAddPicker) {
      setAddMemberSearch("");
      setAvailableUsers([]);
      setLoadingUsers(false);
      return;
    }
    const q = addMemberSearch.trim();
    if (q.length < 2) {
      setAvailableUsers([]);
      setLoadingUsers(false);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      if (!active) return;
      setLoadingUsers(true);
      void getUsers(q)
        .then((list) => {
          if (!active) return;
          const memberIds = new Set(conversation.participants.map((p) => p.userId));
          setAvailableUsers(list.filter((u) => !memberIds.has(u.id)));
        })
        .catch(() => {})
        .finally(() => {
          if (active) setLoadingUsers(false);
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [visible, showAddPicker, addMemberSearch, conversation.participants]);

  const handleSaveGroupInfo = async () => {
    const trimmedName = groupNameDraft.trim();
    if (!canEditGroupInfo || busy) return;
    if (!trimmedName) {
      Alert.alert("Name Required", "Group name cannot be empty.");
      return;
    }
    setBusy(true);
    try {
      const res = await updateConversation(conversation.id, {
        name: trimmedName,
        description: groupDescDraft.trim(),
      });
      if (res.conversation) onUpdated(res.conversation);
    } catch (err) {
      Alert.alert("Update Failed", err instanceof Error ? err.message : "Could not update group info");
    } finally {
      setBusy(false);
    }
  };

  const handleSetScope = async (
    key: GroupPermissionKey,
    scope: GroupPermissionScope
  ) => {
    if (!isAdmin || busy || perms[key] === scope) return;
    setBusy(true);
    try {
      const res = await updateConversation(conversation.id, {
        groupPermissions: { [key]: scope },
      });
      if (res.conversation) onUpdated(res.conversation);
    } catch (err) {
      Alert.alert("Update Failed", err instanceof Error ? err.message : "Could not update permissions");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMemberPermission = async (
    key: GroupPermissionKey,
    memberId: string
  ) => {
    if (!isAdmin || busy) return;
    const allowlistKey = PERMISSION_ALLOWLIST_MAP[key];
    const currentList = perms[allowlistKey];
    const nextList = currentList.includes(memberId)
      ? currentList.filter((id) => id !== memberId)
      : [...currentList, memberId];

    setBusy(true);
    try {
      const res = await updateConversation(conversation.id, {
        groupPermissions: {
          [key]: "selected_members",
          [allowlistKey]: nextList,
        },
      });
      if (res.conversation) onUpdated(res.conversation);
    } catch (err) {
      Alert.alert("Update Failed", err instanceof Error ? err.message : "Could not update member permission");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRole = async (userId: string, currentRole: "admin" | "member") => {
    if (!isAdmin || busy) return;
    const nextRole = currentRole === "admin" ? "member" : "admin";
    setBusy(true);
    try {
      const res = await updateConversation(conversation.id, {
        updateMemberRole: { userId, role: nextRole },
      });
      if (res.conversation) onUpdated(res.conversation);
    } catch (err) {
      Alert.alert("Role Update Failed", err instanceof Error ? err.message : "Could not update role");
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveMember = (userId: string, name: string) => {
    if (!isAdmin || busy) return;
    Alert.alert("Remove Member", `Remove ${name} from ${conversation.name}?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          setBusy(true);
          void updateConversation(conversation.id, { removeMemberId: userId })
            .then((res) => {
              if (res.conversation) onUpdated(res.conversation);
            })
            .catch((err) => {
              Alert.alert("Error", err instanceof Error ? err.message : "Failed to remove member");
            })
            .finally(() => setBusy(false));
        },
      },
    ]);
  };

  const handleAddMember = async (userId: string) => {
    if (!canAddMembers || busy) return;
    setBusy(true);
    try {
      const res = await updateConversation(conversation.id, {
        addMemberIds: [userId],
      });
      if (res.conversation) onUpdated(res.conversation);
      setShowAddPicker(false);
    } catch (err) {
      Alert.alert("Add Failed", err instanceof Error ? err.message : "Could not add member");
    } finally {
      setBusy(false);
    }
  };

  const handleLeave = () => {
    Alert.alert("Leave Group", `Leave "${conversation.name}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Leave",
        style: "destructive",
        onPress: () => {
          setBusy(true);
          void updateConversation(conversation.id, { leaveGroup: true })
            .then(() => {
              onClose();
              onLeftGroup(conversation.id);
            })
            .catch((err) => {
              Alert.alert("Error", err instanceof Error ? err.message : "Failed to leave group");
            })
            .finally(() => setBusy(false));
        },
      },
    ]);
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
          <View style={styles.headerText}>
            <Text style={[styles.headerTitle, { color: palette.onSurface }]} numberOfLines={1}>
              {conversation.name}
            </Text>
            <Text style={[styles.headerSub, { color: palette.onSurfaceVariant }]}>
              {conversation.participants.length} participants
            </Text>
          </View>
          {busy && <ActivityIndicator size="small" color={palette.primary} />}
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          {/* Group Info Section */}
          {(canEditGroupInfo || Boolean(conversation.description)) && (
            <View
              style={[
                styles.sectionCard,
                {
                  backgroundColor: palette.surfaceContainerLow,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <View style={styles.sectionHeader}>
                <Ionicons name="information-circle" size={18} color={palette.primary} />
                <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
                  Group Info
                </Text>
              </View>

              {canEditGroupInfo ? (
                <>
                  <TextInput
                    value={groupNameDraft}
                    onChangeText={setGroupNameDraft}
                    placeholder="Group name"
                    placeholderTextColor={palette.onSurfaceVariant}
                    style={[
                      styles.infoInput,
                      {
                        backgroundColor: palette.surfaceContainer,
                        borderColor: palette.outlineVariant,
                        color: palette.onSurface,
                      },
                    ]}
                  />
                  <TextInput
                    value={groupDescDraft}
                    onChangeText={setGroupDescDraft}
                    placeholder="Group description (optional)"
                    placeholderTextColor={palette.onSurfaceVariant}
                    multiline
                    style={[
                      styles.infoInput,
                      styles.infoDescInput,
                      {
                        backgroundColor: palette.surfaceContainer,
                        borderColor: palette.outlineVariant,
                        color: palette.onSurface,
                      },
                    ]}
                  />
                  <Pressable
                    onPress={() => void handleSaveGroupInfo()}
                    disabled={busy}
                    style={[styles.saveInfoBtn, { backgroundColor: palette.primary }]}
                  >
                    <Text style={[styles.saveInfoBtnText, { color: palette.onPrimary }]}>
                      Save Group Info
                    </Text>
                  </Pressable>
                </>
              ) : (
                <Text style={[styles.readOnlyHint, { color: palette.onSurfaceVariant }]}>
                  {conversation.description}
                </Text>
              )}
            </View>
          )}

          {/* Group Governance Permissions */}
          <View
            style={[
              styles.sectionCard,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={styles.sectionHeader}>
              <Ionicons name="shield-checkmark" size={18} color={palette.primary} />
              <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
                Group Permissions
              </Text>
            </View>
            {!isAdmin && (
              <Text style={[styles.readOnlyHint, { color: palette.onSurfaceVariant }]}>
                Only group admins can modify permission scopes.
              </Text>
            )}

            {PERMISSION_ITEMS.map((item) => {
              const activeScope = perms[item.key];
              const allowlistKey = PERMISSION_ALLOWLIST_MAP[item.key];
              const allowedIds = perms[allowlistKey];
              return (
                <View
                  key={item.key}
                  style={[styles.permBlock, { borderTopColor: palette.outlineVariant }]}
                >
                  <View style={styles.permTextCol}>
                    <Text style={[styles.permLabel, { color: palette.onSurface }]}>
                      {item.label}
                    </Text>
                    <Text style={[styles.permSub, { color: palette.onSurfaceVariant }]}>
                      {item.sub}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.segmentedRow,
                      {
                        backgroundColor: palette.surfaceContainer,
                        borderColor: palette.outlineVariant,
                      },
                    ]}
                  >
                    {SCOPE_OPTIONS.map((opt) => {
                      const active = activeScope === opt.scope;
                      return (
                        <Pressable
                          key={opt.scope}
                          onPress={() => void handleSetScope(item.key, opt.scope)}
                          disabled={!isAdmin || busy}
                          style={[
                            styles.segmentPill,
                            active && { backgroundColor: palette.primary },
                          ]}
                        >
                          <Text
                            style={[
                              styles.segmentText,
                              {
                                color: active ? palette.onPrimary : palette.onSurfaceVariant,
                              },
                            ]}
                            numberOfLines={1}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  {activeScope === "selected_members" && (
                    <View
                      style={[
                        styles.allowlistBox,
                        {
                          backgroundColor: palette.surfaceContainer,
                          borderColor: palette.outlineVariant,
                        },
                      ]}
                    >
                      <Text style={[styles.allowlistHint, { color: palette.onSurfaceVariant }]}>
                        Admins always allowed · {allowedIds.length} specific member
                        {allowedIds.length === 1 ? "" : "s"} selected
                      </Text>
                      {nonAdminMembers.length > 0 && (
                        <TextInput
                          value={permSearch[item.key] || ""}
                          onChangeText={(txt) =>
                            setPermSearch((prev) => ({ ...prev, [item.key]: txt }))
                          }
                          placeholder="Filter members by name or email..."
                          placeholderTextColor={palette.onSurfaceVariant}
                          style={[
                            styles.infoInput,
                            {
                              backgroundColor: palette.surfaceContainerHigh,
                              borderColor: palette.outlineVariant,
                              color: palette.onSurface,
                              paddingVertical: 6,
                              fontSize: 12,
                            },
                          ]}
                        />
                      )}
                      {nonAdminMembers.length === 0 ? (
                        <Text style={[styles.allowlistHint, { color: palette.onSurfaceVariant }]}>
                          No non-admin members in this group yet.
                        </Text>
                      ) : (
                        <View style={styles.memberChipsWrap}>
                          {nonAdminMembers
                            .filter((m) => {
                              const pq = (permSearch[item.key] || "").trim().toLowerCase();
                              if (!pq) return true;
                              return (
                                m.name.toLowerCase().includes(pq) ||
                                m.email.toLowerCase().includes(pq)
                              );
                            })
                            .map((m) => {
                              const checked = allowedIds.includes(m.userId);
                            return (
                              <Pressable
                                key={m.userId}
                                onPress={() => void handleToggleMemberPermission(item.key, m.userId)}
                                disabled={!isAdmin || busy}
                                style={[
                                  styles.memberChip,
                                  {
                                    backgroundColor: checked
                                      ? palette.primaryContainer
                                      : palette.surfaceContainerHigh,
                                    borderColor: checked
                                      ? palette.primary
                                      : palette.outlineVariant,
                                  },
                                ]}
                              >
                                <Ionicons
                                  name={checked ? "checkmark-circle" : "ellipse-outline"}
                                  size={14}
                                  color={checked ? palette.primary : palette.onSurfaceVariant}
                                />
                                <Text
                                  style={[
                                    styles.memberChipText,
                                    {
                                      color: checked
                                        ? palette.onPrimaryContainer
                                        : palette.onSurface,
                                    },
                                  ]}
                                  numberOfLines={1}
                                >
                                  {m.name}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      )}
                    </View>
                  )}
                </View>
              );
            })}
          </View>

          {/* Members List */}
          <View
            style={[
              styles.sectionCard,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={styles.membersHeaderRow}>
              <View style={styles.sectionHeader}>
                <Ionicons name="people" size={18} color={palette.primary} />
                <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
                  Members ({conversation.participants.length})
                </Text>
              </View>
              {canAddMembers && (
                <Pressable
                  onPress={() => setShowAddPicker((v) => !v)}
                  style={[styles.addBtn, { backgroundColor: palette.primaryContainer }]}
                >
                  <Ionicons name="person-add" size={14} color={palette.primary} />
                  <Text style={[styles.addBtnText, { color: palette.onPrimaryContainer }]}>
                    {showAddPicker ? "Close" : "Add"}
                  </Text>
                </Pressable>
              )}
            </View>

            {showAddPicker && (
              <View style={[styles.pickerBox, { borderColor: palette.outlineVariant }]}>
                <TextInput
                  value={addMemberSearch}
                  onChangeText={setAddMemberSearch}
                  placeholder="Search by name or email..."
                  placeholderTextColor={palette.onSurfaceVariant}
                  autoCapitalize="none"
                  style={[
                    styles.infoInput,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                      color: palette.onSurface,
                      paddingVertical: 7,
                      fontSize: 13,
                    },
                  ]}
                />
                {addMemberSearch.trim().length < 2 ? (
                  <Text style={[styles.readOnlyHint, { color: palette.onSurfaceVariant }]}>
                    Type at least 2 characters to search users to add.
                  </Text>
                ) : loadingUsers ? (
                  <ActivityIndicator size="small" color={palette.primary} />
                ) : availableUsers.length === 0 ? (
                  <Text style={[styles.readOnlyHint, { color: palette.onSurfaceVariant }]}>
                    No matching users available to add.
                  </Text>
                ) : (
                  availableUsers.slice(0, 10).map((u) => (
                    <Pressable
                      key={u.id}
                      onPress={() => void handleAddMember(u.id)}
                      style={styles.memberRow}
                    >
                      <CharacterAvatar
                        name={u.name}
                        userId={u.id}
                        avatarUrl={u.avatarUrl}
                        size={34}
                        online={u.online}
                        themeMode={palette.mode}
                      />
                      <View style={styles.memberInfo}>
                        <Text style={[styles.memberName, { color: palette.onSurface }]}>
                          {u.name}
                        </Text>
                        <Text style={[styles.memberEmail, { color: palette.onSurfaceVariant }]}>
                          {u.email}
                        </Text>
                      </View>
                      <Ionicons name="add-circle" size={22} color={palette.primary} />
                    </Pressable>
                  ))
                )}
              </View>
            )}

            {conversation.participants.map((p) => {
              const isMe = p.userId === currentUserId;
              return (
                <View key={p.userId} style={styles.memberRow}>
                  <CharacterAvatar
                    name={p.name}
                    userId={p.userId}
                    avatarUrl={p.avatarUrl}
                    size={38}
                    online={p.online}
                    themeMode={palette.mode}
                  />
                  <View style={styles.memberInfo}>
                    <View style={styles.nameBadgeRow}>
                      <Text style={[styles.memberName, { color: palette.onSurface }]} numberOfLines={1}>
                        {p.name} {isMe ? "(You)" : ""}
                      </Text>
                      {p.role === "admin" && (
                        <View style={[styles.adminPill, { backgroundColor: palette.primaryContainer }]}>
                          <Text style={[styles.adminPillText, { color: palette.onPrimaryContainer }]}>
                            Admin
                          </Text>
                        </View>
                      )}
                    </View>
                    <Text style={[styles.memberEmail, { color: palette.onSurfaceVariant }]} numberOfLines={1}>
                      {p.email}
                    </Text>
                  </View>

                  {isAdmin && !isMe && (
                    <View style={styles.memberActions}>
                      <Pressable
                        onPress={() => void handleToggleRole(p.userId, p.role)}
                        style={[styles.smallActionBtn, { backgroundColor: palette.surfaceContainerHigh }]}
                      >
                        <Text style={[styles.smallActionText, { color: palette.onSurface }]}>
                          {p.role === "admin" ? "Demote" : "Make Admin"}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => handleRemoveMember(p.userId, p.name)}
                        style={[styles.smallActionBtn, { backgroundColor: palette.errorContainer }]}
                      >
                        <Ionicons name="person-remove" size={14} color={palette.error} />
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
          </View>

          {!conversation.isWorkspaceChannel && (
            <Pressable
              onPress={handleLeave}
              style={[styles.leaveBtn, { backgroundColor: palette.errorContainer }]}
            >
              <Ionicons name="exit-outline" size={18} color={palette.error} />
              <Text style={[styles.leaveBtnText, { color: palette.error }]}>Leave Group</Text>
            </Pressable>
          )}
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
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    gap: 10,
  },
  iconBtn: {
    padding: 4,
  },
  headerText: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: "700",
  },
  headerSub: {
    fontSize: 12,
  },
  content: {
    padding: 16,
    gap: 16,
  },
  sectionCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    gap: 12,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: "700",
  },
  readOnlyHint: {
    fontSize: 12,
  },
  permBlock: {
    borderTopWidth: 1,
    paddingTop: 10,
    gap: 8,
  },
  permTextCol: {
    flex: 1,
  },
  permLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
  permSub: {
    fontSize: 11,
    marginTop: 1,
  },
  segmentedRow: {
    flexDirection: "row",
    borderRadius: 12,
    borderWidth: 1,
    padding: 3,
    gap: 3,
  },
  segmentPill: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: 9,
  },
  segmentText: {
    fontSize: 11,
    fontWeight: "700",
  },
  allowlistBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
    gap: 8,
  },
  allowlistHint: {
    fontSize: 11,
    fontWeight: "600",
  },
  memberChipsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  memberChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    maxWidth: "100%",
  },
  memberChipText: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  infoInput: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
  },
  infoDescInput: {
    minHeight: 68,
    textAlignVertical: "top",
  },
  saveInfoBtn: {
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: "center",
  },
  saveInfoBtnText: {
    fontSize: 13,
    fontWeight: "700",
  },
  membersHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
  },
  addBtnText: {
    fontSize: 12,
    fontWeight: "700",
  },
  pickerBox: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    paddingVertical: 8,
    gap: 8,
  },
  memberRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 4,
  },
  memberInfo: {
    flex: 1,
  },
  nameBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  memberName: {
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
  },
  memberEmail: {
    fontSize: 11,
  },
  adminPill: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  adminPillText: {
    fontSize: 10,
    fontWeight: "700",
  },
  memberActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  smallActionBtn: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
  },
  smallActionText: {
    fontSize: 11,
    fontWeight: "700",
  },
  leaveBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    paddingVertical: 13,
  },
  leaveBtnText: {
    fontSize: 14,
    fontWeight: "700",
  },
});
