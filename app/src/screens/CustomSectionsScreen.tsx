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
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import {
  createCustomRecord,
  createCustomSection,
  getCustomSectionRecords,
  getCustomSections,
} from "../services/api";
import { useStitchTheme, type StitchPalette } from "../theme/stitch";
import type {
  CustomFieldDTO,
  CustomRecordDTO,
  CustomSectionDTO,
} from "../types/manageo";

export interface CustomSectionsScreenProps {
  palette?: StitchPalette;
  onBack?: () => void;
}

type DefaultViewOption = "Simple List" | "Table" | "Kanban" | "Gallery";

const VIEW_OPTIONS: DefaultViewOption[] = [
  "Simple List",
  "Table",
  "Kanban",
  "Gallery",
];

type SectionRecordItem = CustomSectionDTO & { layout?: string };
type FieldRecordItem = CustomFieldDTO & { isRequired?: boolean };
type DynamicRecordItem = CustomRecordDTO & { title?: string };

function getFieldDataKey(field: FieldRecordItem): string {
  return field.key || field.name;
}

function getRecordDisplayValue(
  record: DynamicRecordItem,
  fields: FieldRecordItem[]
): string {
  if (record.title && record.title !== "Untitled") {
    return record.title;
  }
  const data = record.data || {};
  for (const f of fields) {
    const k = getFieldDataKey(f);
    const val = data[k] ?? data[f.name];
    if (typeof val === "string" && val.trim()) return val.trim();
    if (typeof val === "number") return String(val);
  }
  for (const val of Object.values(data)) {
    if (typeof val === "string" && val.trim()) return val.trim();
    if (typeof val === "number") return String(val);
  }
  return record.title || "Untitled Record";
}

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "boolean") return val ? "Yes" : "No";
  if (Array.isArray(val)) return val.map((v) => String(v)).join(", ");
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

