import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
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
  getAdminOverview,
  getAdminTickets,
  getAdminUpgradeRequests,
  reviewAdminUpgradeRequest,
} from "../services/api";
import { useStitchTheme } from "../theme/stitch";
import { formatDayLabel } from "../utils/format";

type AdminTab = "overview" | "upgrades" | "tickets";

interface AdminOverviewMetrics {
  totalUsers?: number;
  verifiedUsers?: number;
  adminUsers?: number;
  totalWorkspaces?: number;
  teamWorkspaces?: number;
  pendingUpgrades?: number;
  approvedUpgrades?: number;
  totalTasks?: number;
  proPlanUsers?: number;
}

interface AdminUpgradeItem {
  _id: string;
  requestedPlan?: string;
  status?: string;
  note?: string;
  createdAt?: string;
  requestedBy?: { name?: string; email?: string } | string;
}

interface AdminTicketItem {
  _id: string;
  ticketNumber?: string;
  subject?: string;
  status?: string;
  priority?: string;
  createdAt?: string;
}

export interface AdminPanelScreenProps {
  onBack?: () => void;
}

export function AdminPanelScreen({ onBack }: AdminPanelScreenProps) {
  const { palette } = useStitchTheme();
  const [tab, setTab] = useState<AdminTab>("overview");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [metrics, setMetrics] = useState<AdminOverviewMetrics>({});
  const [upgrades, setUpgrades] = useState<AdminUpgradeItem[]>([]);
  const [tickets, setTickets] = useState<AdminTicketItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAll = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [ov, upg, tkt] = await Promise.all([
        getAdminOverview(),
        getAdminUpgradeRequests(),
        getAdminTickets(),
      ]);
      const ovTyped = ov as { metrics?: AdminOverviewMetrics };
      setMetrics(ovTyped.metrics || {});

      const upgTyped = upg as { requests?: AdminUpgradeItem[] };
      setUpgrades(upgTyped.requests || []);

      const tktTyped = tkt as { tickets?: AdminTicketItem[] };
      setTickets(tktTyped.tickets || []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Platform Admin access required."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const handleReviewUpgrade = async (
    id: string,
    status: "approved" | "rejected"
  ) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await reviewAdminUpgradeRequest(id, { status });
      setUpgrades((prev) =>
        prev.map((u) => (u._id === id ? { ...u, status } : u))
      );
    } catch (err) {
      Alert.alert(
        "Review Failed",
        err instanceof Error ? err.message : "Could not update upgrade request."
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: palette.background }]}
      edges={onBack ? ["top"] : []}
    >
      <View style={[styles.header, { borderBottomColor: palette.outlineVariant }]}>
        <View style={styles.headerLeft}>
          {onBack && (
            <Pressable onPress={onBack} style={styles.backBtn}>
              <Ionicons name="arrow-back" size={20} color={palette.onSurface} />
            </Pressable>
          )}
          <View>
            <Text style={[styles.title, { color: palette.onSurface }]}>Admin Panel</Text>
            <Text style={[styles.subtitle, { color: palette.onSurfaceVariant }]}>
              Platform metrics, plan upgrades &amp; tickets
            </Text>
          </View>
        </View>
      </View>

      <View
        style={[
          styles.tabBar,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderBottomColor: palette.outlineVariant,
          },
        ]}
      >
        {(
          [
            { key: "overview", label: "Overview" },
            { key: "upgrades", label: `Upgrades (${upgrades.filter((u) => u.status === "pending").length})` },
            { key: "tickets", label: `Tickets (${tickets.length})` },
          ] as const
        ).map((t) => {
          const active = tab === t.key;
          return (
            <Pressable
              key={t.key}
              onPress={() => setTab(t.key)}
              style={[
                styles.tabBtn,
                {
                  backgroundColor: active ? palette.primary : palette.surfaceContainer,
                  borderColor: active ? palette.primary : palette.outlineVariant,
                },
              ]}
            >
              <Text
                style={[
                  styles.tabText,
                  { color: active ? palette.onPrimary : palette.onSurfaceVariant },
                ]}
              >
                {t.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {loading && !refreshing ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={palette.primary} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadAll(true)}
              tintColor={palette.primary}
            />
          }
        >
          {error && (
            <View
              style={[
                styles.errBox,
                {
                  backgroundColor: palette.errorContainer,
                  borderColor: palette.error,
                },
              ]}
            >
              <Text style={[styles.errText, { color: palette.onErrorContainer }]}>
                {error}
              </Text>
            </View>
          )}

          {tab === "overview" && (
            <View style={styles.kpiGrid}>
              {[
                { label: "Total Users", val: metrics.totalUsers ?? 0 },
                { label: "Verified", val: metrics.verifiedUsers ?? 0 },
                { label: "Workspaces", val: metrics.totalWorkspaces ?? 0 },
                { label: "Team Workspaces", val: metrics.teamWorkspaces ?? 0 },
                { label: "Pending Upgrades", val: metrics.pendingUpgrades ?? 0 },
                { label: "Pro Plan Users", val: metrics.proPlanUsers ?? 0 },
              ].map((stat) => (
                <View
                  key={stat.label}
                  style={[
                    styles.kpiCard,
                    {
                      backgroundColor: palette.surfaceContainerLow,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Text style={[styles.kpiLabel, { color: palette.onSurfaceVariant }]}>
                    {stat.label}
                  </Text>
                  <Text style={[styles.kpiVal, { color: palette.primary }]}>
                    {stat.val}
                  </Text>
                </View>
              ))}
            </View>
          )}

          {tab === "upgrades" && (
            <View style={styles.section}>
              {upgrades.length === 0 ? (
                <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
                  No plan upgrade requests found.
                </Text>
              ) : (
                upgrades.map((u) => {
                  const reqUser =
                    typeof u.requestedBy === "object" && u.requestedBy
                      ? u.requestedBy.name || u.requestedBy.email
                      : "User";
                  const isPending = u.status === "pending";
                  return (
                    <View
                      key={u._id}
                      style={[
                        styles.card,
                        {
                          backgroundColor: palette.surfaceContainerLow,
                          borderColor: palette.outlineVariant,
                        },
                      ]}
                    >
                      <View style={styles.rowBetween}>
                        <Text style={[styles.cardTitle, { color: palette.onSurface }]}>
                          {reqUser} · {(u.requestedPlan || "pro").toUpperCase()}
                        </Text>
                        <Text style={[styles.badgeText, { color: palette.primary }]}>
                          {(u.status || "pending").toUpperCase()}
                        </Text>
                      </View>
                      {u.note ? (
                        <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                          {u.note}
                        </Text>
                      ) : null}
                      {isPending && (
                        <View style={styles.btnRow}>
                          <Pressable
                            onPress={() => void handleReviewUpgrade(u._id, "approved")}
                            disabled={busyId === u._id}
                            style={[styles.btn, { backgroundColor: palette.primaryContainer }]}
                          >
                            <Text style={[styles.btnText, { color: palette.onPrimaryContainer }]}>
                              Approve
                            </Text>
                          </Pressable>
                          <Pressable
                            onPress={() => void handleReviewUpgrade(u._id, "rejected")}
                            disabled={busyId === u._id}
                            style={[styles.btn, { backgroundColor: palette.errorContainer }]}
                          >
                            <Text style={[styles.btnText, { color: palette.error }]}>
                              Reject
                            </Text>
                          </Pressable>
                        </View>
                      )}
                    </View>
                  );
                })
              )}
            </View>
          )}

          {tab === "tickets" && (
            <View style={styles.section}>
              {tickets.length === 0 ? (
                <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
                  No support tickets found.
                </Text>
              ) : (
                tickets.map((t) => (
                  <View
                    key={t._id}
                    style={[
                      styles.card,
                      {
                        backgroundColor: palette.surfaceContainerLow,
                        borderColor: palette.outlineVariant,
                      },
                    ]}
                  >
                    <View style={styles.rowBetween}>
                      <Text style={[styles.cardTitle, { color: palette.onSurface }]} numberOfLines={1}>
                        {t.subject || "Support Ticket"}
                      </Text>
                      <Text style={[styles.badgeText, { color: palette.primary }]}>
                        {(t.status || "open").toUpperCase()}
                      </Text>
                    </View>
                    <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                      {t.ticketNumber || ""} · Priority: {t.priority || "normal"}
                      {t.createdAt ? ` · ${formatDayLabel(t.createdAt)}` : ""}
                    </Text>
                  </View>
                ))
              )}
            </View>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: 1,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 10 },
  backBtn: { padding: 4 },
  title: { fontSize: 17, fontWeight: "800" },
  subtitle: { fontSize: 11 },
  tabBar: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: 1,
  },
  tabBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 7,
    alignItems: "center",
  },
  tabText: { fontSize: 11, fontWeight: "700" },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  scrollContent: { padding: 14, paddingBottom: 32 },
  kpiGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  kpiCard: { width: "48%", borderWidth: 1, borderRadius: 14, padding: 12, gap: 4 },
  kpiLabel: { fontSize: 11, fontWeight: "600" },
  kpiVal: { fontSize: 22, fontWeight: "800" },
  section: { gap: 10 },
  card: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 6 },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  cardTitle: { fontSize: 14, fontWeight: "700", flex: 1 },
  cardSub: { fontSize: 12 },
  badgeText: { fontSize: 10, fontWeight: "800" },
  btnRow: { flexDirection: "row", gap: 8, marginTop: 4 },
  btn: { flex: 1, borderRadius: 10, paddingVertical: 8, alignItems: "center" },
  btnText: { fontSize: 12, fontWeight: "700" },
  emptyText: { textAlign: "center", marginTop: 32, fontSize: 13 },
  errBox: { borderWidth: 1, borderRadius: 12, padding: 11, marginBottom: 10 },
  errText: { fontSize: 12, fontWeight: "600" },
});
