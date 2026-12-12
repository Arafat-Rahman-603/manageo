"use client";

export type CommRingtonePreset =
  | "manageo_chime"
  | "classic_ring"
  | "crystal_marimba"
  | "soft_piano"
  | "digital_pulse"
  | "custom"
  | "silent";

export interface RingtonePresetMeta {
  id: CommRingtonePreset;
  label: string;
  description: string;
}

export const RINGTONE_PRESETS: RingtonePresetMeta[] = [
  {
    id: "manageo_chime",
    label: "Manageo Signature",
    description: "Warm harmonic dual chime",
  },
  {
    id: "classic_ring",
    label: "Classic Phone",
    description: "Traditional alternating trill",
  },
  {
    id: "crystal_marimba",
    label: "Crystal Marimba",
    description: "Bright ascending marimba notes",
  },
  {
    id: "soft_piano",
    label: "Soft Piano",
    description: "Gentle chord progression",
  },
  {
    id: "digital_pulse",
    label: "Digital Pulse",
    description: "Crisp modern synth beep",
  },
  {
    id: "silent",
    label: "Silent (Visual Only)",
    description: "Mute call ringtone",
  },
];

const VALID_RINGTONE_IDS = new Set<string>([
  ...RINGTONE_PRESETS.map((p) => p.id),
  "custom",
]);

export interface RingtoneRuntimeConfig {
  ringtone: CommRingtonePreset;
  ringtoneVolume: number; // 0..1
  muteMessageChime: boolean;
  customRingtoneUrl?: string;
  customRingtonePublicId?: string;
  customRingtoneName?: string;
}

const STORAGE_KEY = "manageo_comm_settings";

const DEFAULT_CONFIG: RingtoneRuntimeConfig = {
  ringtone: "manageo_chime",
  ringtoneVolume: 1.0,
  muteMessageChime: false,
};

class CommRingtoneManager {
  private audioCtx: AudioContext | null = null;
  private masterCompressor: DynamicsCompressorNode | null = null;
  private customAudioEl: HTMLAudioElement | null = null;
  private loopTimer: number | null = null;
  private previewTimer: number | null = null;
  private activeMode: "incoming" | "outgoing" | "incident" | null = null;
  private config: RingtoneRuntimeConfig = { ...DEFAULT_CONFIG };
  private hydratedFromStorage = false;

