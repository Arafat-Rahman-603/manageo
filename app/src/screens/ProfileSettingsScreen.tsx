import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  getUpgradeRequests,
  getUserProfile,
  logout,
  submitUpgradeRequest,
  updateUserProfile,
} from "../services/api";
import { useStitchTheme } from "../theme/stitch";
import type { CommUser } from "../types/comm";
import type { UpgradeRequestDTO } from "../types/manageo";
import { formatDayLabel } from "../utils/format";

interface ProfileUserShape {
  name?: string;
  email?: string;
  preferences?: {
    currency?: string;
    timezone?: string;
    language?: string;
  };
  subscription?: {
    plan?: string;
    status?: string;
  };
}

export interface ProfileSettingsScreenProps {
  currentUser?: CommUser | null;
  initialSection?: "profile" | "settings";
  floatingChatEnabled?: boolean;
  onToggleFloatingChat?: (enabled: boolean) => void;
  onOpenSoundSettings?: () => void;
  onLogout?: () => void;
  onProfileUpdated?: (name: string) => void;
}

const CURRENCY_PRESETS = ["USD", "BDT", "EUR", "GBP"];
const TIMEZONE_PRESETS = ["UTC", "Asia/Dhaka", "America/New_York", "Europe/London"];

export function ProfileSettingsScreen({
  currentUser,
  initialSection = "profile",
  floatingChatEnabled = true,
  onToggleFloatingChat,
  onOpenSoundSettings,
  onLogout,
  onProfileUpdated,
}: ProfileSettingsScreenProps) {
  const { mode, palette, setMode } = useStitchTheme();
  const [section, setSection] = useState<"profile" | "settings">(initialSection);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [name, setName] = useState(currentUser?.name || "");
  const [email, setEmail] = useState(currentUser?.email || "");
  const [currency, setCurrency] = useState("USD");
  const [timezone, setTimezone] = useState("UTC");
  const [language, setLanguage] = useState<"en" | "bn">("en");
  const [plan, setPlan] = useState("free");
  const [planStatus, setPlanStatus] = useState("active");

  const [savingProfile, setSavingProfile] = useState(false);
  const [savingLang, setSavingLang] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [upgradeRequests, setUpgradeRequests] = useState<UpgradeRequestDTO[]>([]);
  const [requestedPlan, setRequestedPlan] = useState<"pro" | "enterprise">("pro");
  const [upgradeNote, setUpgradeNote] = useState("");
  const [submittingUpgrade, setSubmittingUpgrade] = useState(false);

  const loadAll = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const [profileRes, reqRes] = await Promise.all([
        getUserProfile(),
        getUpgradeRequests().catch(() => ({ requests: [] as UpgradeRequestDTO[] })),
      ]);
      const userObj = ((profileRes.user as ProfileUserShape | undefined) ||
        (profileRes as ProfileUserShape)) as ProfileUserShape;
      if (userObj.name) setName(userObj.name);
      if (userObj.email) setEmail(userObj.email);
      if (userObj.preferences?.currency) setCurrency(userObj.preferences.currency);
      if (userObj.preferences?.timezone) setTimezone(userObj.preferences.timezone);
      if (userObj.preferences?.language === "bn") setLanguage("bn");
      else if (userObj.preferences?.language === "en") setLanguage("en");
      if (userObj.subscription?.plan) setPlan(userObj.subscription.plan);
      if (userObj.subscription?.status) setPlanStatus(userObj.subscription.status);
      setUpgradeRequests(reqRes.requests || []);
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Could not load profile details.",
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const handleSaveProfile = async () => {
    if (!name.trim()) {
      setStatusBanner({ type: "error", text: "Display name cannot be empty." });
      return;
    }
    const cleanCurrency = currency.trim().toUpperCase().slice(0, 3) || "USD";
    setSavingProfile(true);
    setStatusBanner(null);
    try {
      await updateUserProfile({
        name: name.trim(),
        currency: cleanCurrency,
        timezone: timezone.trim() || "UTC",
      });
      setCurrency(cleanCurrency);
      onProfileUpdated?.(name.trim());
      setStatusBanner({ type: "success", text: "Profile preferences saved." });
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Could not update profile.",
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSwitchLanguage = async (nextLang: "en" | "bn") => {
    if (nextLang === language || savingLang) return;
    setSavingLang(true);
    setStatusBanner(null);
    try {
      await updateUserProfile({ language: nextLang });
      setLanguage(nextLang);
      setStatusBanner({
        type: "success",
        text: nextLang === "bn" ? "Language switched to বাংলা (bn)." : "Language switched to English (en).",
      });
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Could not update language.",
      });
    } finally {
      setSavingLang(false);
    }
  };

  const handleRequestUpgrade = async () => {
    setSubmittingUpgrade(true);
    setStatusBanner(null);
    try {
      const res = await submitUpgradeRequest({
        requestedPlan,
        note: upgradeNote.trim() || undefined,
      });
      if (res.request) {
        setUpgradeRequests((prev) => [res.request, ...prev]);
      }
      setUpgradeNote("");
      setStatusBanner({
        type: "success",
        text: `Upgrade request for ${requestedPlan.toUpperCase()} submitted.`,
      });
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Could not submit upgrade request.",
      });
    } finally {
      setSubmittingUpgrade(false);
    }
  };

  const handleLogoutPress = async () => {
    if (onLogout) {
      onLogout();
    } else {
      await logout();
    }
  };

  const getBadgeStyle = (status: string) => {
    const s = status.toLowerCase();
    if (s === "approved") return { bg: palette.primaryContainer, fg: palette.success };
    if (s === "rejected") return { bg: palette.errorContainer, fg: palette.error };
    return { bg: palette.secondaryContainer, fg: palette.warning };
  };

  if (loading && !refreshing) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <ActivityIndicator size="large" color={palette.primary} />
      </View>
    );
  }

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: palette.background }]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void loadAll(true)}
          tintColor={palette.primary}
        />
      }
    >
      <View style={styles.toggleRow}>
        {(
          [
            { key: "profile", label: "Profile & Plan" },
            { key: "settings", label: "App & Sound Settings" },
          ] as const
        ).map((tab) => {
          const active = section === tab.key;
          return (
            <Pressable
              key={tab.key}
              onPress={() => setSection(tab.key)}
              style={[
                styles.segmentBtn,
                {
                  backgroundColor: active ? palette.primary : palette.surfaceContainerLow,
                  borderColor: active ? palette.primary : palette.outlineVariant,
                },
              ]}
            >
              <Text
                style={[
                  styles.segmentText,
                  { color: active ? palette.onPrimary : palette.onSurfaceVariant },
                ]}
              >
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {statusBanner && (
        <View
          style={[
            styles.banner,
            {
              backgroundColor:
                statusBanner.type === "error"
                  ? palette.errorContainer
                  : palette.primaryContainer,
              borderColor:
                statusBanner.type === "error" ? palette.error : palette.primary,
            },
          ]}
        >
          <Ionicons
            name={
              statusBanner.type === "error"
                ? "alert-circle-outline"
                : "checkmark-circle-outline"
            }
            size={16}
            color={statusBanner.type === "error" ? palette.error : palette.primary}
          />
          <Text
            style={[
              styles.bannerText,
              {
                color:
                  statusBanner.type === "error"
                    ? palette.onErrorContainer
                    : palette.onPrimaryContainer,
              },
            ]}
          >
            {statusBanner.text}
          </Text>
        </View>
      )}

      {/* Profile Editor Card */}
      {section === "profile" && (
      <View
        style={[
          styles.card,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderColor: palette.outlineVariant,
          },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>Profile & Region</Text>
        {Boolean(email) && (
          <Text style={[styles.emailText, { color: palette.onSurfaceVariant }]}>{email}</Text>
        )}

        <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Name</Text>
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Your full name"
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

        <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Currency</Text>
        <View style={styles.chipRow}>
          {CURRENCY_PRESETS.map((code) => {
            const active = currency.toUpperCase() === code;
            return (
              <Pressable
                key={code}
                onPress={() => setCurrency(code)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? palette.primary : palette.surfaceContainer,
                    borderColor: active ? palette.primary : palette.outlineVariant,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: active ? palette.onPrimary : palette.onSurface },
                  ]}
                >
                  {code}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <TextInput
          value={currency}
          onChangeText={setCurrency}
          placeholder="3-letter code (e.g. USD)"
          placeholderTextColor={palette.onSurfaceVariant}
          autoCapitalize="characters"
          maxLength={3}
          style={[
            styles.input,
            {
              backgroundColor: palette.surfaceContainer,
              borderColor: palette.outlineVariant,
              color: palette.onSurface,
            },
          ]}
        />

        <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Timezone</Text>
        <View style={styles.chipRow}>
          {TIMEZONE_PRESETS.map((tz) => {
            const active = timezone === tz;
            return (
              <Pressable
                key={tz}
                onPress={() => setTimezone(tz)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? palette.primary : palette.surfaceContainer,
                    borderColor: active ? palette.primary : palette.outlineVariant,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: active ? palette.onPrimary : palette.onSurface },
                  ]}
                >
                  {tz}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <TextInput
          value={timezone}
          onChangeText={setTimezone}
          placeholder="IANA timezone (e.g. Asia/Dhaka)"
          placeholderTextColor={palette.onSurfaceVariant}
          autoCapitalize="none"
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
          onPress={() => void handleSaveProfile()}
          disabled={savingProfile}
          style={[
            styles.primaryBtn,
            { backgroundColor: palette.primary, opacity: savingProfile ? 0.7 : 1 },
          ]}
        >
          {savingProfile ? (
            <ActivityIndicator size="small" color={palette.onPrimary} />
          ) : (
            <Text style={[styles.primaryBtnText, { color: palette.onPrimary }]}>
              Save Profile
            </Text>
          )}
        </Pressable>
      </View>
      )}

      {/* Appearance & Language Card */}
      {section === "settings" && (
      <View
        style={[
          styles.card,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderColor: palette.outlineVariant,
          },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
          Stitch Theme & Language
        </Text>

        <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Appearance</Text>
        <View style={styles.toggleRow}>
          {(
            [
              { key: "dark", label: "Stitch Dark", icon: "moon" },
              { key: "light", label: "Stitch Light", icon: "sunny" },
            ] as const
          ).map((opt) => {
            const active = mode === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => setMode(opt.key)}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: active ? palette.primary : palette.surfaceContainer,
                    borderColor: active ? palette.primary : palette.outlineVariant,
                  },
                ]}
              >
                <Ionicons
                  name={opt.icon}
                  size={16}
                  color={active ? palette.onPrimary : palette.onSurfaceVariant}
                />
                <Text
                  style={[
                    styles.segmentText,
                    { color: active ? palette.onPrimary : palette.onSurface },
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Language</Text>
        <View style={styles.toggleRow}>
          {(
            [
              { key: "en", label: "English (EN)" },
              { key: "bn", label: "বাংলা (BN)" },
            ] as const
          ).map((opt) => {
            const active = language === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => void handleSwitchLanguage(opt.key)}
                disabled={savingLang}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: active ? palette.primary : palette.surfaceContainer,
                    borderColor: active ? palette.primary : palette.outlineVariant,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.segmentText,
                    { color: active ? palette.onPrimary : palette.onSurface },
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {onToggleFloatingChat && (
          <View style={{ marginTop: 8, gap: 6 }}>
            <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>
              Floating Quick Chat Button
            </Text>
            <View style={styles.toggleRow}>
              {(
                [
                  { val: true, label: "Show Floating Chat" },
                  { val: false, label: "Hide Floating Chat" },
                ] as const
              ).map((opt) => {
                const active = floatingChatEnabled === opt.val;
                return (
                  <Pressable
                    key={String(opt.val)}
                    onPress={() => onToggleFloatingChat(opt.val)}
                    style={[
                      styles.segmentBtn,
                      {
                        backgroundColor: active ? palette.primary : palette.surfaceContainer,
                        borderColor: active ? palette.primary : palette.outlineVariant,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.segmentText,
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
        )}

        {onOpenSoundSettings && (
          <Pressable
            onPress={onOpenSoundSettings}
            style={[
              styles.secondaryBtn,
              {
                backgroundColor: palette.primaryContainer,
                borderColor: palette.primary,
                marginTop: 6,
              },
            ]}
          >
            <Text style={[styles.secondaryBtnText, { color: palette.onPrimaryContainer }]}>
              Call Ringtone &amp; Notification Sound
            </Text>
          </Pressable>
        )}
      </View>
      )}

      {/* Plan & Upgrade Request Card */}
      {section === "profile" && (
      <View
        style={[
          styles.card,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderColor: palette.outlineVariant,
          },
        ]}
      >
        <View style={styles.planHeader}>
          <View>
            <Text style={[styles.sectionTitle, { color: palette.onSurface }]}>
              Plan & Upgrade Request
            </Text>
            <Text style={[styles.emailText, { color: palette.onSurfaceVariant }]}>
              Current subscription status: {planStatus}
            </Text>
          </View>
          <View style={[styles.planBadge, { backgroundColor: palette.primaryContainer }]}>
            <Text style={[styles.planBadgeText, { color: palette.onPrimaryContainer }]}>
              {plan.toUpperCase()}
            </Text>
          </View>
        </View>

        {upgradeRequests.length > 0 && (
          <View style={styles.reqList}>
            <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>
              Recent Upgrade Requests
            </Text>
            {upgradeRequests.map((req) => {
              const badge = getBadgeStyle(req.status || "pending");
              return (
                <View
                  key={req._id}
                  style={[
                    styles.reqItem,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <View style={styles.planHeader}>
                    <Text style={[styles.reqPlanTitle, { color: palette.onSurface }]}>
                      {(req.requestedPlan || "pro").toUpperCase()} Plan
                    </Text>
                    <View style={[styles.reqStatusBadge, { backgroundColor: badge.bg }]}>
                      <Text style={[styles.reqStatusText, { color: badge.fg }]}>
                        {(req.status || "pending").toUpperCase()}
                      </Text>
                    </View>
                  </View>
                  {Boolean(req.note) && (
                    <Text style={[styles.reqNote, { color: palette.onSurfaceVariant }]}>
                      {req.note}
                    </Text>
                  )}
                  {Boolean(req.reviewNote) && (
                    <Text style={[styles.reqNote, { color: palette.primary }]}>
                      Review: {req.reviewNote}
                    </Text>
                  )}
                  {Boolean(req.createdAt) && (
                    <Text style={[styles.reqDate, { color: palette.onSurfaceVariant }]}>
                      {formatDayLabel(req.createdAt!)}
                    </Text>
                  )}
                </View>
              );
            })}
          </View>
        )}

        <Text style={[styles.label, { color: palette.onSurfaceVariant }]}>Request Upgrade</Text>
        <View style={styles.toggleRow}>
          {(["pro", "enterprise"] as const).map((tier) => {
            const active = requestedPlan === tier;
            return (
              <Pressable
                key={tier}
                onPress={() => setRequestedPlan(tier)}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: active ? palette.primary : palette.surfaceContainer,
                    borderColor: active ? palette.primary : palette.outlineVariant,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.segmentText,
                    { color: active ? palette.onPrimary : palette.onSurface },
                  ]}
                >
                  {tier === "pro" ? "Pro" : "Enterprise"}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <TextInput
          value={upgradeNote}
          onChangeText={setUpgradeNote}
          placeholder="Optional note (team size, billing cycle, requirements)"
          placeholderTextColor={palette.onSurfaceVariant}
          multiline
          style={[
            styles.input,
            styles.noteInput,
            {
              backgroundColor: palette.surfaceContainer,
              borderColor: palette.outlineVariant,
              color: palette.onSurface,
            },
          ]}
        />

        <Pressable
          onPress={() => void handleRequestUpgrade()}
          disabled={submittingUpgrade}
          style={[
            styles.secondaryBtn,
            {
              backgroundColor: palette.primaryContainer,
              borderColor: palette.primary,
              opacity: submittingUpgrade ? 0.7 : 1,
            },
          ]}
        >
          {submittingUpgrade ? (
            <ActivityIndicator size="small" color={palette.primary} />
          ) : (
            <Text style={[styles.secondaryBtnText, { color: palette.onPrimaryContainer }]}>
              Submit Upgrade Request
            </Text>
          )}
        </Pressable>
      </View>
      )}

      {/* Log Out */}
      <Pressable
        onPress={() => void handleLogoutPress()}
        style={[
          styles.logoutBtn,
          {
            backgroundColor: palette.errorContainer,
            borderColor: palette.error,
          },
        ]}
      >
        <Ionicons name="log-out-outline" size={18} color={palette.error} />
        <Text style={[styles.logoutText, { color: palette.onErrorContainer }]}>Log Out</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, alignItems: "center", justifyContent: "center" },
  content: { padding: 14, gap: 14, paddingBottom: 36 },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    padding: 11,
  },
  bannerText: { fontSize: 12, fontWeight: "700", flex: 1 },
  card: {
    borderWidth: 1,
    borderRadius: 18,
    padding: 16,
    gap: 10,
  },
  sectionTitle: { fontSize: 16, fontWeight: "800" },
  emailText: { fontSize: 12 },
  label: { fontSize: 12, fontWeight: "700", marginTop: 4 },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  noteInput: { minHeight: 72, textAlignVertical: "top" },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  chipText: { fontSize: 11, fontWeight: "700" },
  toggleRow: { flexDirection: "row", gap: 8 },
  segmentBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
  },
  segmentText: { fontSize: 13, fontWeight: "700" },
  primaryBtn: {
    marginTop: 6,
    height: 46,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnText: { fontSize: 14, fontWeight: "700" },
  planHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  planBadge: { borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  planBadgeText: { fontSize: 11, fontWeight: "800" },
  reqList: { gap: 8 },
  reqItem: { borderWidth: 1, borderRadius: 12, padding: 11, gap: 4 },
  reqPlanTitle: { fontSize: 13, fontWeight: "700" },
  reqStatusBadge: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  reqStatusText: { fontSize: 10, fontWeight: "800" },
  reqNote: { fontSize: 12 },
  reqDate: { fontSize: 10 },
  secondaryBtn: {
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: { fontSize: 13, fontWeight: "700" },
  logoutBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
    height: 48,
  },
  logoutText: { fontSize: 14, fontWeight: "800" },
});