export function CustomSectionsScreen({
  palette: propPalette,
  onBack,
}: CustomSectionsScreenProps) {
  const { palette: ctxPalette } = useStitchTheme();
  const palette = propPalette || ctxPalette;

  // Section list state
  const [sections, setSections] = useState<SectionRecordItem[]>([]);
  const [loadingSections, setLoadingSections] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New Section modal
  const [sectionModalOpen, setSectionModalOpen] = useState(false);
  const [secName, setSecName] = useState("");
  const [secDesc, setSecDesc] = useState("");
  const [secView, setSecView] = useState<DefaultViewOption>("Simple List");
  const [creatingSection, setCreatingSection] = useState(false);

  // Drill-down selected section state
  const [selectedSection, setSelectedSection] = useState<SectionRecordItem | null>(null);
  const [fields, setFields] = useState<FieldRecordItem[]>([]);
  const [records, setRecords] = useState<DynamicRecordItem[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // New Record modal
  const [recordModalOpen, setRecordModalOpen] = useState(false);
  const [formValues, setFormValues] = useState<Record<string, unknown>>({});
  const [fallbackTitle, setFallbackTitle] = useState("");
  const [fallbackNotes, setFallbackNotes] = useState("");
  const [creatingRecord, setCreatingRecord] = useState(false);

  const loadSections = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoadingSections(true);
    }
    setError(null);
    try {
      const list = await getCustomSections();
      setSections(list as SectionRecordItem[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load custom sections.");
    } finally {
      setLoadingSections(false);
      setRefreshing(false);
    }
  }, []);

  const loadSectionDetail = useCallback(async (section: SectionRecordItem) => {
    setSelectedSection(section);
    setLoadingDetail(true);
    setError(null);
    try {
      const res = await getCustomSectionRecords(section.slug);
      setFields((res.fields || []) as FieldRecordItem[]);
      setRecords((res.records || []) as DynamicRecordItem[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load section records.");
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    void loadSections(false);
  }, [loadSections]);

  const handleCreateSection = async () => {
    const name = secName.trim();
    if (!name) {
      Alert.alert("Name Required", "Please enter a section name.");
      return;
    }
    setCreatingSection(true);
    try {
      const created = (await createCustomSection({
        name,
        description: secDesc.trim() || undefined,
        defaultView: secView,
      })) as SectionRecordItem;
      setSections((prev) => [...prev, created]);
      setSecName("");
      setSecDesc("");
      setSecView("Simple List");
      setSectionModalOpen(false);
    } catch (err) {
      Alert.alert(
        "Create Failed",
        err instanceof Error ? err.message : "Could not create custom section."
      );
    } finally {
      setCreatingSection(false);
    }
  };

  const openAddRecordModal = () => {
    const initial: Record<string, unknown> = {};
    for (const f of fields) {
      const key = getFieldDataKey(f);
      if (f.type === "checkbox") {
        initial[key] = false;
      } else if (f.type === "multiSelect") {
        initial[key] = [];
      } else {
        initial[key] = "";
      }
    }
    setFormValues(initial);
    setFallbackTitle("");
    setFallbackNotes("");
    setRecordModalOpen(true);
  };

  const handleCreateRecord = async () => {
    if (!selectedSection) return;

    const payloadData: Record<string, unknown> = {};
    if (fields.length === 0) {
      if (!fallbackTitle.trim()) {
        Alert.alert("Title Required", "Please enter a title for this record.");
        return;
      }
      payloadData.title = fallbackTitle.trim();
      if (fallbackNotes.trim()) payloadData.notes = fallbackNotes.trim();
    } else {
      for (const f of fields) {
        const key = getFieldDataKey(f);
        const rawVal = formValues[key];
        const required = Boolean(f.required ?? f.isRequired);
        if (required) {
          const empty =
            rawVal === undefined ||
            rawVal === null ||
            (typeof rawVal === "string" && !rawVal.trim()) ||
            (Array.isArray(rawVal) && rawVal.length === 0);
          if (empty) {
            Alert.alert("Missing Field", `Please fill out "${f.name}".`);
            return;
          }
        }
        if (f.type === "number" || f.type === "currency") {
          const numStr = String(rawVal ?? "").trim();
          if (numStr) {
            const parsed = Number(numStr);
            if (!Number.isFinite(parsed)) {
              Alert.alert("Invalid Number", `"${f.name}" must be a valid number.`);
              return;
            }
            payloadData[key] = parsed;
          }
        } else if (rawVal !== undefined && rawVal !== "") {
          payloadData[key] = rawVal;
        }
      }
    }

    setCreatingRecord(true);
    try {
      const created = (await createCustomRecord(
        selectedSection.slug,
        payloadData
      )) as DynamicRecordItem;
      setRecords((prev) => [created, ...prev]);
      setRecordModalOpen(false);
    } catch (err) {
      Alert.alert(
        "Create Failed",
        err instanceof Error ? err.message : "Could not create record."
      );
    } finally {
      setCreatingRecord(false);
    }
  };

  const renderFieldInput = (field: FieldRecordItem) => {
    const key = getFieldDataKey(field);
    const value = formValues[key];
    const reqMark = field.required || field.isRequired ? " *" : "";

    if (field.type === "checkbox") {
      return (
        <View
          key={field._id}
          style={[
            styles.switchFieldRow,
            {
              backgroundColor: palette.surfaceContainer,
              borderColor: palette.outlineVariant,
            },
          ]}
        >
          <Text style={[styles.fieldLabel, { color: palette.onSurface }]}>
            {field.name}
            {reqMark}
          </Text>
          <Switch
            value={Boolean(value)}
            onValueChange={(next) =>
              setFormValues((prev) => ({ ...prev, [key]: next }))
            }
            trackColor={{ false: palette.outlineVariant, true: palette.primary }}
            thumbColor={palette.onPrimary}
          />
        </View>
      );
    }

    if (field.type === "select" || field.type === "status") {
      const options =
        field.options && field.options.length > 0
          ? field.options
          : field.type === "status"
          ? ["To Do", "In Progress", "Done"]
          : [];
      if (options.length > 0) {
        return (
          <View key={field._id} style={styles.fieldBlock}>
            <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
              {field.name}
              {reqMark}
            </Text>
            <View style={styles.optionChipsWrap}>
              {options.map((opt) => {
                const selected = value === opt;
                return (
                  <Pressable
                    key={opt}
                    onPress={() =>
                      setFormValues((prev) => ({
                        ...prev,
                        [key]: selected ? "" : opt,
                      }))
                    }
                    style={[
                      styles.optionChip,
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
                        styles.optionChipText,
                        { color: selected ? palette.onPrimary : palette.onSurface },
                      ]}
                    >
                      {opt}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        );
      }
    }

    if (field.type === "multiSelect" && field.options && field.options.length > 0) {
      const currentArr = Array.isArray(value) ? (value as string[]) : [];
      return (
        <View key={field._id} style={styles.fieldBlock}>
          <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
            {field.name}
            {reqMark}
          </Text>
          <View style={styles.optionChipsWrap}>
            {field.options.map((opt) => {
              const selected = currentArr.includes(opt);
              return (
                <Pressable
                  key={opt}
                  onPress={() => {
                    const next = selected
                      ? currentArr.filter((v) => v !== opt)
                      : [...currentArr, opt];
                    setFormValues((prev) => ({ ...prev, [key]: next }));
                  }}
                  style={[
                    styles.optionChip,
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
                      styles.optionChipText,
                      { color: selected ? palette.onPrimary : palette.onSurface },
                    ]}
                  >
                    {opt}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      );
    }

    const isLong = field.type === "longText";
    const keyboardType =
      field.type === "number" || field.type === "currency"
        ? "decimal-pad"
        : field.type === "email"
        ? "email-address"
        : field.type === "url"
        ? "url"
        : "default";
    const placeholder =
      field.type === "date"
        ? "YYYY-MM-DD"
        : field.type === "dateTime"
        ? "YYYY-MM-DDTHH:mm"
        : `Enter ${field.name.toLowerCase()}...`;

    return (
      <View key={field._id} style={styles.fieldBlock}>
        <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
          {field.name}
          {reqMark}
        </Text>
        <TextInput
          value={typeof value === "string" || typeof value === "number" ? String(value) : ""}
          onChangeText={(txt) => setFormValues((prev) => ({ ...prev, [key]: txt }))}
          placeholder={placeholder}
          placeholderTextColor={palette.onSurfaceVariant}
          keyboardType={keyboardType}
          autoCapitalize={
            field.type === "email" || field.type === "url" ? "none" : "sentences"
          }
          multiline={isLong}
          numberOfLines={isLong ? 3 : 1}
          textAlignVertical={isLong ? "top" : "center"}
          style={[
            isLong ? styles.textArea : styles.input,
            {
              backgroundColor: palette.surfaceContainerLowest,
              borderColor: palette.outlineVariant,
              color: palette.onSurface,
            },
          ]}
        />
      </View>
    );
  };

  // --- Detail Drill-Down View ---
  if (selectedSection) {
    return (
      <SafeAreaView
        style={[styles.safe, { backgroundColor: palette.background }]}
        edges={["top"]}
      >
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Pressable
              onPress={() => setSelectedSection(null)}
              style={styles.backBtn}
              accessibilityLabel="Back to sections"
            >
              <Ionicons name="arrow-back" size={22} color={palette.onSurface} />
            </Pressable>
            <View style={styles.detailTitleWrap}>
              <Text numberOfLines={1} style={[styles.headerTitle, { color: palette.onSurface }]}>
                {selectedSection.name}
              </Text>
              {selectedSection.description ? (
                <Text
                  numberOfLines={1}
                  style={[styles.headerSub, { color: palette.onSurfaceVariant }]}
                >
                  {selectedSection.description}
                </Text>
              ) : null}
            </View>
          </View>

          <Pressable
            onPress={openAddRecordModal}
            style={[styles.addBtn, { backgroundColor: palette.primary }]}
          >
            <Ionicons name="add" size={20} color={palette.onPrimary} />
            <Text style={[styles.addBtnText, { color: palette.onPrimary }]}>Record</Text>
          </Pressable>
        </View>

        {fields.length > 0 ? (
          <View style={styles.schemaBarWrap}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.schemaBar}
            >
              {fields.map((f) => (
                <View
                  key={f._id}
                  style={[
                    styles.schemaChip,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Text style={[styles.schemaChipText, { color: palette.onSurface }]}>
                    {f.name}
                  </Text>
                  <Text style={[styles.schemaTypeText, { color: palette.primary }]}>
                    {f.type}
                  </Text>
                </View>
              ))}
            </ScrollView>
          </View>
        ) : null}

        {loadingDetail ? (
          <View style={styles.centerState}>
            <ActivityIndicator size="large" color={palette.primary} />
            <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
              Loading records...
            </Text>
          </View>
        ) : (
          <FlatList
            data={records}
            keyExtractor={(item) => item._id}
            contentContainerStyle={styles.listContent}
            refreshControl={
              <RefreshControl
                refreshing={loadingDetail}
                onRefresh={() => void loadSectionDetail(selectedSection)}
                tintColor={palette.primary}
                colors={[palette.primary]}
              />
            }
            renderItem={({ item }) => {
              const titleText = getRecordDisplayValue(item, fields);
              const dataEntries =
                fields.length > 0
                  ? fields.map((f) => ({
                      label: f.name,
                      val: formatCellValue(
                        item.data?.[getFieldDataKey(f)] ?? item.data?.[f.name]
                      ),
                    }))
                  : Object.entries(item.data || {}).map(([k, v]) => ({
                      label: k,
                      val: formatCellValue(v),
                    }));

              return (
                <View
                  style={[
                    styles.recordCard,
                    {
                      backgroundColor: palette.surfaceContainerLow,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Text style={[styles.recordTitle, { color: palette.onSurface }]}>
                    {titleText}
                  </Text>
                  {dataEntries.length > 0 ? (
                    <View style={styles.recordFieldsWrap}>
                      {dataEntries.map((entry, idx) => (
                        <View key={`${item._id}-f-${idx}`} style={styles.recordFieldRow}>
                          <Text
                            style={[
                              styles.recordFieldLabel,
                              { color: palette.onSurfaceVariant },
                            ]}
                          >
                            {entry.label}:
                          </Text>
                          <Text
                            style={[styles.recordFieldValue, { color: palette.onSurface }]}
                          >
                            {entry.val}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              );
            }}
            ListEmptyComponent={
              <View style={styles.centerState}>
                <Ionicons name="albums-outline" size={40} color={palette.onSurfaceVariant} />
                <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                  No records yet
                </Text>
                <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
                  Tap + Record to add an entry to {selectedSection.name}.
                </Text>
              </View>
            }
          />
        )}

        {/* Dynamic Add Record Modal */}
        <Modal
          visible={recordModalOpen}
          transparent
          animationType="slide"
          onRequestClose={() => setRecordModalOpen(false)}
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
              <ScrollView
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.sheetScroll}
              >
                <View style={styles.modalHeader}>
                  <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
                    New {selectedSection.name} Record
                  </Text>
                  <Pressable
                    onPress={() => setRecordModalOpen(false)}
                    style={styles.closeBtn}
                  >
                    <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
                  </Pressable>
                </View>

                {fields.length > 0 ? (
                  fields.map((f) => renderFieldInput(f))
                ) : (
                  <>
                    <View style={styles.fieldBlock}>
                      <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                        Title *
                      </Text>
                      <TextInput
                        value={fallbackTitle}
                        onChangeText={setFallbackTitle}
                        placeholder="Record title..."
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
                    <View style={styles.fieldBlock}>
                      <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                        Notes
                      </Text>
                      <TextInput
                        value={fallbackNotes}
                        onChangeText={setFallbackNotes}
                        placeholder="Details..."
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
                    </View>
                  </>
                )}

                <Pressable
                  onPress={() => void handleCreateRecord()}
                  disabled={creatingRecord}
                  style={[styles.submitBtn, { backgroundColor: palette.primary }]}
                >
                  {creatingRecord ? (
                    <ActivityIndicator size="small" color={palette.onPrimary} />
                  ) : (
                    <Text style={[styles.submitBtnText, { color: palette.onPrimary }]}>
                      Save Record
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

  // --- Sections Overview List ---
  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: palette.background }]}
      edges={onBack ? ["top"] : []}
    >
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          {onBack ? (
            <Pressable onPress={onBack} style={styles.backBtn} accessibilityLabel="Go back">
              <Ionicons name="arrow-back" size={22} color={palette.onSurface} />
            </Pressable>
          ) : null}
          <Text style={[styles.headerTitle, { color: palette.onSurface }]}>Custom Systems</Text>
        </View>

        <Pressable
          onPress={() => setSectionModalOpen(true)}
          style={[styles.addBtn, { backgroundColor: palette.primary }]}
        >
          <Ionicons name="add" size={20} color={palette.onPrimary} />
          <Text style={[styles.addBtnText, { color: palette.onPrimary }]}>New Section</Text>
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

      {loadingSections && sections.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={palette.primary} />
          <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
            Loading custom sections...
          </Text>
        </View>
      ) : (
        <FlatList
          data={sections}
          keyExtractor={(item) => item._id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadSections(true)}
              tintColor={palette.primary}
              colors={[palette.primary]}
            />
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => void loadSectionDetail(item)}
              style={[
                styles.sectionCard,
                {
                  backgroundColor: palette.surfaceContainerLow,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              <View
                style={[
                  styles.sectionIconBox,
                  { backgroundColor: palette.primaryContainer },
                ]}
              >
                <Ionicons name="grid-outline" size={22} color={palette.primary} />
              </View>

              <View style={styles.sectionInfo}>
                <Text style={[styles.sectionName, { color: palette.onSurface }]}>
                  {item.name}
                </Text>
                {item.description ? (
                  <Text
                    numberOfLines={2}
                    style={[styles.sectionDesc, { color: palette.onSurfaceVariant }]}
                  >
                    {item.description}
                  </Text>
                ) : null}
                <View style={styles.badgesRow}>
                  <View
                    style={[styles.badge, { backgroundColor: palette.surfaceContainerHigh }]}
                  >
                    <Text style={[styles.badgeText, { color: palette.onSurfaceVariant }]}>
                      {item.defaultView || item.layout || "list"}
                    </Text>
                  </View>
                </View>
              </View>

              <Ionicons
                name="chevron-forward"
                size={20}
                color={palette.onSurfaceVariant}
              />
            </Pressable>
          )}
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Ionicons name="layers-outline" size={40} color={palette.onSurfaceVariant} />
              <Text style={[styles.emptyTitle, { color: palette.onSurface }]}>
                No custom sections yet
              </Text>
              <Text style={[styles.stateText, { color: palette.onSurfaceVariant }]}>
                Create databases for books, clients, workouts, or any personal system.
              </Text>
            </View>
          }
        />
      )}

      {/* New Section Modal */}
      <Modal
        visible={sectionModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setSectionModalOpen(false)}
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
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.sheetScroll}
            >
              <View style={styles.modalHeader}>
                <Text style={[styles.modalTitle, { color: palette.onSurface }]}>
                  New Custom Section
                </Text>
                <Pressable
                  onPress={() => setSectionModalOpen(false)}
                  style={styles.closeBtn}
                >
                  <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
                </Pressable>
              </View>

              <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                Section Name
              </Text>
              <TextInput
                value={secName}
                onChangeText={setSecName}
                placeholder="e.g. Reading List, CRM, Habits"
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
                value={secDesc}
                onChangeText={setSecDesc}
                placeholder="What will you track here?"
                placeholderTextColor={palette.onSurfaceVariant}
                multiline
                numberOfLines={2}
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

              <Text style={[styles.fieldLabel, { color: palette.onSurfaceVariant }]}>
                Default View
              </Text>
              <View style={styles.optionChipsWrap}>
                {VIEW_OPTIONS.map((v) => {
                  const selected = secView === v;
                  return (
                    <Pressable
                      key={v}
                      onPress={() => setSecView(v)}
                      style={[
                        styles.viewChoiceChip,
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
                          styles.optionChipText,
                          { color: selected ? palette.onPrimary : palette.onSurface },
                        ]}
                      >
                        {v}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Pressable
                onPress={() => void handleCreateSection()}
                disabled={creatingSection}
                style={[styles.submitBtn, { backgroundColor: palette.primary }]}
              >
                {creatingSection ? (
                  <ActivityIndicator size="small" color={palette.onPrimary} />
                ) : (
                  <Text style={[styles.submitBtnText, { color: palette.onPrimary }]}>
                    Create Section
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
    gap: 8,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
  },
  detailTitleWrap: {
    flex: 1,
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
  headerSub: {
    fontSize: 12,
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
  schemaBarWrap: {
    marginBottom: 4,
  },
  schemaBar: {
    paddingHorizontal: 16,
    gap: 8,
    paddingVertical: 4,
  },
  schemaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  schemaChipText: {
    fontSize: 12,
    fontWeight: "600",
  },
  schemaTypeText: {
    fontSize: 11,
    fontWeight: "700",
  },
  listContent: {
    padding: 16,
    paddingBottom: 32,
    gap: 10,
  },
  sectionCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  sectionIconBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionInfo: {
    flex: 1,
    gap: 4,
  },
  sectionName: {
    fontSize: 16,
    fontWeight: "700",
  },
  sectionDesc: {
    fontSize: 13,
    lineHeight: 18,
  },
  badgesRow: {
    flexDirection: "row",
    gap: 6,
    marginTop: 2,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
  recordCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 8,
  },
  recordTitle: {
    fontSize: 16,
    fontWeight: "700",
  },
  recordFieldsWrap: {
    gap: 4,
  },
  recordFieldRow: {
    flexDirection: "row",
    gap: 6,
  },
  recordFieldLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
  recordFieldValue: {
    flex: 1,
    fontSize: 13,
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
    flex: 1,
  },
  closeBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  fieldBlock: {
    gap: 6,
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
    minHeight: 80,
    fontSize: 15,
  },
  switchFieldRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    minHeight: 50,
    borderRadius: 12,
    borderWidth: 1,
  },
  optionChipsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  optionChip: {
    paddingHorizontal: 12,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  viewChoiceChip: {
    minWidth: "46%",
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  optionChipText: {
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
