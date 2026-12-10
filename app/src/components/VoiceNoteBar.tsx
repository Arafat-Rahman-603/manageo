import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Audio, type AVPlaybackStatus } from "expo-av";
import { Ionicons } from "@expo/vector-icons";
import { getAssetAuthHeaders, getBaseUrl, resolveAssetUrl, uploadChatFile } from "../services/api";
import type { StitchPalette } from "../theme/stitch";
import type { CommAttachment } from "../types/comm";
import { formatCompactDuration } from "../utils/format";

interface VoiceNoteRecorderProps {
  palette: StitchPalette;
  disabled?: boolean;
  onSendVoiceNote: (attachment: CommAttachment) => Promise<void>;
  onRecordingStateChange?: (recording: boolean) => void;
}

export function VoiceNoteRecorder({
  palette,
  disabled = false,
  onSendVoiceNote,
  onRecordingStateChange,
}: VoiceNoteRecorderProps) {
  const recordingRef = useRef<Audio.Recording | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [uploading, setUploading] = useState(false);

  const cleanupRecording = async () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const rec = recordingRef.current;
    recordingRef.current = null;
    if (rec) {
      try {
        await rec.stopAndUnloadAsync();
      } catch {
        // Ignore if already stopped
      }
    }
    try {
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
      });
    } catch {
      // Ignore audio mode reset errors
    }
    setIsRecording(false);
    setElapsedSec(0);
    onRecordingStateChange?.(false);
  };

  useEffect(() => {
    return () => {
      void cleanupRecording();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleStartRecording = async () => {
    if (disabled || uploading || isRecording) return;
    try {
      const perm = await Audio.requestPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          "Microphone Permission Required",
          "Allow microphone access to record voice notes."
        );
        return;
      }

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
      });

      const { recording } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY
      );
      recordingRef.current = recording;
      setIsRecording(true);
      setElapsedSec(0);
      onRecordingStateChange?.(true);

      timerRef.current = setInterval(() => {
        setElapsedSec((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      await cleanupRecording();
      Alert.alert(
        "Voice Note Error",
        err instanceof Error ? err.message : "Could not start audio recording."
      );
    }
  };

  const handleCancel = async () => {
    await cleanupRecording();
  };

  const handleSend = async () => {
    const rec = recordingRef.current;
    if (!rec) return;
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setUploading(true);
    try {
      await rec.stopAndUnloadAsync();
      const uri = rec.getURI();
      recordingRef.current = null;
      setIsRecording(false);
      setElapsedSec(0);
      onRecordingStateChange?.(false);

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
      });

      if (!uri) {
        throw new Error("Recorded audio file was unavailable");
      }

      const ext = uri.toLowerCase().endsWith(".caf") ? "caf" : "m4a";
      const mime = ext === "caf" ? "audio/x-caf" : "audio/m4a";
      const filename = `voice-note-${Date.now()}.${ext}`;
      const uploaded = await uploadChatFile(uri, filename, mime);
      await onSendVoiceNote(uploaded);
    } catch (err) {
      Alert.alert(
        "Voice Upload Failed",
        err instanceof Error ? err.message : "Could not send voice note."
      );
    } finally {
      setUploading(false);
    }
  };

  if (uploading) {
    return (
      <View style={[styles.recordingBar, { backgroundColor: palette.surfaceContainerHigh }]}>
        <ActivityIndicator size="small" color={palette.primary} />
        <Text style={[styles.recordingText, { color: palette.onSurfaceVariant }]}>
          Sending voice note...
        </Text>
      </View>
    );
  }

  if (isRecording) {
    return (
      <View
        style={[
          styles.recordingBar,
          {
            backgroundColor: palette.surfaceContainerHigh,
            borderColor: palette.error,
            borderWidth: 1,
          },
        ]}
      >
        <Pressable
          onPress={() => void handleCancel()}
          accessibilityLabel="Cancel voice note"
          style={[styles.circleBtn, { backgroundColor: palette.errorContainer }]}
        >
          <Ionicons name="trash" size={18} color={palette.error} />
        </Pressable>

        <View style={styles.recordingCenter}>
          <View style={[styles.pulseDot, { backgroundColor: palette.error }]} />
          <Text style={[styles.recordingTimer, { color: palette.onSurface }]}>
            {formatCompactDuration(elapsedSec)}
          </Text>
          <Text style={[styles.recordingHint, { color: palette.onSurfaceVariant }]}>
            Recording...
          </Text>
        </View>

        <Pressable
          onPress={() => void handleSend()}
          accessibilityLabel="Send voice note"
          style={[styles.circleBtn, { backgroundColor: palette.primary }]}
        >
          <Ionicons name="send" size={16} color={palette.onPrimary} />
        </Pressable>
      </View>
    );
  }

  return (
    <Pressable
      onPress={() => void handleStartRecording()}
      disabled={disabled}
      accessibilityLabel="Record voice note"
      style={[
        styles.micBtn,
        {
          backgroundColor: palette.surfaceContainerHigh,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <Ionicons name="mic" size={20} color={palette.primary} />
    </Pressable>
  );
}

interface VoiceNoteBubblePlayerProps {
  attachment: CommAttachment;
  isMine: boolean;
  palette: StitchPalette;
}

const SPEED_OPTIONS = [1, 1.5, 2] as const;

export function VoiceNoteBubblePlayer({
  attachment,
  isMine,
  palette,
}: VoiceNoteBubblePlayerProps) {
  const soundRef = useRef<Audio.Sound | null>(null);
  const [loading, setLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [trackWidth, setTrackWidth] = useState(140);

  const unloadSound = async () => {
    const s = soundRef.current;
    soundRef.current = null;
    if (s) {
      try {
        await s.unloadAsync();
      } catch {
        // Ignore cleanup failure
      }
    }
  };

  useEffect(() => {
    return () => {
      void unloadSound();
    };
  }, []);

  const handleStatusUpdate = (status: AVPlaybackStatus) => {
    if (!status.isLoaded) return;
    setPositionMs(status.positionMillis || 0);
    if (status.durationMillis) setDurationMs(status.durationMillis);
    setIsPlaying(status.isPlaying);
    if (status.didJustFinish) {
      setIsPlaying(false);
      setPositionMs(0);
      void soundRef.current?.setPositionAsync(0).catch(() => {});
    }
  };

  const togglePlayback = async () => {
    if (loading) return;
    try {
      if (soundRef.current) {
        const status = await soundRef.current.getStatusAsync();
        if (status.isLoaded) {
          if (status.isPlaying) {
            await soundRef.current.pauseAsync();
          } else {
            await soundRef.current.setRateAsync(SPEED_OPTIONS[speedIdx], true);
            await soundRef.current.playAsync();
          }
          return;
        }
      }

      setLoading(true);
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
      });

      const resolvedUri = resolveAssetUrl(getBaseUrl(), attachment.url);
      const needsAuth = attachment.url.includes("/api/assets/");
      const headers = needsAuth ? getAssetAuthHeaders() : undefined;

      const { sound } = await Audio.Sound.createAsync(
        headers ? { uri: resolvedUri, headers } : { uri: resolvedUri },
        { shouldPlay: true, rate: SPEED_OPTIONS[speedIdx], shouldCorrectPitch: true },
        handleStatusUpdate
      );
      soundRef.current = sound;
    } catch (err) {
      Alert.alert(
        "Playback Error",
        err instanceof Error ? err.message : "Could not play voice note."
      );
    } finally {
      setLoading(false);
    }
  };

  const handleCycleSpeed = async () => {
    const nextIdx = (speedIdx + 1) % SPEED_OPTIONS.length;
    setSpeedIdx(nextIdx);
    if (soundRef.current) {
      try {
        await soundRef.current.setRateAsync(SPEED_OPTIONS[nextIdx], true);
      } catch {
        // Ignore if unloaded
      }
    }
  };

  const handleSeekPress = async (evt: { nativeEvent: { locationX: number } }) => {
    if (!soundRef.current || durationMs <= 0 || trackWidth <= 0) return;
    const ratio = Math.min(1, Math.max(0, evt.nativeEvent.locationX / trackWidth));
    const targetMs = Math.round(ratio * durationMs);
    try {
      await soundRef.current.setPositionAsync(targetMs);
      setPositionMs(targetMs);
    } catch {
      // Ignore seek errors
    }
  };

  const handleTrackLayout = (e: LayoutChangeEvent) => {
    if (e.nativeEvent.layout.width > 0) {
      setTrackWidth(e.nativeEvent.layout.width);
    }
  };

  const progress = durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0;
  const fgColor = isMine ? palette.bubbleOutgoingText : palette.onSurface;
  const metaColor = isMine ? palette.bubbleOutgoingMeta : palette.onSurfaceVariant;
  const trackBg = isMine ? "rgba(255,255,255,0.28)" : palette.outlineVariant;
  const fillBg = isMine ? "#ffffff" : palette.primary;

  return (
    <View style={styles.playerWrap}>
      <Pressable
        onPress={() => void togglePlayback()}
        accessibilityLabel={isPlaying ? "Pause voice note" : "Play voice note"}
        style={[
          styles.playBtn,
          { backgroundColor: isMine ? "rgba(255,255,255,0.2)" : palette.primaryContainer },
        ]}
      >
        {loading ? (
          <ActivityIndicator size="small" color={isMine ? "#ffffff" : palette.primary} />
        ) : (
          <Ionicons
            name={isPlaying ? "pause" : "play"}
            size={16}
            color={isMine ? "#ffffff" : palette.primary}
          />
        )}
      </Pressable>

      <View style={styles.playerCenter}>
        <Pressable onLayout={handleTrackLayout} onPress={(e) => void handleSeekPress(e)} style={styles.trackTouch}>
          <View style={[styles.trackBg, { backgroundColor: trackBg }]}>
            <View style={[styles.trackFill, { width: `${progress * 100}%`, backgroundColor: fillBg }]} />
          </View>
        </Pressable>
        <View style={styles.playerMetaRow}>
          <Text style={[styles.timeText, { color: metaColor }]}>
            {formatCompactDuration(Math.floor(positionMs / 1000))}
            {durationMs > 0 ? ` / ${formatCompactDuration(Math.floor(durationMs / 1000))}` : ""}
          </Text>
          <Text style={[styles.voiceLabel, { color: fgColor }]}>Voice note</Text>
        </View>
      </View>

      <Pressable
        onPress={() => void handleCycleSpeed()}
        style={[
          styles.speedBtn,
          {
            backgroundColor: isMine ? "rgba(255,255,255,0.18)" : palette.surfaceContainerHigh,
          },
        ]}
      >
        <Text style={[styles.speedText, { color: fgColor }]}>{SPEED_OPTIONS[speedIdx]}x</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  micBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  recordingBar: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 22,
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 10,
  },
  recordingCenter: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  pulseDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  recordingTimer: {
    fontSize: 14,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  recordingHint: {
    fontSize: 12,
  },
  recordingText: {
    fontSize: 13,
    marginLeft: 8,
  },
  circleBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  playerWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 210,
    paddingVertical: 2,
  },
  playBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  playerCenter: {
    flex: 1,
    gap: 4,
  },
  trackTouch: {
    paddingVertical: 6,
  },
  trackBg: {
    height: 4,
    borderRadius: 2,
    overflow: "hidden",
  },
  trackFill: {
    height: "100%",
    borderRadius: 2,
  },
  playerMetaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  timeText: {
    fontSize: 10,
    fontVariant: ["tabular-nums"],
  },
  voiceLabel: {
    fontSize: 10,
    fontWeight: "600",
    opacity: 0.85,
  },
  speedBtn: {
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 10,
  },
  speedText: {
    fontSize: 10,
    fontWeight: "700",
  },
});
