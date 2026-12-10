import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  createWorkspace,
  getActiveWorkspaceId,
  getWorkspaces,
  switchWorkspace,
} from "../services/api";
import { useStitchTheme } from "../theme/stitch";
import type { WorkspaceDTO } from "../types/manageo";

interface WorkspacesApiResponse {
  workspaces: WorkspaceDTO[];
  activeWorkspaceId?: string;
  activeWorkspace?: { _id?: string; id?: string };
}

export interface WorkspacesScreenProps {
  onWorkspaceSwitched?: (workspace: WorkspaceDTO) => void;
}

export function WorkspacesScreen({ onWorkspaceSwitched }: WorkspacesScreenProps) {
  const { palette } = useStitchTheme();
  const [workspaces, setWorkspaces] = useState<WorkspaceDTO[]>([]);
  const [activeId, setActiveId] = useState<string | null>(getActiveWorkspaceId());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadWorkspaces = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = (await getWorkspaces()) as WorkspacesApiResponse;
      const list = res.workspaces || [];
      setWorkspaces(list);
      const resolvedActive =
        res.activeWorkspaceId ||
        res.activeWorkspace?._id ||
        res.activeWorkspace?.id ||
        getActiveWorkspaceId() ||
        list.find((w) => w.type === "personal")?._id ||
        list[0]?._id ||
        null;
      setActiveId(resolvedActive);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load workspaces.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaces(false);
  }, [loadWorkspaces]);

  const handleSwitch = async (ws: WorkspaceDTO) => {
    if (ws._id === activeId || switchingId) return;
    setSwitchingId(ws._id);
    setError(null);
    try {
      await switchWorkspace(ws._id);
      setActiveId(ws._id);
      onWorkspaceSwitched?.(ws);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not switch workspace.");
    } finally {
      setSwitchingId(null);
    }
  };

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed) {
      setModalError("Workspace name is required.");
      return;
    }
    setCreating(true);
    setModalError(null);
    try {
      const res = await createWorkspace(trimmed);
      setCreateModalOpen(false);
      setNewName("");
      if (res.workspace?._id) {
        await switchWorkspace(res.workspace._id);
        setActiveId(res.workspace._id);
        onWorkspaceSwitched?.(res.workspace);
      }
      await loadWorkspaces(false);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Could not create workspace.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: palette.background }]}>
      <View
        style={[
          styles.topBar,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderBottomColor: palette.outlineVariant,
          },
        ]}
      >
        <View style={{ flex: 1 }}>
          <Text style={[styles.topTitle, { color: palette.onSurface }]}>Your Workspaces</Text>
          <Text style={[styles.topSub, { color: palette.onSurfaceVariant }]}>
            Tap a workspace to switch tenant context across Manageo OS.
          </Text>
        </View>
        <Pressable
          onPress={() => {
            setModalError(null);
            setNewName("");
            setCreateModalOpen(true);
          }}
          style={[styles.createBtn, { backgroundColor: palette.primary }]}
        >
          <Ionicons name="add" size={16} color={palette.onPrimary} />
          <Text style={[styles.createBtnText, { color: palette.onPrimary }]}>
            New Team Workspace
          </Text>
        </Pressable>
      </View>

      {error && (
        <View
          style={[
            styles.errorBox,
            { backgroundColor: palette.errorContainer, borderColor: palette.error },
          ]}
        >
          <Text style={[styles.errorText, { color: palette.onErrorContainer }]}>{error}</Text>
        </View>
      )}

      {loading && !refreshing ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={palette.primary} />
        </View>
      ) : (
        <FlatList
          data={workspaces}
          keyExtractor={(item) => item._id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadWorkspaces(true)}
              tintColor={palette.primary}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="briefcase-outline" size={38} color={palette.onSurfaceVariant} />
              <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                No workspaces found
              </Text>
            </View>
          }
          renderItem={({ item }) => {
            const isActive = item._id === activeId;
            const isBusy = switchingId === item._id;
            const isTeam = item.type === "team";
            return (
              <Pressable
                onPress={() => void handleSwitch(item)}
                disabled={isBusy}
                style={[
                  styles.card,
                  {
                    backgroundColor: isActive
                      ? palette.primaryContainer
                      : palette.surfaceContainerLow,
                    borderColor: isActive ? palette.primary : palette.outlineVariant,
                  },
                ]}
              >
                <View
                  style={[
                    styles.iconWrap,
                    {
                      backgroundColor: isActive
                        ? palette.primary
                        : palette.surfaceContainerHigh,
                    },
                  ]}
                >
                  <Ionicons
                    name={isTeam ? "people" : "person"}
                    size={20}
                    color={isActive ? palette.onPrimary : palette.primary}
                  />
                </View>

                <View style={styles.cardBody}>
                  <View style={styles.titleRow}>
                    <Text
                      style={[
                        styles.wsName,
                        { color: isActive ? palette.onPrimaryContainer : palette.onSurface },
                      ]}
                      numberOfLines={1}
                    >
                      {item.name}
                    </Text>
                    {isActive && (
                      <View style={[styles.activeBadge, { backgroundColor: palette.primary }]}>
                        <Text style={[styles.activeBadgeText, { color: palette.onPrimary }]}>
                          ACTIVE
                        </Text>
                      </View>
                    )}
                  </View>

                  <View style={styles.metaRow}>
                    <View
                      style={[
                        styles.metaPill,
                        {
                          backgroundColor: isActive
                            ? palette.surface
                            : palette.surfaceContainerHigh,
                        },
                      ]}
                    >
                      <Text style={[styles.metaText, { color: palette.onSurfaceVariant }]}>
                        {isTeam ? "Team" : "Personal"}
                      </Text>
                    </View>
                    {Boolean(item.role) && (
                      <View
                        style={[
                          styles.metaPill,
                          {
                            backgroundColor: isActive
                              ? palette.surface
                              : palette.surfaceContainerHigh,
                          },
                        ]}
                      >
                        <Text style={[styles.metaText, { color: palette.onSurfaceVariant }]}>
                          {item.role!.toUpperCase()}
                        </Text>
                      </View>
                    )}
                    {typeof item.memberCount === "number" && (
                      <Text style={[styles.metaCount, { color: palette.onSurfaceVariant }]}>
                        {item.memberCount} {item.memberCount === 1 ? "member" : "members"}
                      </Text>
                    )}
                  </View>
                </View>

                {isBusy ? (
                  <ActivityIndicator size="small" color={palette.primary} />
                ) : (
                  <Ionicons
                    name={isActive ? "checkmark-circle" : "chevron-forward"}
                    size={20}
                    color={isActive ? palette.primary : palette.onSurfaceVariant}
                  />
                )}
              </Pressable>
            );
          }}
        />
      )}

      <Modal
        visible={createModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setCreateModalOpen(false)}
      >
        <View style={styles.backdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: palette.surfaceContainerHigh,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={styles.titleRow}>
              <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
                New Team Workspace
              </Text>
              <Pressable onPress={() => setCreateModalOpen(false)}>
                <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
              </Pressable>
            </View>

            {modalError && (
              <View
                style={[
                  styles.errorBox,
                  {
                    marginHorizontal: 0,
                    marginTop: 0,
                    backgroundColor: palette.errorContainer,
                    borderColor: palette.error,
                  },
                ]}
              >
                <Text style={[styles.errorText, { color: palette.onErrorContainer }]}>
                  {modalError}
                </Text>
              </View>
            )}

            <TextInput
              value={newName}
              onChangeText={setNewName}
              placeholder="e.g. Acme Engineering"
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
              onPress={() => void handleCreate()}
              disabled={creating}
              style={[styles.submitBtn, { backgroundColor: palette.primary }]}
            >
              {creating ? (
                <ActivityIndicator size="small" color={palette.onPrimary} />
              ) : (
                <Text style={[styles.submitText, { color: palette.onPrimary }]}>
                  Create & Switch
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    gap: 10,
  },
  topTitle: { fontSize: 15, fontWeight: "800" },
  topSub: { fontSize: 11, marginTop: 2 },
  createBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 12,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  createBtnText: { fontSize: 12, fontWeight: "700" },
  errorBox: {
    marginHorizontal: 14,
    marginTop: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  errorText: { fontSize: 12, fontWeight: "600" },
  centered: { flex: 1, alignItems: "center", justifyContent: "center" },
  listContent: { padding: 14, gap: 10, paddingBottom: 28 },
  emptyBox: { alignItems: "center", paddingTop: 64, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: "700" },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderWidth: 1,
    borderRadius: 16,
    padding: 13,
  },
  iconWrap: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  cardBody: { flex: 1, gap: 5 },
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  wsName: { fontSize: 15, fontWeight: "700", flex: 1 },
  activeBadge: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  activeBadgeText: { fontSize: 10, fontWeight: "800" },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  metaPill: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  metaText: { fontSize: 10, fontWeight: "700" },
  metaCount: { fontSize: 11 },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "center",
    padding: 20,
  },
  modalCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    gap: 12,
  },
  modalTitle: { fontSize: 16, fontWeight: "800" },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 44,
    fontSize: 14,
  },
  submitBtn: {
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  submitText: { fontSize: 14, fontWeight: "700" },
});
