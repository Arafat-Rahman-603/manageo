import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Speech from "expo-speech";
import { Ionicons } from "@expo/vector-icons";
import { respondIncident } from "../services/api";
import type { StitchPalette } from "../theme/stitch";
import type { AiIncidentCallDTO } from "../types/comm";

interface IncidentAlertModalProps {
  incident: AiIncidentCallDTO | null;
  palette: StitchPalette;
  onDismiss: () => void;
  onResolved: (incidentId: string) => void;
}

export function IncidentAlertModal({
  incident,
  palette,
  onDismiss,
  onResolved,
}: IncidentAlertModalProps) {
  const [answered, setAnswered] = useState(false);
  const [mutedVoice, setMutedVoice] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setAnswered(false);
    setSpeaking(false);
    return () => {
      try {
        void Speech.stop();
      } catch {
        // Ignore speech cleanup failure
      }
    };
  }, [incident?.incidentId]);

  if (!incident) return null;

  const speakBriefing = () => {
    if (mutedVoice) return;
    try {
      void Speech.stop();
      setSpeaking(true);
      Speech.speak(incident.spokenBriefing, {
        language: incident.voiceLang || "en-US",
        onDone: () => setSpeaking(false),
        onStopped: () => setSpeaking(false),
        onError: () => setSpeaking(false),
      });
    } catch {
      setSpeaking(false);
    }
  };

  const handleAnswer = () => {
    setAnswered(true);
    speakBriefing();
  };

  const handleRespond = async (action: "acknowledge" | "resolve") => {
    setBusy(true);
    try {
      void Speech.stop();
      await respondIncident(incident.incidentId, action);
      onResolved(incident.incidentId);
    } catch {
      onDismiss();
    } finally {
      setBusy(false);
    }
  };

  const severityBg =
    incident.severity === "critical"
      ? palette.error
      : incident.severity === "high"
        ? palette.warning
        : palette.primaryContainer;
  const severityFg =
    incident.severity === "critical"
      ? palette.onError
      : incident.severity === "high"
        ? palette.onWarning
        : palette.onPrimaryContainer;

  return (
    <Modal visible={Boolean(incident)} animationType="slide" onRequestClose={onDismiss}>
      <SafeAreaView style={[styles.safe, { backgroundColor: palette.background }]}>
        <View style={styles.topBar}>
          <View style={[styles.sevBadge, { backgroundColor: severityBg }]}>
            <Ionicons name="warning" size={14} color={severityFg} />
            <Text style={[styles.sevText, { color: severityFg }]}>
              {incident.severity.toUpperCase()} INCIDENT
            </Text>
          </View>
          <Pressable
            onPress={() => {
              void Speech.stop();
              onDismiss();
            }}
            style={styles.closeBtn}
          >
            <Ionicons name="close" size={22} color={palette.onSurfaceVariant} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.hero}>
            <View
              style={[
                styles.shieldOrb,
                {
                  backgroundColor: palette.errorContainer,
                  borderColor: palette.error,
                },
              ]}
            >
              <Ionicons
                name={speaking ? "volume-high" : "shield-checkmark"}
                size={36}
                color={palette.error}
              />
            </View>
            <Text style={[styles.kicker, { color: palette.primary }]}>
              Manageo Watchdog Briefing
            </Text>
            <Text style={[styles.title, { color: palette.onSurface }]}>{incident.title}</Text>
            {Boolean(incident.route) && (
              <Text style={[styles.routeText, { color: palette.onSurfaceVariant }]}>
                {incident.route} · {incident.occurrences}x occurrences
              </Text>
            )}
          </View>

          <View
            style={[
              styles.card,
              {
                backgroundColor: palette.surfaceContainerLow,
                borderColor: palette.outlineVariant,
              },
            ]}
          >
            <Text style={[styles.cardLabel, { color: palette.onSurface }]}>Issue Summary</Text>
            <Text style={[styles.cardBody, { color: palette.onSurfaceVariant }]}>
              {incident.summary}
            </Text>

            {answered && (
              <>
                <View style={[styles.divider, { backgroundColor: palette.outlineVariant }]} />
                <Text style={[styles.cardLabel, { color: palette.onSurface }]}>Diagnosis</Text>
                <Text style={[styles.cardBody, { color: palette.onSurfaceVariant }]}>
                  {incident.diagnosis}
                </Text>

                <View style={[styles.divider, { backgroundColor: palette.outlineVariant }]} />
                <Text style={[styles.cardLabel, { color: palette.success }]}>Recommended Fix</Text>
                <Text style={[styles.cardBody, { color: palette.onSurfaceVariant }]}>
                  {incident.suggestedFix}
                </Text>
              </>
            )}
          </View>

          {!answered ? (
            <View style={styles.actionRow}>
              <Pressable
                onPress={onDismiss}
                style={[styles.btn, { backgroundColor: palette.error }]}
              >
                <Ionicons name="close-circle" size={18} color={palette.onError} />
                <Text style={[styles.btnText, { color: palette.onError }]}>Dismiss</Text>
              </Pressable>
              <Pressable
                onPress={handleAnswer}
                style={[styles.btn, { backgroundColor: palette.success }]}
              >
                <Ionicons name="call" size={18} color={palette.onSuccess} />
                <Text style={[styles.btnText, { color: palette.onSuccess }]}>
                  Answer Briefing
                </Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.answeredControls}>
              <View style={styles.voiceRow}>
                <Pressable
                  onPress={speakBriefing}
                  style={[
                    styles.smallBtn,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons name="refresh" size={16} color={palette.onSurface} />
                  <Text style={[styles.smallBtnText, { color: palette.onSurface }]}>
                    Replay Voice
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => {
                    if (!mutedVoice) void Speech.stop();
                    setMutedVoice((m) => !m);
                  }}
                  style={[
                    styles.smallBtn,
                    {
                      backgroundColor: palette.surfaceContainer,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons
                    name={mutedVoice ? "volume-mute" : "volume-high"}
                    size={16}
                    color={mutedVoice ? palette.error : palette.success}
                  />
                  <Text style={[styles.smallBtnText, { color: palette.onSurface }]}>
                    {mutedVoice ? "Muted" : "Voice On"}
                  </Text>
                </Pressable>
              </View>

              <View style={styles.actionRow}>
                <Pressable
                  disabled={busy}
                  onPress={() => void handleRespond("acknowledge")}
                  style={[
                    styles.btn,
                    {
                      backgroundColor: palette.surfaceContainerHigh,
                      borderWidth: 1,
                      borderColor: palette.outlineVariant,
                    },
                  ]}
                >
                  {busy ? (
                    <ActivityIndicator size="small" color={palette.primary} />
                  ) : (
                    <>
                      <Ionicons name="warning" size={18} color={palette.warning} />
                      <Text style={[styles.btnText, { color: palette.onSurface }]}>Acknowledge</Text>
                    </>
                  )}
                </Pressable>

                <Pressable
                  disabled={busy}
                  onPress={() => void handleRespond("resolve")}
                  style={[styles.btn, { backgroundColor: palette.success }]}
                >
                  <Ionicons name="shield-checkmark" size={18} color={palette.onSuccess} />
                  <Text style={[styles.btnText, { color: palette.onSuccess }]}>Resolve</Text>
                </Pressable>
              </View>
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  topBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  sevBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  sevText: { fontSize: 11, fontWeight: "800" },
  closeBtn: { padding: 6 },
  content: { padding: 20, gap: 18 },
  hero: { alignItems: "center", gap: 8 },
  shieldOrb: {
    width: 80,
    height: 80,
    borderRadius: 26,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  kicker: { fontSize: 12, fontWeight: "700" },
  title: { fontSize: 20, fontWeight: "800", textAlign: "center" },
  routeText: { fontSize: 12 },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
    gap: 8,
  },
  cardLabel: { fontSize: 13, fontWeight: "700" },
  cardBody: { fontSize: 13, lineHeight: 19 },
  divider: { height: 1, marginVertical: 4 },
  actionRow: { flexDirection: "row", gap: 12 },
  btn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 16,
    paddingVertical: 14,
  },
  btnText: { fontSize: 14, fontWeight: "700" },
  answeredControls: { gap: 12 },
  voiceRow: { flexDirection: "row", gap: 10 },
  smallBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
  },
  smallBtnText: { fontSize: 13, fontWeight: "600" },
});
