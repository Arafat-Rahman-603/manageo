import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import { Ionicons } from "@expo/vector-icons";
import {
  deleteDocument,
  getAssetAuthHeaders,
  getAuthToken,
  getBaseUrl,
  getDocuments,
  uploadDocumentFile,
} from "../services/api";
import { useStitchTheme, type StitchPalette } from "../theme/stitch";
import type { DocumentDTO } from "../types/manageo";

export interface DocumentsScreenProps {
  palette?: StitchPalette;
  onBack?: () => void;
}

function formatFileSize(bytes?: number, formatted?: string): string {
  if (formatted) return formatted;
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function getFileTypeBadge(doc: DocumentDTO): string {
  const name = (doc.originalFilename || doc.title || "").toLowerCase();
  const mime = (doc.mimeType || "").toLowerCase();
  if (mime.includes("pdf") || name.endsWith(".pdf")) return "PDF";
  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|avif)$/i.test(name)) {
    return "IMAGE";
  }
  if (mime.includes("word") || /\.(docx?|rtf)$/i.test(name)) return "DOC";
  if (mime.includes("sheet") || mime.includes("excel") || /\.(xlsx?|csv)$/i.test(name)) {
    return "SHEET";
  }
  if (mime.startsWith("audio/")) return "AUDIO";
  if (mime.startsWith("video/")) return "VIDEO";
  return (doc.resourceType || "FILE").toUpperCase();
}

function getFileIcon(typeLabel: string): keyof typeof Ionicons.glyphMap {
  if (typeLabel === "PDF") return "document-text-outline";
  if (typeLabel === "IMAGE") return "image-outline";
  if (typeLabel === "SHEET") return "stats-chart-outline";
  if (typeLabel === "AUDIO") return "musical-notes-outline";
  if (typeLabel === "VIDEO") return "videocam-outline";
  return "document-attach-outline";
}

function buildPreviewUrl(doc: DocumentDTO): string | null {
  const baseUrl = getBaseUrl();
  const token = getAuthToken();
  if (doc.publicId) {
    const encodedPath = doc.publicId
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    const params = new URLSearchParams();
    if (doc.resourceType) params.set("resourceType", doc.resourceType);
    if (token) params.set("token", token);
    const qs = params.toString();
    return `${baseUrl}/api/assets/${encodedPath}${qs ? `?${qs}` : ""}`;
  }
  const rawDoc = doc as DocumentDTO & { fileUrl?: string };
  return rawDoc.fileUrl || null;
}