  private ensureConfigLoaded() {
    if (this.hydratedFromStorage || typeof window === "undefined") return;
    this.hydratedFromStorage = true;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<RingtoneRuntimeConfig>;
      this.config = {
        ringtone:
          parsed.ringtone && VALID_RINGTONE_IDS.has(parsed.ringtone)
            ? (parsed.ringtone as CommRingtonePreset)
            : DEFAULT_CONFIG.ringtone,
        ringtoneVolume:
          typeof parsed.ringtoneVolume === "number"
            ? Math.min(1, Math.max(0, parsed.ringtoneVolume))
            : DEFAULT_CONFIG.ringtoneVolume,
        muteMessageChime: Boolean(parsed.muteMessageChime),
        customRingtoneUrl: parsed.customRingtoneUrl,
        customRingtonePublicId: parsed.customRingtonePublicId,
        customRingtoneName: parsed.customRingtoneName,
      };
    } catch {
      // ignore storage errors
    }
  }

  getConfig(): RingtoneRuntimeConfig {
    this.ensureConfigLoaded();
    return { ...this.config };
  }

  setConfig(next: Partial<RingtoneRuntimeConfig>): RingtoneRuntimeConfig {
    this.ensureConfigLoaded();
    const hasCustomUrlKey = "customRingtoneUrl" in next;
    const hasCustomPubKey = "customRingtonePublicId" in next;
    const hasCustomNameKey = "customRingtoneName" in next;

    this.config = {
      ringtone:
        next.ringtone && VALID_RINGTONE_IDS.has(next.ringtone)
          ? next.ringtone
          : this.config.ringtone,
      ringtoneVolume:
        typeof next.ringtoneVolume === "number"
          ? Math.min(1, Math.max(0, next.ringtoneVolume))
          : this.config.ringtoneVolume,
      muteMessageChime:
        typeof next.muteMessageChime === "boolean"
          ? next.muteMessageChime
          : this.config.muteMessageChime,
      customRingtoneUrl: hasCustomUrlKey
        ? next.customRingtoneUrl
        : this.config.customRingtoneUrl,
      customRingtonePublicId: hasCustomPubKey
        ? next.customRingtonePublicId
        : this.config.customRingtonePublicId,
      customRingtoneName: hasCustomNameKey
        ? next.customRingtoneName
        : this.config.customRingtoneName,
    };

    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
      } catch {
        // ignore storage failure
      }
    }
    return this.getConfig();
  }

  private getContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    try {
      if (!this.audioCtx || this.audioCtx.state === "closed") {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!Ctx) return null;
        this.audioCtx = new Ctx();
      }
      if (this.audioCtx.state === "suspended") {
        void this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  /**
   * Unlocks Web Audio on the user's first pointer/key interaction so incoming
   * call ringtones and message chimes are never blocked by autoplay policies.
   */
  unlockAudio(): void {
    const ctx = this.getContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
  }

  private stopCustomAudio() {
    if (!this.customAudioEl) return;
    try {
      this.customAudioEl.pause();
      this.customAudioEl.currentTime = 0;
      this.customAudioEl.removeAttribute("src");
      this.customAudioEl.load();
    } catch {
      // ignore cleanup error
    }
    this.customAudioEl = null;
  }

  private playCustomAudioFile(url: string, volume: number, loop: boolean): boolean {
    if (typeof window === "undefined" || typeof Audio === "undefined" || !url) {
      return false;
    }
    try {
      this.stopCustomAudio();
      const audio = new Audio(url);
      audio.loop = loop;
      audio.volume = Math.min(1, Math.max(0, volume));
      this.customAudioEl = audio;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {
          // Fallback to Web Audio chime if custom file fails or autoplay is blocked
          this.stopCustomAudio();
          this.playPresetBurst("manageo_chime", volume);
        });
      }
      return true;
    } catch {
      return false;
    }
  }

  private getDestinationNode(ctx: AudioContext): AudioNode {
    if (!this.masterCompressor || this.masterCompressor.context !== ctx) {
      try {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.setValueAtTime(-14, ctx.currentTime);
        comp.knee.setValueAtTime(18, ctx.currentTime);
        comp.ratio.setValueAtTime(6, ctx.currentTime);
        comp.attack.setValueAtTime(0.005, ctx.currentTime);
        comp.release.setValueAtTime(0.18, ctx.currentTime);
        comp.connect(ctx.destination);
        this.masterCompressor = comp;
      } catch {
        return ctx.destination;
      }
    }
    return this.masterCompressor;
  }

  private playTone(
    freq: number,
    durationSec: number,
    delaySec = 0,
    peakGain = 0.25,
    type: OscillatorType = "sine"
  ): void {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const scaledGain = Math.min(0.85, Math.max(0.001, peakGain));
      const now = ctx.currentTime + delaySec;
      const osc = ctx.createOscillator();
      const harmonic = ctx.createOscillator();
      const gain = ctx.createGain();
      const harmonicGain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);

      // Subtle octave harmonic adds clarity through small phone/laptop speakers
      harmonic.type = "triangle";
      harmonic.frequency.setValueAtTime(freq * 2, now);
      harmonicGain.gain.setValueAtTime(0.22, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(scaledGain, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

      const dest = this.getDestinationNode(ctx);
      osc.connect(gain);
      harmonic.connect(harmonicGain);
      harmonicGain.connect(gain);
      gain.connect(dest);

      osc.start(now);
      harmonic.start(now);
      osc.stop(now + durationSec + 0.025);
      harmonic.stop(now + durationSec + 0.025);
      osc.onended = () => {
        try {
          osc.disconnect();
          harmonic.disconnect();
          harmonicGain.disconnect();
          gain.disconnect();
        } catch {
          // Ignore
        }
      };
    } catch {
      // Autoplay blocked
    }
  }

  private playPresetBurst(preset: CommRingtonePreset, volume: number): void {
    const v = Math.min(1, Math.max(0, volume));
    if (preset === "silent" || v <= 0.01) return;

    const amp = 0.42 * v;
    switch (preset) {
      case "classic_ring":
        for (let i = 0; i < 6; i++) {
          this.playTone(i % 2 === 0 ? 440 : 480, 0.1, i * 0.11, amp * 0.9, "triangle");
          this.playTone(i % 2 === 0 ? 520 : 560, 0.1, i * 0.11 + 0.9, amp * 0.85, "triangle");
        }
        break;
      case "crystal_marimba":
        this.playTone(523.25, 0.16, 0, amp, "triangle");
        this.playTone(659.25, 0.16, 0.14, amp, "triangle");
        this.playTone(783.99, 0.16, 0.28, amp, "triangle");
        this.playTone(1046.5, 0.34, 0.42, amp * 1.1, "sine");
        break;
      case "soft_piano":
        this.playTone(440, 0.45, 0, amp * 0.85, "sine");
        this.playTone(554.37, 0.45, 0.08, amp * 0.75, "sine");
        this.playTone(659.25, 0.55, 0.16, amp * 0.85, "sine");
        break;
      case "digital_pulse":
        this.playTone(880, 0.11, 0, amp, "square");
        this.playTone(880, 0.11, 0.16, amp, "square");
        this.playTone(1174.66, 0.18, 0.34, amp * 0.95, "triangle");
        break;
      case "manageo_chime":
      default:
        this.playTone(587.33, 0.24, 0, amp, "sine");
        this.playTone(783.99, 0.34, 0.26, amp, "sine");
        this.playTone(587.33, 0.22, 0.78, amp * 0.85, "sine");
        this.playTone(783.99, 0.34, 1.02, amp * 0.85, "sine");
        break;
    }
  }

  previewRingtone(preset: CommRingtonePreset, volume?: number): void {
    if (typeof window === "undefined") return;
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    this.stopCustomAudio();
    this.ensureConfigLoaded();
    const vol = typeof volume === "number" ? volume : this.config.ringtoneVolume;
    if (preset === "custom" && this.config.customRingtoneUrl) {
      this.playCustomAudioFile(this.config.customRingtoneUrl, vol, false);
      this.previewTimer = window.setTimeout(() => {
        this.stopCustomAudio();
        this.previewTimer = null;
      }, 3600);
      return;
    }
    this.playPresetBurst(preset, vol);
  }

  startIncomingRingtone(): void {
    if (typeof window === "undefined") return;
    if (this.activeMode === "incoming") return;
    this.ensureConfigLoaded();
    this.stopAllTones();
    if (this.config.ringtone === "silent" || this.config.ringtoneVolume <= 0.01) return;

    this.activeMode = "incoming";
    if (this.config.ringtone === "custom" && this.config.customRingtoneUrl) {
      const started = this.playCustomAudioFile(
        this.config.customRingtoneUrl,
        this.config.ringtoneVolume,
        true
      );
      if (started) return;
    }

    const burst = () => {
      if (this.activeMode !== "incoming") return;
      this.playPresetBurst(this.config.ringtone, this.config.ringtoneVolume);
    };

    burst();
    this.loopTimer = window.setInterval(burst, 2800);
  }

  startIncidentRingtone(): void {
    if (typeof window === "undefined") return;
    if (this.activeMode === "incident") return;
    this.ensureConfigLoaded();
    this.stopAllTones();
    this.activeMode = "incident";

    const vol = Math.max(0.6, this.config.ringtoneVolume);
    const amp = 0.46 * vol;
    const burst = () => {
      if (this.activeMode !== "incident") return;
      this.playTone(740, 0.18, 0, amp, "triangle");
      this.playTone(987.77, 0.22, 0.2, amp, "triangle");
      this.playTone(740, 0.18, 0.55, amp, "triangle");
      this.playTone(1174.66, 0.28, 0.75, amp, "sine");
    };

    burst();
    this.loopTimer = window.setInterval(burst, 2400);
  }

  startOutgoingRingtone(): void {
    if (typeof window === "undefined") return;
    if (this.activeMode === "outgoing") return;
    this.ensureConfigLoaded();
    this.stopAllTones();
    this.activeMode = "outgoing";

    const vol = Math.max(0.45, this.config.ringtoneVolume);
    const burst = () => {
      if (this.activeMode !== "outgoing") return;
      this.playTone(440, 0.55, 0, 0.22 * vol, "sine");
      this.playTone(480, 0.55, 0.02, 0.2 * vol, "sine");
    };

    burst();
    this.loopTimer = window.setInterval(burst, 3400);
  }

  playMessageChime(): void {
    if (typeof window === "undefined") return;
    this.ensureConfigLoaded();
    if (this.config.muteMessageChime || this.config.ringtone === "silent") return;
    const amp = 0.28 * Math.max(0.4, this.config.ringtoneVolume);
    this.playTone(659.25, 0.12, 0, amp, "sine");
    this.playTone(880, 0.18, 0.11, amp * 0.95, "sine");
  }

  stopAllTones(): void {
    this.activeMode = null;
    this.masterCompressor = null;
    this.stopCustomAudio();
    if (this.previewTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    if (this.loopTimer !== null && typeof window !== "undefined") {
      window.clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    if (this.audioCtx && this.audioCtx.state !== "closed") {
      const ctxToClose = this.audioCtx;
      this.audioCtx = null;
      void ctxToClose.close().catch(() => {});
    }
  }
}

export const commRingtone = new CommRingtoneManager();
