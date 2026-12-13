import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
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
  createWorkspaceRole,
  getWorkspaceAnalytics,
  getWorkspaceAuditLogs,
  getWorkspaceInvitations,
  getWorkspaceMembers,
  getWorkspaceRoles,
  inviteWorkspaceMember,
} from "../services/api";
import { useStitchTheme } from "../theme/stitch";
import { formatDayLabel } from "../utils/format";

export type TeamWorkspaceTabKey = "performance" | "members" | "roles" | "audit";

export interface TeamWorkspaceScreenProps {
  workspaceId: string | null;
  workspaceName: string;
  initialTab?: TeamWorkspaceTabKey;
  onBack?: () => void;
}

interface AnalyticsSummary {
  overallCompletionRate?: number;
  overallOnTimeRate?: number;
  totalCompleted?: number;
  totalTasks?: number;
  totalPending?: number;
  totalOverdue?: number;
  topPerformerName?: string | null;
}

interface MemberPerfItem {
  userId: string;
  name: string;
  email?: string;
  role?: string;
  assignedCount?: number;
  completedCount?: number;
  completionRate?: number;
  onTimeRate?: number;
  productivityStatus?: string;
}

interface WorkspaceMemberItem {
  _id?: string;
  userId?: string;
  name?: string;
  email?: string;
  role?: string;
  customRoleName?: string;
  status?: string;
}

interface WorkspaceInvitationItem {
  _id?: string;
  email?: string;
  role?: string;
  token?: string;
  expiresAt?: string;
}

interface WorkspaceRoleItem {
  _id: string;
  name: string;
  description?: string;
  memberCount?: number;
}

interface AuditLogItem {
  _id: string;
  action: string;
  entityType: string;
  createdAt?: string;
  user?: { name?: string; email?: string };
}

