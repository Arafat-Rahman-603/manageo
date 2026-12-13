import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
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
  completeRoutine,
  createRoutine,
  deleteRoutine,
  getRoutines,
} from "../services/api";
import { useStitchTheme, type StitchPalette } from "../theme/stitch";
import type { RoutineDTO } from "../types/manageo";

export interface RoutinesScreenProps {
  palette?: StitchPalette;
  onBack?: () => void;
}

type FrequencyOption = "Daily" | "Weekdays" | "Weekends" | "Weekly";

const FREQUENCY_OPTIONS: FrequencyOption[] = [
  "Daily",
  "Weekdays",
  "Weekends",
  "Weekly",
];

function scheduleForFrequency(freq: FrequencyOption): string[] {
  if (freq === "Weekdays") {
    return ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
  }
  if (freq === "Weekends") {
    return ["Saturday", "Sunday"];
  }
  if (freq === "Weekly") {
    return ["Monday"];
  }
  return ["Daily"];
}

type RoutineRecord = RoutineDTO & {
  name?: string;
  schedule?: string[];
  recurrence?: string;
};

function getRoutineTitle(r: RoutineRecord): string {
  return r.title || r.name || "Untitled Routine";
}

function getRoutineScheduleLabel(r: RoutineRecord): string {
  if (r.frequency) return r.frequency;
  if (r.recurrence) return r.recurrence;
  if (Array.isArray(r.schedule) && r.schedule.length > 0) {
    if (r.schedule.length >= 7) return "Daily";
    return r.schedule.slice(0, 3).join(", ") + (r.schedule.length > 3 ? "…" : "");
  }
  return "Daily";
}