export function DocumentsScreen({ palette: propPalette, onBack }: DocumentsScreenProps) {
  const { palette: ctxPalette } = useStitchTheme();
  const palette = propPalette || ctxPalette;

  const [documents, setDocuments] = useState<DocumentDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const [previewDoc, setPreviewDoc] = useState<DocumentDTO | null>(null);

  const loadDocs = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const list = await getDocuments();
      setDocuments(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load documents.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadDocs(false);
  }, [loadDocs]);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter(
      (d) =>
        (d.title || "").toLowerCase().includes(q) ||
        (d.originalFilename || "").toLowerCase().includes(q) ||
        (d.mimeType || "").toLowerCase().includes(q)
    );
  }, [documents, search]);

  const handleUploadPick = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: "*/*",
        copyToCacheDirectory: true,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      setUploading(true);
      const uploaded = await uploadDocumentFile({
        uri: asset.uri,
        name: asset.name || "document",
        type: asset.mimeType || "application/octet-stream",
      });
      setDocuments((prev) => [uploaded, ...prev]);
    } catch (err) {
      Alert.alert(
        "Upload Failed",
        err instanceof Error ? err.message : "Could not upload document."
      );
    } finally {
      setUploading(false);
    }
  };

  const handleOpenPreview = async (doc: DocumentDTO) => {
    const typeLabel = getFileTypeBadge(doc);
    if (typeLabel === "IMAGE") {
      setPreviewDoc(doc);
      return;
    }
    const url = buildPreviewUrl(doc);
    if (!url) {
      Alert.alert("Preview Unavailable", "No asset path found for this document.");
      return;
    }
    try {
      const supported = await Linking.canOpenURL(url);
      if (supported) {
        await Linking.openURL(url);
      } else {
        Alert.alert("Cannot Open", "Your device cannot open this document URL.");
      }
    } catch (err) {
      Alert.alert(
        "Open Failed",
        err instanceof Error ? err.message : "Could not open document link."
      );
    }
  };

  const confirmDeleteDoc = (doc: DocumentDTO) => {
    const label = doc.title || doc.originalFilename || "this document";
    Alert.alert("Delete Document", `Delete "${label}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void (async () => {
            setBusyDocId(doc._id);
            try {
              await deleteDocument(doc._id);
              setDocuments((prev) => prev.filter((d) => d._id !== doc._id));
              if (previewDoc?._id === doc._id) {
                setPreviewDoc(null);
              }
            } catch (err) {
              Alert.alert(
                "Delete Failed",
                err instanceof Error ? err.message : "Could not delete document."
              );
            } finally {
              setBusyDocId(null);
            }
          })();
        },
      },
    ]);
  };

  const renderDocument = ({ item }: { item: DocumentDTO }) => {
    const typeLabel = getFileTypeBadge(item);
    const iconName = getFileIcon(typeLabel);
    const sizeText = formatFileSize(item.sizeBytes, item.sizeFormatted);
    const displayName = item.title || item.originalFilename || "Untitled Document";
    const isBusy = busyDocId === item._id;

    return (
      <Pressable
        onPress={() => void handleOpenPreview(item)}
        style={[
          styles.docCard,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderColor: palette.outlineVariant,
          },
        ]}
      >
        <View
          style={[
            styles.docIconWrap,
            { backgroundColor: palette.primaryContainer },
          ]}
        >
          <Ionicons name={iconName} size={22} color={palette.primary} />
        </View>

        <View style={styles.docInfo}>
          <Text numberOfLines={1} style={[styles.docTitle, { color: palette.onSurface }]}>
            {displayName}
          </Text>
          <View style={styles.badgesRow}>
            <View style={[styles.badge, { backgroundColor: palette.secondaryContainer }]}>
              <Text style={[styles.badgeText, { color: palette.onSecondaryContainer }]}>
                {typeLabel}
              </Text>
            </View>
            <View style={[styles.badge, { backgroundColor: palette.surfaceContainerHigh }]}>
              <Text style={[styles.badgeText, { color: palette.onSurfaceVariant }]}>
                {sizeText}
              </Text>
            </View>
          </View>
        </View>

        <Pressable
          onPress={() => void handleOpenPreview(item)}
          accessibilityLabel={`Preview ${displayName}`}
          style={styles.actionIconBtn}
        >
          <Ionicons name="open-outline" size={19} color={palette.primary} />
        </Pressable>

        <Pressable
          onPress={() => confirmDeleteDoc(item)}
          disabled={isBusy}
          accessibilityLabel={`Delete ${displayName}`}
          style={styles.actionIconBtn}
        >
          {isBusy ? (
            <ActivityIndicator size="small" color={palette.error} />
          ) : (
            <Ionicons name="trash-outline" size={19} color={palette.error} />
          )}
        </Pressable>
      </Pressable>
    );
  };

  const previewUrl = previewDoc ? buildPreviewUrl(previewDoc) : null;
  const authHeaders = getAssetAuthHeaders();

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
          <Text style={[styles.headerTitle, { color: palette.onSurface }]}>Documents</Text>
        </View>

        <Pressable
          onPress={() => void handleUploadPick()}
          disabled={uploading}
          style={[styles.uploadBtn, { backgroundColor: palette.primary }]}
        >
          {uploading ? (
            <ActivityIndicator size="small" color={palette.onPrimary} />
          ) : (
            <>
              <Ionicons name="cloud-upload-outline" size={18} color={palette.onPrimary} />
              <Text style={[styles.uploadBtnText, { color: palette.onPrimary }]}>Upload</Text>
            </>
          )}
        </Pressable>
      </View>

      {/* Search Bar */}
      <View style={styles.searchWrap}>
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
            placeholder="Search files..."
            placeholderTextColor={palette.onSurfaceVariant}
            style={[styles.searchInput, { color: palette.onSurface }]}
          />
          {search.length > 0 ? (
            <Pressable onPress={() => setSearch("")} style={styles.clearBtn}>
              <Ionicons name="close-circle" size={18} color={palette.onSurfaceVariant} />
            </Pressable>
          ) : null}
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

      {loading && documents.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={palette.primary} />
          <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
            Loading encrypted cloud documents...
          </Text>
        </View>
      ) : (
        <FlatList
          data={filteredDocs}
          keyExtractor={(item) => item._id}
          renderItem={renderDocument}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadDocs(true)}
              tintColor={palette.primary}
              colors={[palette.primary]}
            />
          }
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Ionicons name="folder-open-outline" size={40} color={palette.onSurfaceVariant} />
              <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                No documents found
              </Text>
              <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
                Tap Upload to store files privately via Cloudinary.
              </Text>
            </View>
          }
        />
      )}

      {/* Image Preview Modal */}
      <Modal
        visible={previewDoc !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewDoc(null)}
      >
        <View style={styles.previewBackdrop}>
          <SafeAreaView style={styles.previewSafe}>
            <View style={styles.previewTopBar}>
              <Text
                numberOfLines={1}
                style={[styles.previewTitle, { color: palette.onSurface }]}
              >
                {previewDoc?.title || previewDoc?.originalFilename || "Preview"}
              </Text>
              <View style={styles.previewActions}>
                {previewUrl ? (
                  <Pressable
                    onPress={() => void Linking.openURL(previewUrl)}
                    style={[
                      styles.previewActionBtn,
                      { backgroundColor: palette.primaryContainer },
                    ]}
                  >
                    <Ionicons
                      name="open-outline"
                      size={18}
                      color={palette.onPrimaryContainer}
                    />
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => setPreviewDoc(null)}
                  style={[
                    styles.previewActionBtn,
                    { backgroundColor: palette.surfaceContainerHigh },
                  ]}
                >
                  <Ionicons name="close" size={20} color={palette.onSurface} />
                </Pressable>
              </View>
            </View>

            <View style={styles.previewImageWrap}>
              {previewUrl ? (
                <Image
                  source={{
                    uri: previewUrl,
                    headers: authHeaders,
                  }}
                  resizeMode="contain"
                  style={styles.previewImage}
                />
              ) : null}
            </View>
          </SafeAreaView>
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
  uploadBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    minHeight: 44,
    borderRadius: 12,
  },
  uploadBtnText: {
    fontSize: 14,
    fontWeight: "700",
  },
  searchWrap: {
    paddingHorizontal: 16,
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
  docCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  docIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  docInfo: {
    flex: 1,
    gap: 4,
  },
  docTitle: {
    fontSize: 15,
    fontWeight: "600",
  },
  badgesRow: {
    flexDirection: "row",
    gap: 6,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "700",
  },
  actionIconBtn: {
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
  previewBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.88)",
  },
  previewSafe: {
    flex: 1,
  },
  previewTopBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 12,
  },
  previewTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: "700",
  },
  previewActions: {
    flexDirection: "row",
    gap: 8,
  },
  previewActionBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  previewImageWrap: {
    flex: 1,
    padding: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  previewImage: {
    width: "100%",
    height: "100%",
  },
});