export function TeamWorkspaceScreen({
  workspaceId,
  workspaceName,
  initialTab = "performance",
  onBack,
}: TeamWorkspaceScreenProps) {
  const { palette } = useStitchTheme();
  const [tab, setTab] = useState<TeamWorkspaceTabKey>(initialTab);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [perfMembers, setPerfMembers] = useState<MemberPerfItem[]>([]);
  const [members, setMembers] = useState<WorkspaceMemberItem[]>([]);
  const [invitations, setInvitations] = useState<WorkspaceInvitationItem[]>([]);
  const [roles, setRoles] = useState<WorkspaceRoleItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"member" | "admin" | "viewer">("member");
  const [inviting, setInviting] = useState(false);

  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [roleName, setRoleName] = useState("");
  const [roleDesc, setRoleDesc] = useState("");
  const [creatingRole, setCreatingRole] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadData = useCallback(
    async (isRefresh = false) => {
      if (!workspaceId) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const [analyticsRes, membersRes, invitesRes, rolesRes, auditRes] =
          await Promise.all([
            getWorkspaceAnalytics(workspaceId).catch(() => null),
            getWorkspaceMembers(workspaceId).catch(() => null),
            getWorkspaceInvitations(workspaceId).catch(() => null),
            getWorkspaceRoles(workspaceId).catch(() => null),
            getWorkspaceAuditLogs(workspaceId).catch(() => null),
          ]);

        const aData = (analyticsRes as { data?: { summary?: AnalyticsSummary; memberMetrics?: MemberPerfItem[] }; summary?: AnalyticsSummary; memberMetrics?: MemberPerfItem[] } | null);
        const sObj = aData?.data?.summary || aData?.summary || null;
        const mPerf = aData?.data?.memberMetrics || aData?.memberMetrics || [];
        setSummary(sObj);
        setPerfMembers(Array.isArray(mPerf) ? mPerf : []);

        const memTyped = membersRes as { members?: WorkspaceMemberItem[] } | null;
        setMembers(memTyped?.members || []);

        const invTyped = invitesRes as { invitations?: WorkspaceInvitationItem[] } | null;
        setInvitations(invTyped?.invitations || []);

        const roleTyped = rolesRes as { roles?: WorkspaceRoleItem[] } | null;
        setRoles(roleTyped?.roles || []);

        const logTyped = auditRes as { logs?: AuditLogItem[] } | null;
        setAuditLogs(logTyped?.logs || []);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Could not load workspace data."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [workspaceId]
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const handleInvite = async () => {
    if (!workspaceId || !inviteEmail.trim()) return;
    setInviting(true);
    try {
      await inviteWorkspaceMember(workspaceId, {
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      setInviteEmail("");
      setInviteOpen(false);
      Alert.alert("Invitation Sent", "Team workspace invitation has been created.");
      void loadData(true);
    } catch (err) {
      Alert.alert(
        "Invite Failed",
        err instanceof Error ? err.message : "Could not invite member."
      );
    } finally {
      setInviting(false);
    }
  };

  const handleCreateRole = async () => {
    if (!workspaceId || !roleName.trim()) return;
    setCreatingRole(true);
    try {
      await createWorkspaceRole(workspaceId, {
        name: roleName.trim(),
        description: roleDesc.trim() || undefined,
      });
      setRoleName("");
      setRoleDesc("");
      setRoleModalOpen(false);
      void loadData(true);
    } catch (err) {
      Alert.alert(
        "Create Role Failed",
        err instanceof Error ? err.message : "Could not create role."
      );
    } finally {
      setCreatingRole(false);
    }
  };

  const tabItems: Array<{ key: TeamWorkspaceTabKey; label: string }> = [
    { key: "performance", label: "Performance" },
    { key: "members", label: "Members" },
    { key: "roles", label: "Roles" },
    { key: "audit", label: "Audit" },
  ];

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
          <View style={styles.flex}>
            <Text style={[styles.title, { color: palette.onSurface }]} numberOfLines={1}>
              {workspaceName}
            </Text>
            <Text style={[styles.subtitle, { color: palette.onSurfaceVariant }]}>
              Team Workspace Suite
            </Text>
          </View>
        </View>

        {tab === "members" ? (
          <Pressable
            onPress={() => setInviteOpen(true)}
            style={[styles.actionPill, { backgroundColor: palette.primary }]}
          >
            <Ionicons name="person-add-outline" size={14} color={palette.onPrimary} />
            <Text style={[styles.actionPillText, { color: palette.onPrimary }]}>Invite</Text>
          </Pressable>
        ) : tab === "roles" ? (
          <Pressable
            onPress={() => setRoleModalOpen(true)}
            style={[styles.actionPill, { backgroundColor: palette.primary }]}
          >
            <Ionicons name="add" size={15} color={palette.onPrimary} />
            <Text style={[styles.actionPillText, { color: palette.onPrimary }]}>New Role</Text>
          </Pressable>
        ) : null}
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
        {tabItems.map((t) => {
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
              onRefresh={() => void loadData(true)}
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

          {tab === "performance" && (
            <View style={styles.section}>
              <View style={styles.kpiGrid}>
                <View
                  style={[
                    styles.kpiCard,
                    {
                      backgroundColor: palette.surfaceContainerLow,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Text style={[styles.kpiLabel, { color: palette.onSurfaceVariant }]}>
                    Completion Rate
                  </Text>
                  <Text style={[styles.kpiVal, { color: palette.primary }]}>
                    {summary?.overallCompletionRate ?? 0}%
                  </Text>
                </View>
                <View
                  style={[
                    styles.kpiCard,
                    {
                      backgroundColor: palette.surfaceContainerLow,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Text style={[styles.kpiLabel, { color: palette.onSurfaceVariant }]}>
                    On-Time Delivery
                  </Text>
                  <Text style={[styles.kpiVal, { color: palette.success }]}>
                    {summary?.overallOnTimeRate ?? 0}%
                  </Text>
                </View>
              </View>

              {summary?.topPerformerName ? (
                <View
                  style={[
                    styles.card,
                    {
                      backgroundColor: palette.primaryContainer,
                      borderColor: palette.primary,
                    },
                  ]}
                >
                  <Text style={[styles.cardTitle, { color: palette.onPrimaryContainer }]}>
                    Top Performer: {summary.topPerformerName}
                  </Text>
                </View>
              ) : null}

              {perfMembers.length === 0 ? (
                <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
                  No member task analytics recorded yet.
                </Text>
              ) : (
                perfMembers.map((m) => (
                  <View
                    key={m.userId}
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
                        {m.name}
                      </Text>
                      <Text style={[styles.badgeText, { color: palette.primary }]}>
                        {m.productivityStatus || "Active"}
                      </Text>
                    </View>
                    <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                      Completed {m.completedCount ?? 0}/{m.assignedCount ?? 0} · On-Time{" "}
                      {m.onTimeRate ?? 0}%
                    </Text>
                  </View>
                ))
              )}
            </View>
          )}

          {tab === "members" && (
            <View style={styles.section}>
              <Text style={[styles.sectionHeader, { color: palette.onSurfaceVariant }]}>
                ACTIVE MEMBERS ({members.length})
              </Text>
              {members.map((m, idx) => (
                <View
                  key={m._id || m.userId || String(idx)}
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
                      {m.name || "Member"}
                    </Text>
                    <View
                      style={[
                        styles.rolePill,
                        { backgroundColor: palette.primaryContainer },
                      ]}
                    >
                      <Text
                        style={[
                          styles.rolePillText,
                          { color: palette.onPrimaryContainer },
                        ]}
                      >
                        {(m.customRoleName || m.role || "member").toUpperCase()}
                      </Text>
                    </View>
                  </View>
                  {m.email ? (
                    <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                      {m.email}
                    </Text>
                  ) : null}
                </View>
              ))}

              {invitations.length > 0 && (
                <>
                  <Text
                    style={[
                      styles.sectionHeader,
                      { color: palette.onSurfaceVariant, marginTop: 10 },
                    ]}
                  >
                    PENDING INVITATIONS ({invitations.length})
                  </Text>
                  {invitations.map((inv, idx) => (
                    <View
                      key={inv._id || String(idx)}
                      style={[
                        styles.card,
                        {
                          backgroundColor: palette.surfaceContainer,
                          borderColor: palette.outlineVariant,
                        },
                      ]}
                    >
                      <Text style={[styles.cardTitle, { color: palette.onSurface }]}>
                        {inv.email || "Pending Invite"}
                      </Text>
                      <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                        Role: {inv.role || "member"}
                      </Text>
                    </View>
                  ))}
                </>
              )}
            </View>
          )}

          {tab === "roles" && (
            <View style={styles.section}>
              {roles.length === 0 ? (
                <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
                  No custom roles created yet. Tap New Role to add one.
                </Text>
              ) : (
                roles.map((r) => (
                  <View
                    key={r._id}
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
                        {r.name}
                      </Text>
                      <Text style={[styles.cardSub, { color: palette.primary }]}>
                        {r.memberCount ?? 0} assigned
                      </Text>
                    </View>
                    {r.description ? (
                      <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                        {r.description}
                      </Text>
                    ) : null}
                  </View>
                ))
              )}
            </View>
          )}

          {tab === "audit" && (
            <View style={styles.section}>
              {auditLogs.length === 0 ? (
                <Text style={[styles.emptyText, { color: palette.onSurfaceVariant }]}>
                  No workspace audit log activity recorded yet.
                </Text>
              ) : (
                auditLogs.map((log) => (
                  <View
                    key={log._id}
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
                        {log.action} · {log.entityType}
                      </Text>
                      {log.createdAt ? (
                        <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                          {formatDayLabel(log.createdAt)}
                        </Text>
                      ) : null}
                    </View>
                    <Text style={[styles.cardSub, { color: palette.onSurfaceVariant }]}>
                      By {log.user?.name || "System"}
                    </Text>
                  </View>
                ))
              )}
            </View>
          )}
        </ScrollView>
      )}

      {/* Invite Modal */}
      <Modal
        visible={inviteOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setInviteOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
              Invite Team Member
            </Text>
            <TextInput
              value={inviteEmail}
              onChangeText={setInviteEmail}
              placeholder="teammate@company.com"
              placeholderTextColor={palette.onSurfaceVariant}
              autoCapitalize="none"
              keyboardType="email-address"
              style={[
                styles.input,
                {
                  backgroundColor: palette.surfaceContainer,
                  borderColor: palette.outlineVariant,
                  color: palette.onSurface,
                },
              ]}
            />
            <View style={styles.roleRow}>
              {(["member", "admin", "viewer"] as const).map((r) => {
                const active = inviteRole === r;
                return (
                  <Pressable
                    key={r}
                    onPress={() => setInviteRole(r)}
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
                        { color: active ? palette.onPrimary : palette.onSurface },
                      ]}
                    >
                      {r.toUpperCase()}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setInviteOpen(false)}
                style={[styles.modalBtn, { backgroundColor: palette.surfaceContainer }]}
              >
                <Text style={[styles.modalBtnText, { color: palette.onSurface }]}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={() => void handleInvite()}
                disabled={inviting}
                style={[styles.modalBtn, { backgroundColor: palette.primary }]}
              >
                {inviting ? (
                  <ActivityIndicator size="small" color={palette.onPrimary} />
                ) : (
                  <Text style={[styles.modalBtnText, { color: palette.onPrimary }]}>Send Invite</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* New Role Modal */}
      <Modal
        visible={roleModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setRoleModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
              Create Custom Role
            </Text>
            <TextInput
              value={roleName}
              onChangeText={setRoleName}
              placeholder="Role name (e.g. Project Lead)"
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
            <TextInput
              value={roleDesc}
              onChangeText={setRoleDesc}
              placeholder="Optional description"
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
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setRoleModalOpen(false)}
                style={[styles.modalBtn, { backgroundColor: palette.surfaceContainer }]}
              >
                <Text style={[styles.modalBtnText, { color: palette.onSurface }]}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={() => void handleCreateRole()}
                disabled={creatingRole}
                style={[styles.modalBtn, { backgroundColor: palette.primary }]}
              >
                {creatingRole ? (
                  <ActivityIndicator size="small" color={palette.onPrimary} />
                ) : (
                  <Text style={[styles.modalBtnText, { color: palette.onPrimary }]}>Create</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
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
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: 1,
    gap: 10,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  backBtn: { padding: 4 },
  title: { fontSize: 17, fontWeight: "800" },
  subtitle: { fontSize: 11 },
  actionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  actionPillText: { fontSize: 12, fontWeight: "700" },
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
  section: { gap: 10 },
  sectionHeader: { fontSize: 11, fontWeight: "800", letterSpacing: 0.6 },
  kpiGrid: { flexDirection: "row", gap: 10 },
  kpiCard: { flex: 1, borderWidth: 1, borderRadius: 14, padding: 12, gap: 4 },
  kpiLabel: { fontSize: 11, fontWeight: "600" },
  kpiVal: { fontSize: 22, fontWeight: "800" },
  card: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 5 },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  cardTitle: { fontSize: 14, fontWeight: "700", flex: 1 },
  cardSub: { fontSize: 12 },
  badgeText: { fontSize: 11, fontWeight: "700" },
  rolePill: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 },
  rolePillText: { fontSize: 10, fontWeight: "800" },
  emptyText: { textAlign: "center", marginTop: 32, fontSize: 13 },
  errBox: { borderWidth: 1, borderRadius: 12, padding: 11, marginBottom: 10 },
  errText: { fontSize: 12, fontWeight: "600" },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.52)",
    justifyContent: "center",
    padding: 20,
  },
  modalCard: { borderWidth: 1, borderRadius: 18, padding: 16, gap: 12 },
  modalTitle: { fontSize: 16, fontWeight: "800" },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  roleRow: { flexDirection: "row", gap: 8 },
  modalActions: { flexDirection: "row", gap: 10, marginTop: 4 },
  modalBtn: { flex: 1, borderRadius: 12, paddingVertical: 11, alignItems: "center" },
  modalBtnText: { fontSize: 13, fontWeight: "700" },
});