export function RoutinesScreen({ palette: propPalette, onBack }: RoutinesScreenProps) {
  const { palette: ctxPalette } = useStitchTheme();
  const palette = propPalette || ctxPalette;

  const [routines, setRoutines] = useState<RoutineRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Create Routine Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [frequency, setFrequency] = useState<FrequencyOption>("Daily");
  const [startTime, setStartTime] = useState("07:00");
  const [endTime, setEndTime] = useState("08:00");
  const [stepInput, setStepInput] = useState("");
  const [steps, setSteps] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  const loadRoutines = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const list = await getRoutines();
      setRoutines(list as RoutineRecord[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load routines.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadRoutines(false);
  }, [loadRoutines]);

  const handleToggleItem = async (routine: RoutineRecord, idx: number) => {
    const key = `${routine._id}:${idx}`;
    setBusyKey(key);
    try {
      const res = await completeRoutine(routine._id, idx);
      const updated = res.routine as RoutineRecord | undefined;
      if (updated) {
        setRoutines((prev) =>
          prev.map((r) => (r._id === routine._id ? { ...r, ...updated } : r))
        );
      } else {
        await loadRoutines(true);
      }
    } catch (err) {
      Alert.alert(
        "Update Failed",
        err instanceof Error ? err.message : "Could not update routine step."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleCompleteWholeRoutine = async (routine: RoutineRecord) => {
    setBusyKey(routine._id);
    try {
      const res = await completeRoutine(routine._id);
      const updated = res.routine as RoutineRecord | undefined;
      if (updated) {
        setRoutines((prev) =>
          prev.map((r) => (r._id === routine._id ? { ...r, ...updated } : r))
        );
      } else {
        await loadRoutines(true);
      }
    } catch (err) {
      Alert.alert(
        "Completion Failed",
        err instanceof Error ? err.message : "Could not complete routine."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const confirmDeleteRoutine = (routine: RoutineRecord) => {
    Alert.alert("Delete Routine", `Delete "${getRoutineTitle(routine)}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void (async () => {
            setBusyKey(routine._id);
            try {
              await deleteRoutine(routine._id);
              setRoutines((prev) => prev.filter((r) => r._id !== routine._id));
            } catch (err) {
              Alert.alert(
                "Delete Failed",
                err instanceof Error ? err.message : "Could not delete routine."
              );
            } finally {
              setBusyKey(null);
            }
          })();
        },
      },
    ]);
  };

  const handleAddStep = () => {
    const trimmed = stepInput.trim();
    if (!trimmed) return;
    setSteps((prev) => [...prev, trimmed]);
    setStepInput("");
  };

  const handleCreateRoutine = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      Alert.alert("Title Required", "Please enter a routine title.");
      return;
    }
    setCreating(true);
    try {
      const payload = {
        title: cleanTitle,
        name: cleanTitle,
        frequency,
        recurrence: frequency.toLowerCase(),
        schedule: scheduleForFrequency(frequency),
        startTime: startTime.trim() || undefined,
        endTime: endTime.trim() || undefined,
        items: steps.map((s) => ({ title: s, isCompleted: false })),
      } as Parameters<typeof createRoutine>[0];
      const created = (await createRoutine(payload)) as RoutineRecord;
      setRoutines((prev) => [created, ...prev]);
      setTitle("");
      setFrequency("Daily");
      setStartTime("07:00");
      setEndTime("08:00");
      setSteps([]);
      setStepInput("");
      setModalOpen(false);
    } catch (err) {
      Alert.alert(
        "Create Failed",
        err instanceof Error ? err.message : "Could not create routine."
      );
    } finally {
      setCreating(false);
    }
  };

  const renderRoutine = ({ item }: { item: RoutineRecord }) => {
    const items = item.items || [];
    const doneCount = items.filter((s) => s.isCompleted).length;
    const allStepsDone = items.length > 0 && doneCount === items.length;
    const isWholeBusy = busyKey === item._id;

    return (
      <View
        style={[
          styles.routineCard,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderColor: allStepsDone ? palette.success : palette.outlineVariant,
          },
        ]}
      >
        {/* Top Row */}
        <View style={styles.cardHeaderRow}>
          <View style={styles.cardHeaderLeft}>
            <Text style={[styles.routineTitle, { color: palette.onSurface }]}>
              {getRoutineTitle(item)}
            </Text>
            <View style={styles.badgesRow}>
              <View
                style={[styles.metaChip, { backgroundColor: palette.surfaceContainerHigh }]}
              >
                <Ionicons name="repeat-outline" size={12} color={palette.primary} />
                <Text style={[styles.metaChipText, { color: palette.onSurfaceVariant }]}>
                  {getRoutineScheduleLabel(item)}
                </Text>
              </View>

              {item.startTime ? (
                <View
                  style={[styles.metaChip, { backgroundColor: palette.surfaceContainerHigh }]}
                >
                  <Ionicons name="time-outline" size={12} color={palette.onSurfaceVariant} />
                  <Text style={[styles.metaChipText, { color: palette.onSurfaceVariant }]}>
                    {item.startTime}
                    {item.endTime ? ` - ${item.endTime}` : ""}
                  </Text>
                </View>
              ) : null}

              <View
                style={[styles.metaChip, { backgroundColor: palette.tertiaryContainer }]}
              >
                <Ionicons name="flame" size={12} color={palette.tertiary} />
                <Text style={[styles.metaChipText, { color: palette.tertiary }]}>
                  {item.currentStreak ?? 0}d streak
                </Text>
              </View>
            </View>
          </View>

          <Pressable
            onPress={() => confirmDeleteRoutine(item)}
            disabled={isWholeBusy}
            accessibilityLabel={`Delete ${getRoutineTitle(item)}`}
            style={styles.deleteBtn}
          >
            <Ionicons name="trash-outline" size={19} color={palette.error} />
          </Pressable>
        </View>

        {/* Checklist Items */}
        {items.length > 0 ? (
          <View style={styles.checklistWrap}>
            {items.map((step, idx) => {
              const stepBusy = busyKey === `${item._id}:${idx}`;
              return (
                <Pressable
                  key={`${item._id}-step-${idx}`}
                  onPress={() => void handleToggleItem(item, idx)}
                  disabled={stepBusy || isWholeBusy}
                  style={[
                    styles.stepRow,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  {stepBusy ? (
                    <ActivityIndicator size="small" color={palette.primary} />
                  ) : (
                    <Ionicons
                      name={step.isCompleted ? "checkbox" : "square-outline"}
                      size={22}
                      color={step.isCompleted ? palette.success : palette.primary}
                    />
                  )}
                  <Text
                    style={[
                      styles.stepTitle,
                      {
                        color: step.isCompleted
                          ? palette.onSurfaceVariant
                          : palette.onSurface,
                        textDecorationLine: step.isCompleted ? "line-through" : "none",
                      },
                    ]}
                  >
                    {step.title}
                  </Text>
                  {step.time ? (
                    <Text style={[styles.stepTime, { color: palette.onSurfaceVariant }]}>
                      {step.time}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {/* Complete Whole Routine Button */}
        <Pressable
          onPress={() => void handleCompleteWholeRoutine(item)}
          disabled={isWholeBusy}
          style={[
            styles.completeBtn,
            {
              backgroundColor: allStepsDone ? palette.success : palette.primaryContainer,
            },
          ]}
        >
          {isWholeBusy ? (
            <ActivityIndicator
              size="small"
              color={allStepsDone ? palette.onSuccess : palette.onPrimaryContainer}
            />
          ) : (
            <>
              <Ionicons
                name={allStepsDone ? "checkmark-done-circle" : "checkmark-circle-outline"}
                size={18}
                color={allStepsDone ? palette.onSuccess : palette.onPrimaryContainer}
              />
              <Text
                style={[
                  styles.completeBtnText,
                  {
                    color: allStepsDone
                      ? palette.onSuccess
                      : palette.onPrimaryContainer,
                  },
                ]}
              >
                {allStepsDone
                  ? `Completed (${doneCount}/${items.length})`
                  : items.length > 0
                  ? `Complete All (${doneCount}/${items.length})`
                  : "Mark Routine Complete"}
              </Text>
            </>
          )}
        </Pressable>
      </View>
    );
  };

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: palette.background }]}
      edges={onBack ? ["top"] : []}
    >
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          {onBack ? (
            <Pressable onPress={onBack} style={styles.backBtn} accessibilityLabel="Go back">
              <Ionicons name="arrow-back" size={22} color={palette.onSurface} />
            </Pressable>
          ) : null}
          <Text style={[styles.headerTitle, { color: palette.onSurface }]}>Routines</Text>
        </View>

        <Pressable
          onPress={() => setModalOpen(true)}
          style={[styles.addBtn, { backgroundColor: palette.primary }]}
        >
          <Ionicons name="add" size={20} color={palette.onPrimary} />
          <Text style={[styles.addBtnText, { color: palette.onPrimary }]}>New Routine</Text>
        </Pressable>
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

      {loading && routines.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={palette.primary} />
          <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
            Loading routines...
          </Text>
        </View>
      ) : (
        <FlatList
          data={routines}
          keyExtractor={(item) => item._id}
          renderItem={renderRoutine}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadRoutines(true)}
              tintColor={palette.primary}
              colors={[palette.primary]}
            />
          }
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Ionicons name="repeat-outline" size={40} color={palette.onSurfaceVariant} />
              <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                No routines yet
              </Text>
              <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
                Build daily checklists and track your streaks.
              </Text>
            </View>
          }
        />
      )}

      {/* New Routine Modal */}
      <Modal
        visible={modalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setModalOpen(false)}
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
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetScroll}>
              <View style={styles.modalHeader}>
                <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
                  New Routine
                </Text>
                <Pressable onPress={() => setModalOpen(false)} style={styles.closeBtn}>
                  <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
                </Pressable>
              </View>

              <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                Routine Title
              </Text>
              <TextInput
                value={title}
                onChangeText={setTitle}
                placeholder="e.g. Morning Focus Block"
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
                Frequency
              </Text>
              <View style={styles.chipRow}>
                {FREQUENCY_OPTIONS.map((freq) => {
                  const selected = frequency === freq;
                  return (
                    <Pressable
                      key={freq}
                      onPress={() => setFrequency(freq)}
                      style={[
                        styles.freqChip,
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
                          styles.freqChipText,
                          { color: selected ? palette.onPrimary : palette.onSurface },
                        ]}
                      >
                        {freq}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.timeRow}>
                <View style={styles.timeCol}>
                  <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                    Start Time
                  </Text>
                  <TextInput
                    value={startTime}
                    onChangeText={setStartTime}
                    placeholder="07:00"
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
                </View>
                <View style={styles.timeCol}>
                  <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                    End Time
                  </Text>
                  <TextInput
                    value={endTime}
                    onChangeText={setEndTime}
                    placeholder="08:00"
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
                </View>
              </View>

              <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                Checklist Steps (optional)
              </Text>
              <View style={styles.stepAddRow}>
                <TextInput
                  value={stepInput}
                  onChangeText={setStepInput}
                  placeholder="Add a step..."
                  placeholderTextColor={palette.onSurfaceVariant}
                  returnKeyType="done"
                  onSubmitEditing={handleAddStep}
                  style={[
                    styles.stepInputBox,
                    {
                      backgroundColor: palette.surfaceContainerLowest,
                      borderColor: palette.outlineVariant,
                      color: palette.onSurface,
                    },
                  ]}
                />
                <Pressable
                  onPress={handleAddStep}
                  style={[styles.stepAddBtn, { backgroundColor: palette.primaryContainer }]}
                >
                  <Ionicons name="add" size={20} color={palette.onPrimaryContainer} />
                </Pressable>
              </View>

              {steps.map((s, idx) => (
                <View
                  key={`draft-step-${idx}`}
                  style={[
                    styles.draftStepRow,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Text style={[styles.draftStepText, { color: palette.onSurface }]}>
                    {idx + 1}. {s}
                  </Text>
                  <Pressable
                    onPress={() => setSteps((prev) => prev.filter((_, i) => i !== idx))}
                    style={styles.removeStepBtn}
                  >
                    <Ionicons name="close-circle" size={18} color={palette.onSurfaceVariant} />
                  </Pressable>
                </View>
              ))}

              <Pressable
                onPress={() => void handleCreateRoutine()}
                disabled={creating}
                style={[styles.submitBtn, { backgroundColor: palette.primary }]}
              >
                {creating ? (
                  <ActivityIndicator size="small" color={palette.onPrimary} />
                ) : (
                  <Text style={[styles.submitBtnText, { color: palette.onPrimary }]}>
                    Create Routine
                  </Text>
                )}
              </Pressable>
            </ScrollView>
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
    gap: 12,
  },
  routineCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 12,
  },
  cardHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  cardHeaderLeft: {
    flex: 1,
    gap: 6,
  },
  routineTitle: {
    fontSize: 17,
    fontWeight: "700",
  },
  badgesRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  metaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  metaChipText: {
    fontSize: 11,
    fontWeight: "600",
  },
  deleteBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  checklistWrap: {
    gap: 8,
  },
  stepRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    minHeight: 46,
    borderRadius: 10,
    borderWidth: 1,
  },
  stepTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: "500",
  },
  stepTime: {
    fontSize: 12,
  },
  completeBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 46,
    borderRadius: 12,
  },
  completeBtnText: {
    fontSize: 14,
    fontWeight: "700",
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
    maxHeight: "88%",
  },
  sheetScroll: {
    padding: 20,
    gap: 12,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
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
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  freqChip: {
    minWidth: "46%",
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  freqChipText: {
    fontSize: 13,
    fontWeight: "600",
  },
  timeRow: {
    flexDirection: "row",
    gap: 10,
  },
  timeCol: {
    flex: 1,
    gap: 6,
  },
  stepAddRow: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
  },
  stepInputBox: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    minHeight: 46,
    fontSize: 15,
  },
  stepAddBtn: {
    width: 46,
    height: 46,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  draftStepRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    minHeight: 42,
    borderRadius: 10,
    borderWidth: 1,
  },
  draftStepText: {
    flex: 1,
    fontSize: 14,
  },
  removeStepBtn: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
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
