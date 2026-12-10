import { Audio } from "expo-av";
import { getAssetAuthHeaders, getBaseUrl, resolveAssetUrl } from "../services/api";
import type { CommRingtonePreset, CommSettingsDTO } from "../types/comm";

interface ToneNote {
  freq: number;
  startSec: number;
  durSec: number;
  amp?: number;
}

const PRESET_MELODIES: Record<Exclude<CommRingtonePreset, "custom" | "silent">, ToneNote[]> = {
  manageo_chime: [
    { freq: 587.33, startSec: 0, durSec: 0.22, amp: 0.35 },
    { freq: 783.99, startSec: 0.24, durSec: 0.32, amp: 0.35 },
    { freq: 587.33, startSec: 0.72, durSec: 0.2, amp: 0.28 },
    { freq: 783.99, startSec: 0.94, durSec: 0.32, amp: 0.28 },
  ],
  classic_ring: [
    { freq: 440, startSec: 0, durSec: 0.12, amp: 0.32 },
    { freq: 480, startSec: 0.12, durSec: 0.12, amp: 0.32 },
    { freq: 440, startSec: 0.24, durSec: 0.12, amp: 0.32 },
    { freq: 480, startSec: 0.36, durSec: 0.12, amp: 0.32 },
    { freq: 440, startSec: 0.72, durSec: 0.12, amp: 0.32 },
    { freq: 480, startSec: 0.84, durSec: 0.12, amp: 0.32 },
  ],
  crystal_marimba: [
    { freq: 523.25, startSec: 0, durSec: 0.15, amp: 0.35 },
    { freq: 659.25, startSec: 0.14, durSec: 0.15, amp: 0.35 },
    { freq: 783.99, startSec: 0.28, durSec: 0.15, amp: 0.35 },
    { freq: 1046.5, startSec: 0.42, durSec: 0.3, amp: 0.38 },
  ],
  soft_piano: [
    { freq: 440, startSec: 0, durSec: 0.35, amp: 0.3 },
    { freq: 554.37, startSec: 0.08, durSec: 0.35, amp: 0.26 },
    { freq: 659.25, startSec: 0.16, durSec: 0.45, amp: 0.3 },
  ],
  digital_pulse: [
    { freq: 880, startSec: 0, durSec: 0.11, amp: 0.35 },
    { freq: 880, startSec: 0.16, durSec: 0.11, amp: 0.35 },
    { freq: 1174.66, startSec: 0.34, durSec: 0.2, amp: 0.35 },
  ],
};

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triplet >> 18) & 0x3f];
    out += BASE64_CHARS[(triplet >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triplet >> 6) & 0x3f] : "=";
    out += i + 2 < bytes.length ? BASE64_CHARS[triplet & 0x3f] : "=";
  }
  return out;
}

function buildWavDataUri(notes: ToneNote[], totalSec = 1.4): string {
  const sampleRate = 16000;
  const numSamples = Math.floor(sampleRate * totalSec);
  const dataSize = numSamples * 2;
  const buffer = new Uint8Array(44 + dataSize);
  const view = new DataView(buffer.buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) buffer[offset + i] = s.charCodeAt(i);
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    let sample = 0;
    for (const note of notes) {
      if (t >= note.startSec && t <= note.startSec + note.durSec) {
        const localT = t - note.startSec;
        const attack = Math.min(1, localT / 0.015);
        const release = Math.min(1, (note.durSec - localT) / 0.04);
        const env = Math.max(0, Math.min(attack, release));
        sample += Math.sin(2 * Math.PI * note.freq * localT) * (note.amp ?? 0.35) * env;
      }
    }
    const clamped = Math.max(-0.95, Math.min(0.95, sample));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }

  return `data:audio/wav;base64,${encodeBase64(buffer)}`;
}

const wavCache = new Map<string, string>();

function getPresetWavUri(preset: Exclude<CommRingtonePreset, "custom" | "silent">): string {
  const existing = wavCache.get(preset);
  if (existing) return existing;
  const uri = buildWavDataUri(PRESET_MELODIES[preset]);
  wavCache.set(preset, uri);
  return uri;
}

class MobileRingtoneController {
  private activeSound: Audio.Sound | null = null;

  async stop(): Promise<void> {
    const s = this.activeSound;
    this.activeSound = null;
    if (s) {
      try {
        await s.stopAsync();
      } catch {
        // Ignore stop failure
      }
      try {
        await s.unloadAsync();
      } catch {
        // Ignore unload failure
      }
    }
  }

  async playPreview(
    preset: CommRingtonePreset,
    volume: number,
    customRingtoneUrl?: string
  ): Promise<void> {
    await this.play(preset, volume, customRingtoneUrl, false);
  }

  async startIncomingLoop(settings?: CommSettingsDTO): Promise<void> {
    const preset = settings?.ringtone || "manageo_chime";
    const volume = typeof settings?.ringtoneVolume === "number" ? settings.ringtoneVolume : 0.8;
    await this.play(preset, volume, settings?.customRingtoneUrl, true);
  }

  private async play(
    preset: CommRingtonePreset,
    volume: number,
    customRingtoneUrl: string | undefined,
    isLooping: boolean
  ): Promise<void> {
    await this.stop();
    if (preset === "silent" || volume <= 0.01) return;

    try {
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
      });

      const clampedVolume = Math.min(1, Math.max(0, volume));
      let source: { uri: string; headers?: Record<string, string> };

      if (preset === "custom" && customRingtoneUrl) {
        const resolved = resolveAssetUrl(getBaseUrl(), customRingtoneUrl);
        const headers = customRingtoneUrl.includes("/api/assets/")
          ? getAssetAuthHeaders()
          : undefined;
        source = headers ? { uri: resolved, headers } : { uri: resolved };
      } else {
        const safePreset: Exclude<CommRingtonePreset, "custom" | "silent"> =
          preset === "custom" ? "manageo_chime" : preset;
        source = { uri: getPresetWavUri(safePreset) };
      }

      const { sound } = await Audio.Sound.createAsync(source, {
        shouldPlay: true,
        isLooping,
        volume: clampedVolume,
      });
      this.activeSound = sound;

      if (!isLooping) {
        sound.setOnPlaybackStatusUpdate((status) => {
          if (status.isLoaded && status.didJustFinish) {
            void this.stop();
          }
        });
      }
    } catch {
      await this.stop();
    }
  }
}

export const mobileRingtone = new MobileRingtoneController();
