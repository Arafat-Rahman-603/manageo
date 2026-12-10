import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { getNotificationsList, markAllNotificationsRead } from "../services/api";
import { useStitchTheme } from "../theme/stitch";
import type { NotificationDTO } from "../types/manageo";
import { formatDayLabel, formatMessageTime } from "../utils/format";

interface RawNotification extends Partial<NotificationDTO> {
  id?: string;
  date?: string;
  priority?: string;
}

export interface NotificationsScreenProps {
  onUnreadCountChange?: (count: number) => void;
}

function getNotificationKey(item: RawNotification, index: number): string {
  return String(item._id || item.id || `notif-${index}`);
}

function getNotificationTimestamp(item: RawNotification): string {
  return item.createdAt || item.date || "";
}

function getNotificationIcon(type?: string): keyof typeof Ionicons.glyphMap {
  const normalized = (type || "").toLowerCase();
  if (normalized.includes("task")) return "checkbox-outline";
  if (normalized.includes("routine")) return "repeat-outline";
  if (normalized.includes("finance") || normalized.includes("invoice") || normalized.includes("money")) {
    return "wallet-outline";
  }
  if (normalized.includes("support") || normalized.includes("ticket")) return "help-buoy-outline";
  if (normalized.includes("workspace") || normalized.includes("invite")) return "people-outline";
  if (normalized.includes("message") || normalized.includes("call")) return "chatbubble-ellipses-outline";
  return "notifications-outline";
}

