import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { createTask, deleteTask, getTasks, updateTask } from "../services/api";
import { useStitchTheme, type StitchPalette } from "../theme/stitch";
import type { TaskDTO } from "../types/manageo";

export interface TasksScreenProps {
  palette?: StitchPalette;
  onBack?: () => void;
}

type FilterKey = "all" | "todo" | "in_progress" | "done";
type PriorityOption = "Low" | "Medium" | "High" | "Urgent";

const FILTER_OPTIONS: Array<{ key: FilterKey; label: string }> = [
  { key: "all", label: "All" },
  { key: "todo", label: "Todo" },
  { key: "in_progress", label: "In Progress" },
  { key: "done", label: "Done" },
];

const PRIORITIES: PriorityOption[] = ["Low", "Medium", "High", "Urgent"];

function normalizeStatusBucket(status?: string): Exclude<FilterKey, "all"> {
  const s = (status || "").trim().toLowerCase();
  if (s === "done" || s === "completed") return "done";
  if (s === "in progress" || s === "in_progress" || s === "in review") {
    return "in_progress";
  }
  return "todo";
}

function getNextStatusPayload(currentStatus?: string): string {
  const bucket = normalizeStatusBucket(currentStatus);
  if (bucket === "todo") return "In Progress";
  if (bucket === "in_progress") return "Done";
  return "To Do";
}

function getStatusLabel(status?: string): string {
  const bucket = normalizeStatusBucket(status);
  if (bucket === "done") return "Done";
  if (bucket === "in_progress") return "In Progress";
  return "Todo";
}

function getPriorityColors(
  priority: string | undefined,
  palette: StitchPalette
): { bg: string; fg: string } {
  switch ((priority || "Medium").toLowerCase()) {
    case "urgent":
      return { bg: palette.errorContainer, fg: palette.onErrorContainer };
    case "high":
      return { bg: palette.tertiaryContainer, fg: palette.tertiary };
    case "low":
      return { bg: palette.surfaceContainerHigh, fg: palette.onSurfaceVariant };
    default:
      return { bg: palette.primaryContainer, fg: palette.onPrimaryContainer };
  }
}

