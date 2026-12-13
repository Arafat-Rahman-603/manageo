import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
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
  createTask,
  getDashboardSummary,
  getTodayOverview,
  updateTask,
} from "../services/api";
import { useStitchTheme, type StitchPalette } from "../theme/stitch";
import type {
  FinancialReminderDTO,
  RoutineDTO,
  TaskDTO,
} from "../types/manageo";

export interface TodayDashboardScreenProps {
  userName?: string;
  mode?: "overview" | "today";
  palette?: StitchPalette;
  onNavigateTab?: (tabKey: string) => void;
  onOpenModule?: (moduleKey: string) => void;
}

interface TodaySummaryCounts {
  tasksDueToday?: number;
  tasksCompletedToday?: number;
  overdueTasksCount?: number;
  routinesDueToday?: number;
  pendingRemindersCount?: number;
  calendarEventsCount?: number;
  financialRemindersCount?: number;
}

interface TodayOverviewData {
  date?: string;
  weekday?: string;
  today?: {
    tasks?: TaskDTO[];
    overdueTasks?: TaskDTO[];
    routines?: RoutineDTO[];
    financialReminders?: Array<FinancialReminderDTO & { isOverdue?: boolean }>;
    summary?: TodaySummaryCounts;
  };
}

interface DashboardSummaryData {
  summary?: {
    workspace?: { _id?: string; name?: string; type?: string };
    tasks?: {
      total?: number;
      pending?: number;
      completed?: number;
      completionRate?: number;
    };
    routines?: {
      totalActive?: number;
      dueToday?: number;
      completedToday?: number;
    };
    notes?: { notesCount?: number; noteGroupsCount?: number };
    ideas?: { ideasCount?: number };
    customSections?: { count?: number };
    finance?: {
      currency?: string;
      totalBalance?: number;
      monthlyIncome?: number;
      monthlyExpense?: number;
      activeFinancialReminders?: number;
    };
    life?: {
      documentsCount?: number;
    };
  };
}

