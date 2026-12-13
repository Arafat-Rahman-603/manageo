import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import {
  emptyTrash,
  getTrashItems,
  permanentlyDeleteTrashItem,
  restoreTrashItem,
} from "../services/api";
import { useStitchTheme } from "../theme/stitch";
import type { TrashItemDTO } from "../types/manageo";
import { formatDayLabel } from "../utils/format";

const MODULE_FILTERS = [
  "All",
  "Tasks",
  "Notes",
  "Ideas",
  "Routines",
  "Money",
  "Documents",
  "Vault",
  "Custom Sections",
];

export interface TrashScreenProps {
  onBack?: () => void;
}

export function TrashScreen({ onBack }: TrashScreenProps) {
  const { palette } = useStitchTheme();
  const [selectedModule, setSelectedModule] = useState("All");
  const [items, setItems] = useState<TrashItemDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [emptying, setEmptying] = useState(false);

  const loadTrash = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const list = await getTrashItems(selectedModule);
        setItems(list);
      } catch (err) {
        Alert.alert(
          "Trash Error",
          err instanceof Error ? err.message : "Could not load trash items."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [selectedModule]
  );

  useEffect(() => {
    void loadTrash(false);
  }, [loadTrash]);

  const handleRestore = async (item: TrashItemDTO) => {
    if (busyId) return;
    setBusyId(item._id);
    try {
      await restoreTrashItem(item._id);
      setItems((prev) => prev.filter((x) => x._id !== item._id));
    } catch (err) {
      Alert.alert(
        "Restore Failed",
        err instanceof Error ? err.message : "Could not restore item."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handlePermanentDelete = (item: TrashItemDTO) => {
    Alert.alert(
      "Delete Forever",
      `Permanently delete "${item.title}"? This action cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setBusyId(item._id);
              try {
                await permanentlyDeleteTrashItem(item._id);
                setItems((prev) => prev.filter((x) => x._id !== item._id));
              } catch (err) {
                Alert.alert(
                  "Delete Failed",
                  err instanceof Error ? err.message : "Could not permanently delete item."
                );
              } finally {
                setBusyId(null);
              }
            })();
          },
        },
      ]
    );
  };

  const handleEmptyTrash = () => {
    if (items.length === 0 || emptying) return;
    Alert.alert(
      "Empty Trash",
      selectedModule === "All"
        ? "Permanently delete ALL items in Trash? This cannot be undone."
        : `Permanently delete all ${selectedModule} items in Trash?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Empty Trash",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setEmptying(true);
              try {
                await emptyTrash(selectedModule);
                setItems([]);
              } catch (err) {
                Alert.alert(
                  "Empty Trash Failed",
                  err instanceof Error ? err.message : "Could not empty trash."
                );
              } finally {
                setEmptying(false);
              }
            })();
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: palette.background }]}
      edges={onBack ? ["top"] : []}
    >
      <View style={[styles.header, { borderBottomColor: palette.outlineVariant }]}>
        <View style={styles.headerLeft}>
          {onBack && (
            <Pressable onPress={onBack} style={styles.backBtn} accessibilityLabel="Go back">
              <Ionicons name="arrow-back" size={20} color={palette.onSurface} />
            </Pressable>
          )}
          <View>
            <Text style={[styles.title, { color: palette.onSurface }]}>Trash & Recovery</Text>
            <Text style={[styles.subtitle, { color: palette.onSurfaceVariant }]}>
              Items stay recoverable for 30 days before permanent purge
            </Text>
          </View>
        </View>

        {items.length > 0 && (
          <Pressable
            onPress={handleEmptyTrash}
            disabled={emptying}
            style={[styles.emptyBtn, { backgroundColor: palette.errorContainer }]}
          >
            {emptying ? (
              <ActivityIndicator size="small" color={palette.error} />
            ) : (
              <>
                <Ionicons name="trash-outline" size={14} color={palette.error} />
                <Text style={[styles.emptyBtnText, { color: palette.error }]}>Empty</Text>
              </>
            )}
          </Pressable>
        )}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterRow}
        style={styles.filterScroll}
      >
        {MODULE_FILTERS.map((mod) => {
          const active = selectedModule === mod;
          return (
            <Pressable
              key={mod}
              onPress={() => setSelectedModule(mod)}
              style={[
                styles.filterChip,
                {
                  backgroundColor: active ? palette.primary : palette.surfaceContainer,
                  borderColor: active ? palette.primary : palette.outlineVariant,
                },
              ]}
            >
              <Text
                style={[
                  styles.filterChipText,
                  { color: active ? palette.onPrimary : palette.onSurfaceVariant },
                ]}
              >
                {mod}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={palette.primary} />
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item._id}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadTrash(true)}
              tintColor={palette.primary}
            />
          }
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="trash-bin-outline" size={42} color={palette.onSurfaceVariant} />
              <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                Trash is Empty
              </Text>
              <Text style={[styles.emptySub, { color: palette.onSurfaceVariant }]}>
                Deleted items from Tasks, Notes, Money, Vault, and Documents appear here.
              </Text>
            </View>
          }
          renderItem={({ item }) => {
            const isBusy = busyId === item._id;
            return (
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <View style={styles.cardTop}>
                  <Text style={[styles.cardTitle, { color: palette.onSurface }]} numberOfLines={2}>
                    {item.title}
                  </Text>
                  <View style={[styles.badge, { backgroundColor: palette.primaryContainer }]}>
                    <Text style={[styles.badgeText, { color: palette.onPrimaryContainer }]}>
                      {item.module}
                    </Text>
                  </View>
                </View>

                <View style={styles.metaRow}>
                  <Text style={[styles.metaText, { color: palette.onSurfaceVariant }]}>
                    {item.entityType}
                    {item.deletedAt ? ` · Deleted ${formatDayLabel(item.deletedAt)}` : ""}
                  </Text>
                  {item.expiresLabel ? (
                    <Text style={[styles.expireText, { color: palette.warning }]}>
                      {item.expiresLabel}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.actionRow}>
                  <Pressable
                    onPress={() => void handleRestore(item)}
                    disabled={isBusy}
                    style={[styles.restoreBtn, { backgroundColor: palette.primaryContainer }]}
                  >
                    {isBusy ? (
                      <ActivityIndicator size="small" color={palette.onPrimaryContainer} />
                    ) : (
                      <>
                        <Ionicons name="refresh" size={14} color={palette.onPrimaryContainer} />
                        <Text
                          style={[styles.actionBtnText, { color: palette.onPrimaryContainer }]}
                        >
                          Restore
                        </Text>
                      </>
                    )}
                  </Pressable>
                  <Pressable
                    onPress={() => handlePermanentDelete(item)}
                    disabled={isBusy}
                    style={[styles.deleteBtn, { backgroundColor: palette.errorContainer }]}
                  >
                    <Ionicons name="close-circle-outline" size={14} color={palette.error} />
                    <Text style={[styles.actionBtnText, { color: palette.error }]}>
                      Delete Forever
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          }}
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
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    gap: 10,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  backBtn: { padding: 4 },
  title: { fontSize: 18, fontWeight: "800" },
  subtitle: { fontSize: 11, marginTop: 2 },
  emptyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  emptyBtnText: { fontSize: 12, fontWeight: "700" },
  filterScroll: { maxHeight: 52 },
  filterRow: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    gap: 8,
    alignItems: "center",
  },
  filterChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  filterChipText: { fontSize: 12, fontWeight: "700" },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  listContent: { padding: 14, gap: 10, paddingBottom: 32 },
  emptyBox: { alignItems: "center", paddingTop: 64, paddingHorizontal: 24, gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: "700" },
  emptySub: { fontSize: 12, textAlign: "center", lineHeight: 18 },
  card: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 13,
    gap: 8,
  },
  cardTop: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
  cardTitle: { fontSize: 14, fontWeight: "700", flex: 1 },
  badge: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 },
  badgeText: { fontSize: 10, fontWeight: "800" },
  metaRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  metaText: { fontSize: 11, flex: 1 },
  expireText: { fontSize: 11, fontWeight: "700" },
  actionRow: { flexDirection: "row", gap: 8, marginTop: 2 },
  restoreBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 10,
    paddingVertical: 8,
  },
  deleteBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 10,
    paddingVertical: 8,
  },
  actionBtnText: { fontSize: 12, fontWeight: "700" },
});