export function NotificationsScreen({ onUnreadCountChange }: NotificationsScreenProps) {
  const { palette } = useStitchTheme();
  const [items, setItems] = useState<RawNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [markingRead, setMarkingRead] = useState(false);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [error, setError] = useState<string | null>(null);

  const loadNotifications = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const list = (await getNotificationsList()) as RawNotification[];
        setItems(list);
        const unreadCount = list.filter((n) => !n.read).length;
        onUnreadCountChange?.(unreadCount);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load notifications.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [onUnreadCountChange]
  );

  useEffect(() => {
    void loadNotifications(false);
  }, [loadNotifications]);

  const unreadCount = useMemo(() => items.filter((n) => !n.read).length, [items]);

  const visibleItems = useMemo(() => {
    if (filter === "unread") return items.filter((n) => !n.read);
    return items;
  }, [items, filter]);

  const handleMarkAllRead = async () => {
    if (unreadCount === 0 || markingRead) return;
    setMarkingRead(true);
    setError(null);
    try {
      await markAllNotificationsRead();
      setItems((prev) => prev.map((n) => ({ ...n, read: true })));
      onUnreadCountChange?.(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mark notifications as read.");
    } finally {
      setMarkingRead(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: palette.background }]}>
      <View
        style={[
          styles.toolbar,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderBottomColor: palette.outlineVariant,
          },
        ]}
      >
        <View style={styles.filterRow}>
          {(["all", "unread"] as const).map((key) => {
            const active = filter === key;
            return (
              <Pressable
                key={key}
                onPress={() => setFilter(key)}
                style={[
                  styles.filterPill,
                  {
                    backgroundColor: active ? palette.primary : palette.surfaceContainer,
                    borderColor: active ? palette.primary : palette.outlineVariant,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterText,
                    { color: active ? palette.onPrimary : palette.onSurfaceVariant },
                  ]}
                >
                  {key === "all" ? `All (${items.length})` : `Unread (${unreadCount})`}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Pressable
          onPress={() => void handleMarkAllRead()}
          disabled={unreadCount === 0 || markingRead}
          style={[
            styles.markAllBtn,
            {
              backgroundColor:
                unreadCount > 0 ? palette.primaryContainer : palette.surfaceContainer,
              borderColor: unreadCount > 0 ? palette.primary : palette.outlineVariant,
              opacity: unreadCount === 0 ? 0.55 : 1,
            },
          ]}
        >
          {markingRead ? (
            <ActivityIndicator size="small" color={palette.primary} />
          ) : (
            <>
              <Ionicons name="checkmark-done-outline" size={16} color={palette.primary} />
              <Text style={[styles.markAllText, { color: palette.onPrimaryContainer }]}>
                Mark all read
              </Text>
            </>
          )}
        </Pressable>
      </View>

      {error && (
        <View
          style={[
            styles.errorBanner,
            {
              backgroundColor: palette.errorContainer,
              borderColor: palette.error,
            },
          ]}
        >
          <Ionicons name="alert-circle-outline" size={16} color={palette.error} />
          <Text style={[styles.errorText, { color: palette.onErrorContainer }]}>{error}</Text>
        </View>
      )}

      {loading && !refreshing ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={palette.primary} />
        </View>
      ) : (
        <FlatList
          data={visibleItems}
          keyExtractor={getNotificationKey}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadNotifications(true)}
              tintColor={palette.primary}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons
                name="notifications-off-outline"
                size={38}
                color={palette.onSurfaceVariant}
              />
              <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                {filter === "unread" ? "All caught up" : "No notifications yet"}
              </Text>
              <Text style={[styles.emptySub, { color: palette.onSurfaceVariant }]}>
                Pull down to check for new reminders, workspace activity, and alerts.
              </Text>
            </View>
          }
          renderItem={({ item }) => {
            const isUnread = !item.read;
            const ts = getNotificationTimestamp(item);
            const dateLabel = ts ? `${formatDayLabel(ts)} · ${formatMessageTime(ts)}` : "";
            return (
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: isUnread
                      ? palette.surfaceContainer
                      : palette.surfaceContainerLow,
                    borderColor: isUnread ? palette.primary : palette.outlineVariant,
                  },
                ]}
              >
                <View
                  style={[
                    styles.iconBox,
                    {
                      backgroundColor: isUnread
                        ? palette.primaryContainer
                        : palette.surfaceContainerHigh,
                    },
                  ]}
                >
                  <Ionicons
                    name={getNotificationIcon(item.type)}
                    size={20}
                    color={isUnread ? palette.primary : palette.onSurfaceVariant}
                  />
                </View>

                <View style={styles.cardBody}>
                  <View style={styles.cardHeader}>
                    <Text style={[styles.cardTitle, { color: palette.onSurface }]} numberOfLines={2}>
                      {item.title || "Notification"}
                    </Text>
                    {isUnread && (
                      <View style={[styles.unreadDot, { backgroundColor: palette.primary }]} />
                    )}
                  </View>

                  {Boolean(item.message) && (
                    <Text style={[styles.cardMessage, { color: palette.onSurfaceVariant }]}>
                      {item.message}
                    </Text>
                  )}

                  <View style={styles.cardFooter}>
                    <View
                      style={[
                        styles.typeBadge,
                        { backgroundColor: palette.surfaceContainerHigh },
                      ]}
                    >
                      <Text style={[styles.typeBadgeText, { color: palette.onSurfaceVariant }]}>
                        {(item.type || "system").toUpperCase()}
                      </Text>
                    </View>
                    {Boolean(dateLabel) && (
                      <Text style={[styles.timeText, { color: palette.onSurfaceVariant }]}>
                        {dateLabel}
                      </Text>
                    )}
                  </View>
                </View>
              </View>
            );
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  filterRow: { flexDirection: "row", gap: 8 },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  filterText: { fontSize: 12, fontWeight: "700" },
  markAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    borderWidth: 1,
  },
  markAllText: { fontSize: 12, fontWeight: "700" },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 14,
    marginTop: 10,
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  errorText: { fontSize: 12, fontWeight: "600", flex: 1 },
  centered: { flex: 1, alignItems: "center", justifyContent: "center" },
  listContent: { padding: 14, gap: 10, paddingBottom: 28 },
  emptyBox: { alignItems: "center", paddingTop: 64, paddingHorizontal: 28, gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: "800" },
  emptySub: { fontSize: 13, textAlign: "center", lineHeight: 19 },
  card: {
    flexDirection: "row",
    gap: 12,
    borderWidth: 1,
    borderRadius: 16,
    padding: 13,
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  cardBody: { flex: 1, gap: 5 },
  cardHeader: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
  cardTitle: { fontSize: 14, fontWeight: "700", flex: 1 },
  unreadDot: { width: 9, height: 9, borderRadius: 5, marginTop: 4 },
  cardMessage: { fontSize: 13, lineHeight: 18 },
  cardFooter: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 2 },
  typeBadge: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  typeBadgeText: { fontSize: 10, fontWeight: "700" },
  timeText: { fontSize: 11 },
});
