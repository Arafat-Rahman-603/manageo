import React, { useCallback, useEffect, useMemo, useState } from "react";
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
  createIdea,
  createNote,
  createNoteGroup,
  deleteIdea,
  deleteNote,
  getIdeas,
  getNoteGroups,
  getNotes,
  updateNote,
} from "../services/api";
import { useStitchTheme, type StitchPalette } from "../theme/stitch";
import type { IdeaDTO, NoteDTO, NoteGroupDTO } from "../types/manageo";

export interface NotesIdeasScreenProps {
  palette?: StitchPalette;
  initialTab?: SegmentTab;
  onBack?: () => void;
}

type SegmentTab = "notes" | "ideas";
type IdeaPriority = "Low" | "Medium" | "High";
type TimeframeOption = "This Week" | "This Month" | "This Quarter" | "Long Term";

const IDEA_PRIORITIES: IdeaPriority[] = ["Low", "Medium", "High"];
const TIMEFRAME_OPTIONS: TimeframeOption[] = [
  "This Week",
  "This Month",
  "This Quarter",
  "Long Term",
];

function computeTargetDateForTimeframe(tf: TimeframeOption): string {
  const d = new Date();
  if (tf === "This Week") d.setDate(d.getDate() + 7);
  else if (tf === "This Month") d.setMonth(d.getMonth() + 1);
  else if (tf === "This Quarter") d.setMonth(d.getMonth() + 3);
  else d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

export function NotesIdeasScreen({
  palette: propPalette,
  initialTab,
  onBack,
}: NotesIdeasScreenProps) {
  const { palette: ctxPalette } = useStitchTheme();
  const palette = propPalette || ctxPalette;

  const [segment, setSegment] = useState<SegmentTab>(initialTab || "notes");
  useEffect(() => {
    if (initialTab) setSegment(initialTab);
  }, [initialTab]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Notes state
  const [groups, setGroups] = useState<NoteGroupDTO[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [notes, setNotes] = useState<NoteDTO[]>([]);

  // Folder modal
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);

  // Note editor/viewer modal
  const [noteModalOpen, setNoteModalOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<NoteDTO | null>(null);
  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [noteGroupId, setNoteGroupId] = useState<string>("");
  const [notePinned, setNotePinned] = useState(false);
  const [savingNote, setSavingNote] = useState(false);

  // Ideas state
  const [ideas, setIdeas] = useState<IdeaDTO[]>([]);
  const [ideaModalOpen, setIdeaModalOpen] = useState(false);
  const [ideaTitle, setIdeaTitle] = useState("");
  const [ideaDesc, setIdeaDesc] = useState("");
  const [ideaPriority, setIdeaPriority] = useState<IdeaPriority>("Medium");
  const [ideaTimeframe, setIdeaTimeframe] = useState<TimeframeOption>("This Month");
  const [creatingIdea, setCreatingIdea] = useState(false);

  const loadAll = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const [groupList, noteList, ideaList] = await Promise.all([
        getNoteGroups(),
        getNotes(selectedGroupId || undefined),
        getIdeas(),
      ]);
      setGroups(groupList);
      setNotes(noteList);
      setIdeas(ideaList);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load notes and ideas.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [selectedGroupId]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const sortedNotes = useMemo(() => {
    return [...notes].sort((a, b) => {
      if (Boolean(a.isPinned) !== Boolean(b.isPinned)) {
        return a.isPinned ? -1 : 1;
      }
      return 0;
    });
  }, [notes]);

  const groupNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of groups) {
      map.set(g._id, g.name);
    }
    return map;
  }, [groups]);

  const openCreateNoteModal = () => {
    if (groups.length === 0) {
      Alert.alert(
        "Create a Folder First",
        "Notes are organized inside folders. Would you like to create a folder now?",
        [
          { text: "Cancel", style: "cancel" },
          { text: "New Folder", onPress: () => setFolderModalOpen(true) },
        ]
      );
      return;
    }
    setEditingNote(null);
    setNoteTitle("");
    setNoteContent("");
    setNotePinned(false);
    setNoteGroupId(selectedGroupId || groups[0]._id);
    setNoteModalOpen(true);
  };

  const openEditNoteModal = (note: NoteDTO) => {
    setEditingNote(note);
    setNoteTitle(note.title);
    setNoteContent(note.content || "");
    setNotePinned(Boolean(note.isPinned));
    setNoteGroupId(note.groupId || selectedGroupId || groups[0]?._id || "");
    setNoteModalOpen(true);
  };

  const handleSaveNote = async () => {
    const title = noteTitle.trim();
    if (!title) {
      Alert.alert("Title Required", "Please enter a note title.");
      return;
    }
    if (!editingNote && !noteGroupId) {
      Alert.alert("Folder Required", "Please select a folder for this note.");
      return;
    }
    setSavingNote(true);
    try {
      if (editingNote) {
        const updated = await updateNote(editingNote._id, {
          title,
          content: noteContent,
          isPinned: notePinned,
        });
        setNotes((prev) =>
          prev.map((n) => (n._id === editingNote._id ? { ...n, ...updated } : n))
        );
      } else {
        const created = await createNote({
          title,
          content: noteContent,
          groupId: noteGroupId,
          isPinned: notePinned,
        });
        setNotes((prev) => [created, ...prev]);
      }
      setNoteModalOpen(false);
    } catch (err) {
      Alert.alert(
        "Save Failed",
        err instanceof Error ? err.message : "Could not save note."
      );
    } finally {
      setSavingNote(false);
    }
  };

  const handleTogglePinInline = async (note: NoteDTO) => {
    const nextPinned = !note.isPinned;
    setNotes((prev) =>
      prev.map((n) => (n._id === note._id ? { ...n, isPinned: nextPinned } : n))
    );
    try {
      await updateNote(note._id, { isPinned: nextPinned });
    } catch (err) {
      setNotes((prev) =>
        prev.map((n) => (n._id === note._id ? { ...n, isPinned: !nextPinned } : n))
      );
      Alert.alert(
        "Pin Failed",
        err instanceof Error ? err.message : "Could not update pin state."
      );
    }
  };

  const confirmDeleteNote = (note: NoteDTO) => {
    Alert.alert("Delete Note", `Delete "${note.title}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void (async () => {
            try {
              await deleteNote(note._id);
              setNotes((prev) => prev.filter((n) => n._id !== note._id));
              setNoteModalOpen(false);
            } catch (err) {
              Alert.alert(
                "Delete Failed",
                err instanceof Error ? err.message : "Could not delete note."
              );
            }
          })();
        },
      },
    ]);
  };

  const handleCreateFolder = async () => {
    const name = folderName.trim();
    if (!name) {
      Alert.alert("Folder Name Required", "Please enter a folder name.");
      return;
    }
    setCreatingFolder(true);
    try {
      const created = await createNoteGroup({ name });
      setGroups((prev) => [created, ...prev]);
      setSelectedGroupId(created._id);
      setFolderName("");
      setFolderModalOpen(false);
    } catch (err) {
      Alert.alert(
        "Folder Error",
        err instanceof Error ? err.message : "Could not create folder."
      );
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleCreateIdea = async () => {
    const title = ideaTitle.trim();
    if (!title) {
      Alert.alert("Title Required", "Please enter an idea title.");
      return;
    }
    setCreatingIdea(true);
    try {
      const payload = {
        title,
        description: ideaDesc.trim() || undefined,
        priority: ideaPriority,
        status: "Inbox",
        timeframe: ideaTimeframe,
        targetDate: computeTargetDateForTimeframe(ideaTimeframe),
      } as Parameters<typeof createIdea>[0];
      const created = await createIdea(payload);
      setIdeas((prev) => [created, ...prev]);
      setIdeaTitle("");
      setIdeaDesc("");
      setIdeaPriority("Medium");
      setIdeaTimeframe("This Month");
      setIdeaModalOpen(false);
    } catch (err) {
      Alert.alert(
        "Create Idea Failed",
        err instanceof Error ? err.message : "Could not create idea."
      );
    } finally {
      setCreatingIdea(false);
    }
  };

  const confirmDeleteIdea = (idea: IdeaDTO) => {
    Alert.alert("Delete Idea", `Delete "${idea.title}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void (async () => {
            try {
              await deleteIdea(idea._id);
              setIdeas((prev) => prev.filter((item) => item._id !== idea._id));
            } catch (err) {
              Alert.alert(
                "Delete Failed",
                err instanceof Error ? err.message : "Could not delete idea."
              );
            }
          })();
        },
      },
    ]);
  };

  const renderNoteItem = ({ item }: { item: NoteDTO }) => {
    const folderLabel = item.groupId ? groupNameById.get(item.groupId) : undefined;
    return (
      <Pressable
        onPress={() => openEditNoteModal(item)}
        style={[
          styles.card,
          {
            backgroundColor: palette.surfaceContainerLow,
            borderColor: item.isPinned ? palette.primary : palette.outlineVariant,
          },
        ]}
      >
        <View style={styles.cardTopRow}>
          <Text numberOfLines={1} style={[styles.cardTitle, { color: palette.onSurface }]}>
            {item.title}
          </Text>
          <Pressable
            onPress={() => void handleTogglePinInline(item)}
            accessibilityLabel={item.isPinned ? "Unpin note" : "Pin note"}
            style={styles.iconTouch}
          >
            <Ionicons
              name={item.isPinned ? "pin" : "pin-outline"}
              size={18}
              color={item.isPinned ? palette.primary : palette.onSurfaceVariant}
            />
          </Pressable>
        </View>
        {item.content ? (
          <Text
            numberOfLines={2}
            style={[styles.cardPreview, { color: palette.onSurfaceVariant }]}
          >
            {item.content}
          </Text>
        ) : null}
        {folderLabel ? (
          <View style={styles.cardFooter}>
            <View
              style={[styles.pillBadge, { backgroundColor: palette.surfaceContainerHigh }]}
            >
              <Ionicons name="folder-outline" size={12} color={palette.onSurfaceVariant} />
              <Text style={[styles.pillBadgeText, { color: palette.onSurfaceVariant }]}>
                {folderLabel}
              </Text>
            </View>
          </View>
        ) : null}
      </Pressable>
    );
  };

  const renderIdeaItem = ({ item }: { item: IdeaDTO }) => {
    const rawIdea = item as IdeaDTO & { targetDate?: string };
    const timeframeDisplay =
      item.timeframe ||
      (rawIdea.targetDate
        ? new Date(rawIdea.targetDate).toLocaleDateString([], {
            month: "short",
            day: "numeric",
          })
        : undefined);
    const prioHigh = (item.priority || "").toLowerCase() === "high";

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
        <View style={styles.cardTopRow}>
          <View style={styles.ideaTitleRow}>
            <Ionicons name="bulb-outline" size={18} color={palette.warning} />
            <Text numberOfLines={1} style={[styles.cardTitle, { color: palette.onSurface }]}>
              {item.title}
            </Text>
          </View>
          <Pressable
            onPress={() => confirmDeleteIdea(item)}
            accessibilityLabel={`Delete ${item.title}`}
            style={styles.iconTouch}
          >
            <Ionicons name="trash-outline" size={18} color={palette.error} />
          </Pressable>
        </View>

        {item.description ? (
          <Text
            numberOfLines={3}
            style={[styles.cardPreview, { color: palette.onSurfaceVariant }]}
          >
            {item.description}
          </Text>
        ) : null}

        <View style={styles.cardFooter}>
          <View
            style={[
              styles.pillBadge,
              {
                backgroundColor: prioHigh
                  ? palette.tertiaryContainer
                  : palette.primaryContainer,
              },
            ]}
          >
            <Text
              style={[
                styles.pillBadgeText,
                {
                  color: prioHigh ? palette.tertiary : palette.onPrimaryContainer,
                },
              ]}
            >
              {item.priority || "Medium"}
            </Text>
          </View>
          {item.status ? (
            <View
              style={[styles.pillBadge, { backgroundColor: palette.surfaceContainerHigh }]}
            >
              <Text style={[styles.pillBadgeText, { color: palette.onSurfaceVariant }]}>
                {item.status}
              </Text>
            </View>
          ) : null}
          {timeframeDisplay ? (
            <View
              style={[styles.pillBadge, { backgroundColor: palette.surfaceContainerHigh }]}
            >
              <Ionicons name="time-outline" size={12} color={palette.onSurfaceVariant} />
              <Text style={[styles.pillBadgeText, { color: palette.onSurfaceVariant }]}>
                {timeframeDisplay}
              </Text>
            </View>
          ) : null}
        </View>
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
          <Text style={[styles.headerTitle, { color: palette.onSurface }]}>Notes & Ideas</Text>
        </View>

        <Pressable
          onPress={() =>
            segment === "notes" ? openCreateNoteModal() : setIdeaModalOpen(true)
          }
          style={[styles.addBtn, { backgroundColor: palette.primary }]}
        >
          <Ionicons name="add" size={20} color={palette.onPrimary} />
          <Text style={[styles.addBtnText, { color: palette.onPrimary }]}>
            {segment === "notes" ? "New Note" : "New Idea"}
          </Text>
        </Pressable>
      </View>

      {/* Segmented Control */}
      <View style={styles.segmentWrap}>
        <View
          style={[
            styles.segmentBar,
            {
              backgroundColor: palette.surfaceContainer,
              borderColor: palette.outlineVariant,
            },
          ]}
        >
          {(["notes", "ideas"] as SegmentTab[]).map((tab) => {
            const active = segment === tab;
            return (
              <Pressable
                key={tab}
                onPress={() => setSegment(tab)}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: active ? palette.primary : "transparent",
                  },
                ]}
              >
                <Ionicons
                  name={tab === "notes" ? "document-text-outline" : "bulb-outline"}
                  size={16}
                  color={active ? palette.onPrimary : palette.onSurfaceVariant}
                />
                <Text
                  style={[
                    styles.segmentBtnText,
                    { color: active ? palette.onPrimary : palette.onSurface },
                  ]}
                >
                  {tab === "notes" ? `Notes (${notes.length})` : `Ideas (${ideas.length})`}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* NoteGroup Filter Pills */}
      {segment === "notes" ? (
        <View style={styles.folderStripWrap}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.folderStrip}
          >
            <Pressable
              onPress={() => setSelectedGroupId(null)}
              style={[
                styles.folderChip,
                {
                  backgroundColor:
                    selectedGroupId === null ? palette.primary : palette.surfaceContainer,
                  borderColor:
                    selectedGroupId === null ? palette.primary : palette.outlineVariant,
                },
              ]}
            >
              <Text
                style={[
                  styles.folderChipText,
                  {
                    color:
                      selectedGroupId === null ? palette.onPrimary : palette.onSurface,
                  },
                ]}
              >
                All Folders
              </Text>
            </Pressable>

            {groups.map((grp) => {
              const active = selectedGroupId === grp._id;
              return (
                <Pressable
                  key={grp._id}
                  onPress={() => setSelectedGroupId(grp._id)}
                  style={[
                    styles.folderChip,
                    {
                      backgroundColor: active ? palette.primary : palette.surfaceContainer,
                      borderColor: active ? palette.primary : palette.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons
                    name="folder-outline"
                    size={14}
                    color={active ? palette.onPrimary : palette.onSurfaceVariant}
                  />
                  <Text
                    style={[
                      styles.folderChipText,
                      { color: active ? palette.onPrimary : palette.onSurface },
                    ]}
                  >
                    {grp.name}
                    {typeof grp.noteCount === "number" ? ` (${grp.noteCount})` : ""}
                  </Text>
                </Pressable>
              );
            })}

            <Pressable
              onPress={() => setFolderModalOpen(true)}
              style={[
                styles.folderChip,
                {
                  backgroundColor: palette.primaryContainer,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <Ionicons name="add" size={16} color={palette.onPrimaryContainer} />
              <Text
                style={[styles.folderChipText, { color: palette.onPrimaryContainer }]}
              >
                New Folder
              </Text>
            </Pressable>
          </ScrollView>
        </View>
      ) : null}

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

      {loading && notes.length === 0 && ideas.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={palette.primary} />
          <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
            Loading {segment}...
          </Text>
        </View>
      ) : segment === "notes" ? (
        <FlatList
          data={sortedNotes}
          keyExtractor={(item) => item._id}
          renderItem={renderNoteItem}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadAll(true)}
              tintColor={palette.primary}
              colors={[palette.primary]}
            />
          }
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Ionicons name="document-text-outline" size={40} color={palette.onSurfaceVariant} />
              <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                No notes yet
              </Text>
              <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
                Create a folder and capture your first note.
              </Text>
            </View>
          }
        />
      ) : (
        <FlatList
          data={ideas}
          keyExtractor={(item) => item._id}
          renderItem={renderIdeaItem}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadAll(true)}
              tintColor={palette.primary}
              colors={[palette.primary]}
            />
          }
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Ionicons name="bulb-outline" size={40} color={palette.onSurfaceVariant} />
              <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                No ideas captured
              </Text>
              <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
                Tap New Idea to save your next big thought.
              </Text>
            </View>
          }
        />
      )}

      {/* New Folder Modal */}
      <Modal
        visible={folderModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setFolderModalOpen(false)}
      >
        <View style={styles.backdropCenter}>
          <View
            style={[
              styles.dialogCard,
              {
                backgroundColor: palette.surfaceContainerHigh,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.onSurface }]}>New Folder</Text>
              <Pressable onPress={() => setFolderModalOpen(false)} style={styles.iconTouch}>
                <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
              </Pressable>
            </View>
            <TextInput
              value={folderName}
              onChangeText={setFolderName}
              placeholder="Folder name (e.g. Work, Journal)"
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
            <Pressable
              onPress={() => void handleCreateFolder()}
              disabled={creatingFolder}
              style={[styles.submitBtn, { backgroundColor: palette.primary }]}
            >
              {creatingFolder ? (
                <ActivityIndicator size="small" color={palette.onPrimary} />
              ) : (
                <Text style={[styles.submitBtnText, { color: palette.onPrimary }]}>
                  Create Folder
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Note Viewer / Editor Modal */}
      <Modal
        visible={noteModalOpen}
        animationType="slide"
        onRequestClose={() => setNoteModalOpen(false)}
      >
        <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]}>
          <View style={styles.modalTopBar}>
            <Pressable
              onPress={() => setNoteModalOpen(false)}
              style={styles.iconTouch}
              accessibilityLabel="Close note editor"
            >
              <Ionicons name="close" size={24} color={palette.onSurface} />
            </Pressable>
            <View style={styles.modalTopActions}>
              <Pressable
                onPress={() => setNotePinned((prev) => !prev)}
                accessibilityLabel={notePinned ? "Unpin note" : "Pin note"}
                style={[
                  styles.pinToggleBtn,
                  {
                    backgroundColor: notePinned
                      ? palette.primaryContainer
                      : palette.surfaceContainer,
                  },
                ]}
              >
                <Ionicons
                  name={notePinned ? "pin" : "pin-outline"}
                  size={18}
                  color={notePinned ? palette.primary : palette.onSurfaceVariant}
                />
                <Text
                  style={[
                    styles.pinToggleText,
                    { color: notePinned ? palette.primary : palette.onSurfaceVariant },
                  ]}
                >
                  {notePinned ? "Pinned" : "Pin"}
                </Text>
              </Pressable>

              {editingNote ? (
                <Pressable
                  onPress={() => confirmDeleteNote(editingNote)}
                  style={styles.iconTouch}
                  accessibilityLabel="Delete note"
                >
                  <Ionicons name="trash-outline" size={21} color={palette.error} />
                </Pressable>
              ) : null}

              <Pressable
                onPress={() => void handleSaveNote()}
                disabled={savingNote}
                style={[styles.saveNoteBtn, { backgroundColor: palette.primary }]}
              >
                {savingNote ? (
                  <ActivityIndicator size="small" color={palette.onPrimary} />
                ) : (
                  <Text style={[styles.saveNoteText, { color: palette.onPrimary }]}>Save</Text>
                )}
              </Pressable>
            </View>
          </View>

          <ScrollView contentContainerStyle={styles.editorContent}>
            {!editingNote && groups.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.folderStrip}
              >
                {groups.map((grp) => {
                  const selected = noteGroupId === grp._id;
                  return (
                    <Pressable
                      key={grp._id}
                      onPress={() => setNoteGroupId(grp._id)}
                      style={[
                        styles.folderChip,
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
                          styles.folderChipText,
                          { color: selected ? palette.onPrimary : palette.onSurface },
                        ]}
                      >
                        {grp.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}

            <TextInput
              value={noteTitle}
              onChangeText={setNoteTitle}
              placeholder="Note title"
              placeholderTextColor={palette.onSurfaceVariant}
              style={[styles.editorTitleInput, { color: palette.onSurface }]}
            />
            <TextInput
              value={noteContent}
              onChangeText={setNoteContent}
              placeholder="Write your note here..."
              placeholderTextColor={palette.onSurfaceVariant}
              multiline
              textAlignVertical="top"
              style={[styles.editorBodyInput, { color: palette.onSurface }]}
            />
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* New Idea Modal */}
      <Modal
        visible={ideaModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setIdeaModalOpen(false)}
      >
        <View style={styles.backdropBottom}>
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
              <Text style={[styles.modalTitle, { color: palette.onSurface }]}>New Idea</Text>
              <Pressable onPress={() => setIdeaModalOpen(false)} style={styles.iconTouch}>
                <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
              </Pressable>
            </View>

            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>Title</Text>
            <TextInput
              value={ideaTitle}
              onChangeText={setIdeaTitle}
              placeholder="Idea title..."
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
              Description
            </Text>
            <TextInput
              value={ideaDesc}
              onChangeText={setIdeaDesc}
              placeholder="Describe the concept..."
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
            <View style={styles.chipRow}>
              {IDEA_PRIORITIES.map((p) => {
                const selected = ideaPriority === p;
                return (
                  <Pressable
                    key={p}
                    onPress={() => setIdeaPriority(p)}
                    style={[
                      styles.choiceChip,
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
                        styles.choiceChipText,
                        { color: selected ? palette.onPrimary : palette.onSurface },
                      ]}
                    >
                      {p}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
              Timeframe
            </Text>
            <View style={styles.chipRow}>
              {TIMEFRAME_OPTIONS.map((tf) => {
                const selected = ideaTimeframe === tf;
                return (
                  <Pressable
                    key={tf}
                    onPress={() => setIdeaTimeframe(tf)}
                    style={[
                      styles.choiceChipHalf,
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
                        styles.choiceChipText,
                        { color: selected ? palette.onPrimary : palette.onSurface },
                      ]}
                    >
                      {tf}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              onPress={() => void handleCreateIdea()}
              disabled={creatingIdea}
              style={[styles.submitBtn, { backgroundColor: palette.primary }]}
            >
              {creatingIdea ? (
                <ActivityIndicator size="small" color={palette.onPrimary} />
              ) : (
                <Text style={[styles.submitBtnText, { color: palette.onPrimary }]}>
                  Save Idea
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
  segmentWrap: {
    paddingHorizontal: 16,
    marginBottom: 10,
  },
  segmentBar: {
    flexDirection: "row",
    borderRadius: 12,
    borderWidth: 1,
    padding: 4,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: 9,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  segmentBtnText: {
    fontSize: 14,
    fontWeight: "600",
  },
  folderStripWrap: {
    marginBottom: 6,
  },
  folderStrip: {
    paddingHorizontal: 16,
    gap: 8,
    paddingVertical: 4,
  },
  folderChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    minHeight: 40,
    borderRadius: 999,
    borderWidth: 1,
  },
  folderChipText: {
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
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 6,
  },
  cardTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  ideaTitleRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cardTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: "700",
  },
  iconTouch: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  cardPreview: {
    fontSize: 14,
    lineHeight: 20,
  },
  cardFooter: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 4,
  },
  pillBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  pillBadgeText: {
    fontSize: 11,
    fontWeight: "600",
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
  backdropCenter: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "center",
    padding: 20,
  },
  backdropBottom: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  dialogCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 18,
    gap: 12,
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
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "700",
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
    minHeight: 84,
    fontSize: 15,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  choiceChip: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  choiceChipHalf: {
    minWidth: "46%",
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  choiceChipText: {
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
  modalTopBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  modalTopActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  pinToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    minHeight: 40,
    borderRadius: 10,
  },
  pinToggleText: {
    fontSize: 13,
    fontWeight: "600",
  },
  saveNoteBtn: {
    paddingHorizontal: 16,
    minHeight: 40,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  saveNoteText: {
    fontSize: 14,
    fontWeight: "700",
  },
  editorContent: {
    padding: 16,
    gap: 14,
  },
  editorTitleInput: {
    fontSize: 22,
    fontWeight: "700",
    paddingVertical: 6,
  },
  editorBodyInput: {
    fontSize: 16,
    lineHeight: 24,
    minHeight: 260,
  },
});