function getGreetingLabel(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function isTaskDoneStatus(status?: string): boolean {
  const s = (status || "").toLowerCase();
  return s === "done" || s === "completed";
}

function getRoutineDisplayName(routine: RoutineDTO): string {
  const raw = routine as RoutineDTO & { name?: string };
  return raw.title || raw.name || "Untitled Routine";
}

function formatDueDateShort(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function TodayDashboardScreen({
  userName,
  mode = "today",
  palette: propPalette,
  onNavigateTab,
  onOpenModule,
}: TodayDashboardScreenProps) {
  const { palette: ctxPalette } = useStitchTheme();
  const palette = propPalette || ctxPalette;

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [todayData, setTodayData] = useState<TodayOverviewData | null>(null);
  const [summaryData, setSummaryData] = useState<DashboardSummaryData | null>(null);

  const [quickTaskTitle, setQuickTaskTitle] = useState("");
  const [addingTask, setAddingTask] = useState(false);
  const [togglingTaskId, setTogglingTaskId] = useState<string | null>(null);

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const tzOffsetMinutes = -new Date().getTimezoneOffset();
      const [todayRes, sumRes] = await Promise.all([
        getTodayOverview(tzOffsetMinutes),
        getDashboardSummary(),
      ]);
      setTodayData(todayRes as unknown as TodayOverviewData);
      setSummaryData(sumRes as unknown as DashboardSummaryData);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load today's overview.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const handleQuickAddTask = async () => {
    const trimmed = quickTaskTitle.trim();
    if (!trimmed) return;
    setAddingTask(true);
    try {
      await createTask({
        title: trimmed,
        priority: "Medium",
        status: "To Do",
        dueDate: new Date().toISOString().slice(0, 10),
      });
      setQuickTaskTitle("");
      await loadData(true);
    } catch (err) {
      Alert.alert(
        "Could Not Add Task",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setAddingTask(false);
    }
  };

  const handleToggleTodayTask = async (task: TaskDTO) => {
    const nextStatus = isTaskDoneStatus(task.status) ? "To Do" : "Done";
    setTogglingTaskId(task._id);
    try {
      await updateTask(task._id, { status: nextStatus });
      await loadData(true);
    } catch (err) {
      Alert.alert(
        "Update Failed",
        err instanceof Error ? err.message : "Failed to update task status."
      );
    } finally {
      setTogglingTaskId(null);
    }
  };

  const navigateModule = (moduleKey: string, fallbackTab?: string) => {
    if (onOpenModule) {
      onOpenModule(moduleKey);
    } else if (fallbackTab && onNavigateTab) {
      onNavigateTab(fallbackTab);
    } else if (onNavigateTab) {
      onNavigateTab(moduleKey);
    }
  };

  const todaySummary = todayData?.today?.summary;
  const dashSummary = summaryData?.summary;
  const todayTasks = useMemo(
    () => [
      ...(todayData?.today?.overdueTasks || []),
      ...(todayData?.today?.tasks || []),
    ],
    [todayData]
  );
  const todayRoutines = useMemo(
    () => todayData?.today?.routines || [],
    [todayData]
  );
  const financialReminders = useMemo(
    () => todayData?.today?.financialReminders || [],
    [todayData]
  );

  const greeting = getGreetingLabel();
  const displayName = userName?.trim() ? `, ${userName.trim().split(" ")[0]}` : "";
  const formattedDate = useMemo(() => {
    if (todayData?.weekday && todayData?.date) {
      return `${todayData.weekday} · ${todayData.date}`;
    }
    return new Date().toLocaleDateString([], {
      weekday: "long",
      month: "short",
      day: "numeric",
    });
  }, [todayData]);

  const currency = dashSummary?.finance?.currency || "BDT";

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]} edges={[]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadData(true)}
            tintColor={palette.primary}
            colors={[palette.primary]}
          />
        }
        keyboardShouldPersistTaps="handled"
      >
        {/* Header Greeting */}
        <View style={styles.headerRow}>
          <View style={styles.headerTextWrap}>
            <Text style={[styles.dateLabel, { color: palette.onSurfaceVariant }]}>
              {mode === "overview" ? `Dashboard Overview · ${formattedDate}` : `Today Focus · ${formattedDate}`}
            </Text>
            <Text style={[styles.greetingTitle, { color: palette.onSurface }]}>
              {greeting}
              {displayName}
            </Text>
          </View>
          {dashSummary?.workspace?.name ? (
            <View
              style={[
                styles.workspacePill,
                {
                  backgroundColor: palette.primaryContainer,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <Ionicons name="layers-outline" size={14} color={palette.onPrimaryContainer} />
              <Text
                numberOfLines={1}
                style={[styles.workspacePillText, { color: palette.onPrimaryContainer }]}
              >
                {dashSummary.workspace.name}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Quick Task Add */}
        <View
          style={[
            styles.quickAddCard,
            {
              backgroundColor: palette.surfaceContainerLow,
              borderColor: palette.outlineVariant,
            },
          ]}
        >
          <Ionicons name="add-circle-outline" size={20} color={palette.primary} />
          <TextInput
            value={quickTaskTitle}
            onChangeText={setQuickTaskTitle}
            placeholder="Quick add a task for today..."
            placeholderTextColor={palette.onSurfaceVariant}
            returnKeyType="done"
            onSubmitEditing={() => void handleQuickAddTask()}
            style={[styles.quickAddInput, { color: palette.onSurface }]}
          />
          <Pressable
            onPress={() => void handleQuickAddTask()}
            disabled={addingTask || !quickTaskTitle.trim()}
            accessibilityLabel="Add quick task"
            style={[
              styles.quickAddBtn,
              {
                backgroundColor: quickTaskTitle.trim()
                  ? palette.primary
                  : palette.surfaceContainerHigh,
              },
            ]}
          >
            {addingTask ? (
              <ActivityIndicator size="small" color={palette.onPrimary} />
            ) : (
              <Text
                style={[
                  styles.quickAddBtnText,
                  {
                    color: quickTaskTitle.trim()
                      ? palette.onPrimary
                      : palette.onSurfaceVariant,
                  },
                ]}
              >
                Add
              </Text>
            )}
          </Pressable>
        </View>

        {error ? (
          <View
            style={[
              styles.errorBanner,
              {
                backgroundColor: palette.errorContainer,
                borderColor: palette.error,
              },
            ]}
          >
            <Ionicons name="alert-circle-outline" size={18} color={palette.onErrorContainer} />
            <Text style={[styles.errorText, { color: palette.onErrorContainer }]}>{error}</Text>
            <Pressable
              onPress={() => void loadData(false)}
              style={styles.retryBtn}
              accessibilityLabel="Retry loading dashboard"
            >
              <Text style={[styles.retryText, { color: palette.onErrorContainer }]}>Retry</Text>
            </Pressable>
          </View>
        ) : null}

        {loading && !todayData ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator size="large" color={palette.primary} />
            <Text style={[styles.loadingText, { color: palette.onSurfaceVariant }]}>
              Syncing your workspace...
            </Text>
          </View>
        ) : (
          <>
            {/* Summary Cards Grid */}
            <View style={styles.summaryGrid}>
              <Pressable
                onPress={() => navigateModule("tasks", "tasks")}
                style={[
                  styles.summaryCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <View style={styles.summaryCardTop}>
                  <View
                    style={[
                      styles.iconCircle,
                      { backgroundColor: palette.primaryContainer },
                    ]}
                  >
                    <Ionicons name="checkbox-outline" size={18} color={palette.primary} />
                  </View>
                  {(todaySummary?.overdueTasksCount || 0) > 0 ? (
                    <View
                      style={[
                        styles.badgePill,
                        { backgroundColor: palette.errorContainer },
                      ]}
                    >
                      <Text style={[styles.badgeText, { color: palette.onErrorContainer }]}>
                        {todaySummary?.overdueTasksCount} overdue
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text style={[styles.summaryValue, { color: palette.onSurface }]}>
                  {todaySummary?.tasksCompletedToday ?? 0}/{todaySummary?.tasksDueToday ?? 0}
                </Text>
                <Text style={[styles.summaryLabel, { color: palette.onSurfaceVariant }]}>
                  Today's Tasks
                </Text>
                <Text style={[styles.summarySub, { color: palette.onSurfaceVariant }]}>
                  {dashSummary?.tasks?.pending ?? 0} pending overall
                </Text>
              </Pressable>

              <Pressable
                onPress={() => navigateModule("routines", "routines")}
                style={[
                  styles.summaryCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <View style={styles.summaryCardTop}>
                  <View
                    style={[
                      styles.iconCircle,
                      { backgroundColor: palette.tertiaryContainer },
                    ]}
                  >
                    <Ionicons name="repeat-outline" size={18} color={palette.tertiary} />
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={palette.onSurfaceVariant} />
                </View>
                <Text style={[styles.summaryValue, { color: palette.onSurface }]}>
                  {dashSummary?.routines?.completedToday ?? 0}/
                  {todaySummary?.routinesDueToday ?? dashSummary?.routines?.dueToday ?? 0}
                </Text>
                <Text style={[styles.summaryLabel, { color: palette.onSurfaceVariant }]}>
                  Routines Due
                </Text>
                <Text style={[styles.summarySub, { color: palette.onSurfaceVariant }]}>
                  {dashSummary?.routines?.totalActive ?? 0} active habits
                </Text>
              </Pressable>

              <Pressable
                onPress={() => navigateModule("finance", "finance")}
                style={[
                  styles.summaryCardWide,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <View style={styles.summaryWideLeft}>
                  <View
                    style={[
                      styles.iconCircle,
                      { backgroundColor: palette.secondaryContainer },
                    ]}
                  >
                    <Ionicons
                      name="calendar-outline"
                      size={18}
                      color={palette.onSecondaryContainer}
                    />
                  </View>
                  <View style={styles.summaryWideText}>
                    <Text style={[styles.summaryLabel, { color: palette.onSurfaceVariant }]}>
                      Financial Reminders & Balance
                    </Text>
                    <Text style={[styles.summaryWideValue, { color: palette.onSurface }]}>
                      {todaySummary?.financialRemindersCount ?? 0} due · {currency}{" "}
                      {(dashSummary?.finance?.totalBalance ?? 0).toLocaleString()}
                    </Text>
                  </View>
                </View>
                <Ionicons name="chevron-forward" size={18} color={palette.onSurfaceVariant} />
              </Pressable>
            </View>

            {/* Quick Navigation Modules */}
            <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
              Quick Access
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.moduleRow}
            >
              {[
                {
                  key: "tasks",
                  label: "Tasks",
                  count: dashSummary?.tasks?.pending,
                  icon: "checkmark-done-outline" as const,
                },
                {
                  key: "notes",
                  label: "Notes & Ideas",
                  count:
                    (dashSummary?.notes?.notesCount ?? 0) +
                    (dashSummary?.ideas?.ideasCount ?? 0),
                  icon: "document-text-outline" as const,
                },
                {
                  key: "routines",
                  label: "Routines",
                  count: dashSummary?.routines?.totalActive,
                  icon: "flame-outline" as const,
                },
                {
                  key: "documents",
                  label: "Documents",
                  count: dashSummary?.life?.documentsCount,
                  icon: "folder-open-outline" as const,
                },
                {
                  key: "custom-sections",
                  label: "Systems",
                  count: dashSummary?.customSections?.count,
                  icon: "grid-outline" as const,
                },
              ].map((mod) => (
                <Pressable
                  key={mod.key}
                  onPress={() => navigateModule(mod.key, mod.key)}
                  style={[
                    styles.moduleChip,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons name={mod.icon} size={16} color={palette.primary} />
                  <Text style={[styles.moduleChipText, { color: palette.onSurface }]}>
                    {mod.label}
                  </Text>
                  {typeof mod.count === "number" ? (
                    <View
                      style={[
                        styles.moduleCountBadge,
                        { backgroundColor: palette.surfaceContainerHighest },
                      ]}
                    >
                      <Text style={[styles.moduleCountText, { color: palette.onSurfaceVariant }]}>
                        {mod.count}
                      </Text>
                    </View>
                  ) : null}
                </Pressable>
              ))}
            </ScrollView>

            {/* Today's Tasks Preview */}
            <View style={styles.sectionHeaderRow}>
              <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
                Today's Tasks
              </Text>
              <Pressable
                onPress={() => navigateModule("tasks", "tasks")}
                style={styles.seeAllBtn}
              >
                <Text style={[styles.seeAllText, { color: palette.primary }]}>View all</Text>
              </Pressable>
            </View>

            {todayTasks.length === 0 ? (
              <View
                style={[
                  styles.emptyCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Ionicons name="checkmark-circle-outline" size={24} color={palette.success} />
                <Text style={[styles.emptyCardText, { color: palette.onSurfaceVariant }]}>
                  No tasks scheduled for today. Use quick add above!
                </Text>
              </View>
            ) : (
              todayTasks.slice(0, 5).map((task) => {
                const done = isTaskDoneStatus(task.status);
                const busy = togglingTaskId === task._id;
                return (
                  <Pressable
                    key={task._id}
                    onPress={() => void handleToggleTodayTask(task)}
                    style={[
                      styles.itemRowCard,
                      {
                        backgroundColor: palette.surfaceContainerLow,
                        borderColor: palette.outlineVariant,
                      },
                    ]}
                  >
                    <View style={styles.itemRowLeft}>
                      {busy ? (
                        <ActivityIndicator size="small" color={palette.primary} />
                      ) : (
                        <Ionicons
                          name={done ? "checkmark-circle" : "ellipse-outline"}
                          size={22}
                          color={done ? palette.success : palette.primary}
                        />
                      )}
                      <View style={styles.itemTextWrap}>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.itemTitle,
                            {
                              color: done ? palette.onSurfaceVariant : palette.onSurface,
                              textDecorationLine: done ? "line-through" : "none",
                            },
                          ]}
                        >
                          {task.title}
                        </Text>
                        <Text style={[styles.itemMeta, { color: palette.onSurfaceVariant }]}>
                          {task.status} · {task.priority || "Medium"}
                        </Text>
                      </View>
                    </View>
                  </Pressable>
                );
              })
            )}

            {/* Today's Routines Preview */}
            <View style={styles.sectionHeaderRow}>
              <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
                Today's Routines
              </Text>
              <Pressable
                onPress={() => navigateModule("routines", "routines")}
                style={styles.seeAllBtn}
              >
                <Text style={[styles.seeAllText, { color: palette.primary }]}>Open</Text>
              </Pressable>
            </View>

            {todayRoutines.length === 0 ? (
              <View
                style={[
                  styles.emptyCard,
                  {
                    backgroundColor: palette.surfaceContainerLow,
                    borderColor: palette.outlineVariant,
                  },
                ]}
              >
                <Ionicons name="repeat-outline" size={22} color={palette.onSurfaceVariant} />
                <Text style={[styles.emptyCardText, { color: palette.onSurfaceVariant }]}>
                  No routines due today.
                </Text>
              </View>
            ) : (
              todayRoutines.slice(0, 4).map((routine) => {
                const items = routine.items || [];
                const doneCount = items.filter((i) => i.isCompleted).length;
                return (
                  <Pressable
                    key={routine._id}
                    onPress={() => navigateModule("routines", "routines")}
                    style={[
                      styles.itemRowCard,
                      {
                        backgroundColor: palette.surfaceContainerLow,
                        borderColor: palette.outlineVariant,
                      },
                    ]}
                  >
                    <View style={styles.itemRowLeft}>
                      <Ionicons name="flame-outline" size={20} color={palette.warning} />
                      <View style={styles.itemTextWrap}>
                        <Text
                          numberOfLines={1}
                          style={[styles.itemTitle, { color: palette.onSurface }]}
                        >
                          {getRoutineDisplayName(routine)}
                        </Text>
                        <Text style={[styles.itemMeta, { color: palette.onSurfaceVariant }]}>
                          {routine.startTime ? `${routine.startTime} · ` : ""}
                          {items.length > 0
                            ? `${doneCount}/${items.length} steps`
                            : "Tap to complete"}
                        </Text>
                      </View>
                    </View>
                    <Ionicons name="chevron-forward" size={16} color={palette.onSurfaceVariant} />
                  </Pressable>
                );
              })
            )}

            {/* Financial Reminders Preview */}
            {financialReminders.length > 0 ? (
              <>
                <View style={styles.sectionHeaderRow}>
                  <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
                    Financial Reminders
                  </Text>
                  <Pressable
                    onPress={() => navigateModule("finance", "finance")}
                    style={styles.seeAllBtn}
                  >
                    <Text style={[styles.seeAllText, { color: palette.primary }]}>Manage</Text>
                  </Pressable>
                </View>

                {financialReminders.slice(0, 4).map((fr) => (
                  <Pressable
                    key={fr._id}
                    onPress={() => navigateModule("finance", "finance")}
                    style={[
                      styles.itemRowCard,
                      {
                        backgroundColor: palette.surfaceContainerLow,
                        borderColor: fr.isOverdue ? palette.error : palette.outlineVariant,
                      },
                    ]}
                  >
                    <View style={styles.itemRowLeft}>
                      <Ionicons
                        name="wallet-outline"
                        size={20}
                        color={fr.isOverdue ? palette.error : palette.primary}
                      />
                      <View style={styles.itemTextWrap}>
                        <Text
                          numberOfLines={1}
                          style={[styles.itemTitle, { color: palette.onSurface }]}
                        >
                          {fr.title}
                        </Text>
                        <Text style={[styles.itemMeta, { color: palette.onSurfaceVariant }]}>
                          {fr.category} · Due {formatDueDateShort(fr.nextDueDate)}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.finRight}>
                      <Text style={[styles.finAmount, { color: palette.onSurface }]}>
                        {currency} {Number(fr.amount || 0).toLocaleString()}
                      </Text>
                      {fr.isOverdue ? (
                        <Text style={[styles.overdueTag, { color: palette.error }]}>Overdue</Text>
                      ) : null}
                    </View>
                  </Pressable>
                ))}
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
    gap: 12,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 12,
    marginBottom: 4,
  },
  headerTextWrap: {
    flex: 1,
  },
  dateLabel: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.3,
    textTransform: "uppercase",
    marginBottom: 2,
  },
  greetingTitle: {
    fontSize: 24,
    fontWeight: "700",
  },
  workspacePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 150,
  },
  workspacePillText: {
    fontSize: 12,
    fontWeight: "600",
  },
  quickAddCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
    minHeight: 52,
  },
  quickAddInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 6,
  },
  quickAddBtn: {
    minWidth: 56,
    minHeight: 40,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  quickAddBtnText: {
    fontSize: 14,
    fontWeight: "700",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "500",
  },
  retryBtn: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  retryText: {
    fontSize: 13,
    fontWeight: "700",
  },
  loadingWrap: {
    paddingVertical: 48,
    alignItems: "center",
    gap: 10,
  },
  loadingText: {
    fontSize: 14,
  },
  summaryGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  summaryCard: {
    flex: 1,
    minWidth: "46%",
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 6,
  },
  summaryCardTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  iconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  badgePill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "700",
  },
  summaryValue: {
    fontSize: 22,
    fontWeight: "700",
    marginTop: 4,
  },
  summaryLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
  summarySub: {
    fontSize: 12,
  },
  summaryCardWide: {
    width: "100%",
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 64,
  },
  summaryWideLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  summaryWideText: {
    flex: 1,
    gap: 2,
  },
  summaryWideValue: {
    fontSize: 16,
    fontWeight: "700",
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 6,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "700",
  },
  seeAllBtn: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  seeAllText: {
    fontSize: 13,
    fontWeight: "600",
  },
  moduleRow: {
    gap: 8,
    paddingVertical: 4,
  },
  moduleChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
  },
  moduleChipText: {
    fontSize: 13,
    fontWeight: "600",
  },
  moduleCountBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
  },
  moduleCountText: {
    fontSize: 11,
    fontWeight: "700",
  },
  emptyCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  emptyCardText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  itemRowCard: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  itemRowLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  itemTextWrap: {
    flex: 1,
    gap: 2,
  },
  itemTitle: {
    fontSize: 15,
    fontWeight: "600",
  },
  itemMeta: {
    fontSize: 12,
  },
  finRight: {
    alignItems: "flex-end",
  },
  finAmount: {
    fontSize: 14,
    fontWeight: "700",
  },
  overdueTag: {
    fontSize: 11,
    fontWeight: "700",
  },
});