export function TasksScreen({ palette: propPalette, onBack }: TasksScreenProps) {
  const { palette: ctxPalette } = useStitchTheme();
  const palette = propPalette || ctxPalette;

  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [filter, setFilter] = useState<FilterKey>("all");
  const [search, setSearch] = useState("");

  const [modalVisible, setModalVisible] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newPriority, setNewPriority] = useState<PriorityOption>("Medium");
  const [creating, setCreating] = useState(false);

  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const loadTasks = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const list = await getTasks();
      setTasks(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tasks.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadTasks(false);
  }, [loadTasks]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (filter !== "all" && normalizeStatusBucket(t.status) !== filter) {
        return false;
      }
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        (t.description || "").toLowerCase().includes(q) ||
        (t.priority || "").toLowerCase().includes(q)
      );
    });
  }, [tasks, filter, search]);

  const handleCycleStatus = async (task: TaskDTO) => {
    const nextStatus = getNextStatusPayload(task.status);
    const previousTasks = tasks;
    setTasks((prev) =>
      prev.map((item) => (item._id === task._id ? { ...item, status: nextStatus } : item))
    );
    setBusyTaskId(task._id);
    try {
      const updated = await updateTask(task._id, { status: nextStatus });
      setTasks((prev) =>
        prev.map((item) => (item._id === task._id ? { ...item, ...updated } : item))
      );
    } catch (err) {
      setTasks(previousTasks);
      Alert.alert(
        "Update Failed",
        err instanceof Error ? err.message : "Could not update task status."
      );
    } finally {
      setBusyTaskId(null);
    }
  };

  const confirmDeleteTask = (task: TaskDTO) => {
    Alert.alert("Delete Task", `Delete "${task.title}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void handleDeleteTask(task._id);
        },
      },
    ]);
  };

  const handleDeleteTask = async (taskId: string) => {
    setBusyTaskId(taskId);
    try {
      await deleteTask(taskId);
      setTasks((prev) => prev.filter((item) => item._id !== taskId));
    } catch (err) {
      Alert.alert(
        "Delete Failed",
        err instanceof Error ? err.message : "Could not delete task."
      );
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleCreateTask = async () => {
    const title = newTitle.trim();
    if (!title) {
      Alert.alert("Title Required", "Please enter a task title.");
      return;
    }
    setCreating(true);
    try {
      const created = await createTask({
        title,
        description: newDescription.trim() || undefined,
        priority: newPriority,
        status: "To Do",
      });
      setTasks((prev) => [created, ...prev]);
      setNewTitle("");
      setNewDescription("");
      setNewPriority("Medium");
      setModalVisible(false);
    } catch (err) {
      Alert.alert(
        "Create Failed",
        err instanceof Error ? err.message : "Could not create task."
      );
    } finally {
      setCreating(false);
    }
  };

  const renderTask = ({ item }: { item: TaskDTO }) => {
    const bucket = normalizeStatusBucket(item.status);
    const priorityColors = getPriorityColors(item.priority, palette);
    const isBusy = busyTaskId === item._id;

    const statusIcon =
      bucket === "done"
        ? "checkmark-circle"
        : bucket === "in_progress"
        ? "time"
        : "ellipse-outline";
    const statusColor =
      bucket === "done"
        ? palette.success
        : bucket === "in_progress"
        ? palette.warning
        : palette.primary;

    return (
      <View
        style={[
          styles.taskCard,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderColor: palette.outlineVariant,
          },
        ]}
      >
        <Pressable
          onPress={() => void handleCycleStatus(item)}
          disabled={isBusy}
          accessibilityLabel={`Cycle status for ${item.title}`}
          style={styles.statusTouch}
        >
          {isBusy ? (
            <ActivityIndicator size="small" color={palette.primary} />
          ) : (
            <Ionicons name={statusIcon} size={24} color={statusColor} />
          )}
        </Pressable>

        <View style={styles.taskBody}>
          <Text
            style={[
              styles.taskTitle,
              {
                color: bucket === "done" ? palette.onSurfaceVariant : palette.onSurface,
                textDecorationLine: bucket === "done" ? "line-through" : "none",
              },
            ]}
          >
            {item.title}
          </Text>
          {item.description ? (
            <Text
              numberOfLines={2}
              style={[styles.taskDesc, { color: palette.onSurfaceVariant }]}
            >
              {item.description}
            </Text>
          ) : null}
          <View style={styles.metaRow}>
            <Pressable
              onPress={() => void handleCycleStatus(item)}
              style={[
                styles.statusBadge,
                { backgroundColor: palette.surfaceContainerHigh },
              ]}
            >
              <Text style={[styles.statusBadgeText, { color: statusColor }]}>
                {getStatusLabel(item.status)}
              </Text>
            </Pressable>
            <View style={[styles.priorityPill, { backgroundColor: priorityColors.bg }]}>
              <Text style={[styles.priorityText, { color: priorityColors.fg }]}>
                {item.priority || "Medium"}
              </Text>
            </View>
          </View>
        </View>

        <Pressable
          onPress={() => confirmDeleteTask(item)}
          disabled={isBusy}
          accessibilityLabel={`Delete ${item.title}`}
          style={styles.deleteBtn}
        >
          <Ionicons name="trash-outline" size={19} color={palette.error} />
        </Pressable>
      </View>
    );
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]} edges={onBack ? ["top", "bottom"] : []}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          {onBack ? (
            <Pressable onPress={onBack} style={styles.backBtn} accessibilityLabel="Go back">
              <Ionicons name="arrow-back" size={22} color={palette.onSurface} />
            </Pressable>
          ) : null}
          <Text style={[styles.headerTitle, { color: palette.onSurface }]}>Tasks</Text>
        </View>

        <Pressable
          onPress={() => setModalVisible(true)}
          accessibilityLabel="Create new task"
          style={[styles.addBtn, { backgroundColor: palette.primary }]}
        >
          <Ionicons name="add" size={20} color={palette.onPrimary} />
          <Text style={[styles.addBtnText, { color: palette.onPrimary }]}>New Task</Text>
        </Pressable>
      </View>

      {/* Search Bar */}
      <View style={styles.controlsWrap}>
        <View
          style={[
            styles.searchBox,
            {
              backgroundColor: palette.surfaceContainer,
              borderColor: palette.outlineVariant,
            },
          ]}
        >
          <Ionicons name="search-outline" size={18} color={palette.onSurfaceVariant} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search tasks..."
            placeholderTextColor={palette.onSurfaceVariant}
            style={[styles.searchInput, { color: palette.onSurface }]}
          />
          {search.length > 0 ? (
            <Pressable onPress={() => setSearch("")} style={styles.clearBtn}>
              <Ionicons name="close-circle" size={18} color={palette.onSurfaceVariant} />
            </Pressable>
          ) : null}
        </View>

        {/* Status Filter Chips */}
        <View style={styles.chipRow}>
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => setFilter(opt.key)}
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
                    { color: active ? palette.onPrimary : palette.onSurface },
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {error ? (
        <View
          style={[
            styles.errorBox,
            { backgroundColor: palette.errorContainer, borderColor: palette.error },
          ]}
        >
          <Text style={[styles.errorText, { color: palette.onErrorContainer }]}>{error}</Text>
        </View>
      ) : null}

      {loading && tasks.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={palette.primary} />
          <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
            Loading tasks...
          </Text>
        </View>
      ) : (
        <FlatList
          data={filteredTasks}
          keyExtractor={(item) => item._id}
          renderItem={renderTask}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadTasks(true)}
              tintColor={palette.primary}
              colors={[palette.primary]}
            />
          }
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Ionicons name="checkbox-outline" size={40} color={palette.onSurfaceVariant} />
              <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                No tasks found
              </Text>
              <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
                {search || filter !== "all"
                  ? "Try clearing your search or status filter."
                  : "Tap New Task to add your first task."}
              </Text>
            </View>
          }
        />
      )}

      {/* New Task Modal */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalSheet,
              {
                backgroundColor: palette.surfaceContainerHigh,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.onSurface }]}>New Task</Text>
              <Pressable
                onPress={() => setModalVisible(false)}
                style={styles.closeBtn}
                accessibilityLabel="Close modal"
              >
                <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
              </Pressable>
            </View>

            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>Title</Text>
            <TextInput
              value={newTitle}
              onChangeText={setNewTitle}
              placeholder="What needs to be done?"
              placeholderTextColor={palette.onSurfaceVariant}
              style={[
                styles.input,
                {
                  backgroundColor: palette.surfaceContainerLowest,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />

            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
              Description (optional)
            </Text>
            <TextInput
              value={newDescription}
              onChangeText={setNewDescription}
              placeholder="Add notes or context..."
              placeholderTextColor={palette.onSurfaceVariant}
              multiline
              numberOfLines={3}
              textAlignVertical="top"
              style={[
                styles.textArea,
                {
                  backgroundColor: palette.surfaceContainerLowest,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />

            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>Priority</Text>
            <View style={styles.priorityRow}>
              {PRIORITIES.map((p) => {
                const selected = newPriority === p;
                return (
                  <Pressable
                    key={p}
                    onPress={() => setNewPriority(p)}
                    style={[
                      styles.prioritySelectChip,
                      {
                        backgroundColor: selected
                          ? palette.primary
                          : palette.surfaceContainer,
                        borderColor: selected ? palette.primary : palette.outlineVariant,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.prioritySelectText,
                        { color: selected ? palette.onPrimary : palette.onSurface },
                      ]}
                    >
                      {p}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              onPress={() => void handleCreateTask()}
              disabled={creating}
              style={[styles.submitBtn, { backgroundColor: palette.primary }]}
            >
              {creating ? (
                <ActivityIndicator size="small" color={palette.onPrimary} />
              ) : (
                <Text style={[styles.submitBtnText, { color: palette.onPrimary }]}>
                  Create Task
                </Text>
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
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 10,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  backBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: -8,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: "700",
  },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    minHeight: 44,
    borderRadius: 12,
  },
  addBtnText: {
    fontSize: 14,
    fontWeight: "700",
  },
  controlsWrap: {
    paddingHorizontal: 16,
    gap: 10,
    marginBottom: 8,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 8,
  },
  clearBtn: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  filterChip: {
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  filterChipText: {
    fontSize: 13,
    fontWeight: "600",
  },
  errorBox: {
    marginHorizontal: 16,
    marginBottom: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  errorText: {
    fontSize: 13,
    fontWeight: "500",
  },
  listContent: {
    padding: 16,
    paddingBottom: 32,
    gap: 10,
  },
  taskCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  statusTouch: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  taskBody: {
    flex: 1,
    gap: 4,
  },
  taskTitle: {
    fontSize: 15,
    fontWeight: "600",
  },
  taskDesc: {
    fontSize: 13,
    lineHeight: 18,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 2,
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: "700",
  },
  priorityPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  priorityText: {
    fontSize: 11,
    fontWeight: "700",
  },
  deleteBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  centerState: {
    flex: 1,
    paddingVertical: 56,
    paddingHorizontal: 24,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: "700",
    marginTop: 4,
  },
  stateText: {
    fontSize: 14,
    textAlign: "center",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    padding: 20,
    gap: 12,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "700",
  },
  closeBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    minHeight: 46,
    fontSize: 15,
  },
  textArea: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 88,
    fontSize: 15,
  },
  priorityRow: {
    flexDirection: "row",
    gap: 8,
  },
  prioritySelectChip: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  prioritySelectText: {
    fontSize: 13,
    fontWeight: "600",
  },
  submitBtn: {
    marginTop: 6,
    minHeight: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  submitBtnText: {
    fontSize: 15,
    fontWeight: "700",
  },
});
