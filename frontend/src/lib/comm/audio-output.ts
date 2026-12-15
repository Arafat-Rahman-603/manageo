export type AudioOutputRoute =
  | "speaker"
  | "earpiece"
  | "bluetooth"
  | "headphones"
  | "custom";

export interface AudioOutputDeviceInfo {
  deviceId: string;
  label: string;
  route: AudioOutputRoute;
}

export type SpeakerMode = "loudspeaker" | "earpiece";
export type NativeCallAudioRouteMode = "earpiece" | "loudspeaker" | "bluetooth" | "reset";

export type SinkCapableMediaElement = HTMLMediaElement;

interface SelectAudioOutputMediaDevices extends MediaDevices {
  selectAudioOutput?: () => Promise<MediaDeviceInfo>;
}

/**
 * Classifies a browser `audiooutput` device into an output route bucket
 * so the UI can distinguish loudspeaker, earpiece, headset, and Bluetooth.
 */
export function classifyAudioOutputDevice(
  label: string,
  deviceId = ""
): AudioOutputRoute {
  const raw = `${label} ${deviceId}`.toLowerCase();
  if (
    deviceId === "communications" ||
    /\b(earpiece|receiver|handset|phone earpiece|voice call|communications)\b/.test(raw)
  ) {
    return "earpiece";
  }
  if (
    /\b(bluetooth|airpods|buds|wf-|wh-|jbl|bose|bt|hands-free|handsfree)\b/.test(
      raw
    )
  ) {
    return "bluetooth";
  }
  if (/\b(headphone|headset|earphone|wired|usb-c audio|aux)\b/.test(raw)) {
    return "headphones";
  }
  if (
    deviceId === "default" ||
    /\b(speaker|speakerphone|loudspeaker|built-in|internal|default|realtek|hdmi|display)\b/.test(
      raw
    )
  ) {
    return "speaker";
  }
  return "custom";
}

export function supportsSetSinkId(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  const proto =
    typeof HTMLMediaElement !== "undefined" ? HTMLMediaElement.prototype : null;
  if (!proto) return false;
  return typeof (proto as unknown as { setSinkId?: unknown }).setSinkId === "function";
}

export function supportsSelectAudioOutput(): boolean {
  if (typeof navigator === "undefined" || !navigator.mediaDevices) {
    return false;
  }
  const md = navigator.mediaDevices as SelectAudioOutputMediaDevices;
  return typeof md.selectAudioOutput === "function";
}

export function clampSpeakerVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

export function toAudioOutputDeviceList(
  devices: ReadonlyArray<Pick<MediaDeviceInfo, "deviceId" | "kind" | "label">>
): AudioOutputDeviceInfo[] {
  return devices
    .filter((d) => d.kind === "audiooutput")
    .map((d, idx) => {
      const label = d.label?.trim() || `Speaker Output ${idx + 1}`;
      return {
        deviceId: d.deviceId,
        label,
        route: classifyAudioOutputDevice(label, d.deviceId),
      };
    });
}

/**
 * Picks the best matching audio output device for either loudspeaker or earpiece.
 */
export function pickPreferredOutputDevice(
  devices: ReadonlyArray<AudioOutputDeviceInfo>,
  mode: SpeakerMode
): AudioOutputDeviceInfo | null {
  if (devices.length === 0) return null;
  if (mode === "earpiece") {
    return (
      devices.find((d) => d.route === "earpiece") ||
      devices.find((d) => d.route === "headphones") ||
      devices.find((d) => d.route === "bluetooth") ||
      devices.find((d) => d.deviceId === "communications") ||
      null
    );
  }
  return (
    devices.find(
      (d) =>
        d.route === "speaker" &&
        d.deviceId !== "default" &&
        d.deviceId !== "communications"
    ) ||
    devices.find((d) => d.route === "speaker") ||
    devices.find((d) => d.deviceId === "default") ||
    devices[0] ||
    null
  );
}

/**
 * Applies `setSinkId(sinkId)` on an audio/video element when supported.
 */
export async function applyAudioOutputSink(
  el: SinkCapableMediaElement | null | undefined,
  sinkId: string
): Promise<{ ok: boolean; reason?: string }> {
  if (!el) return { ok: false, reason: "no-element" };
  if (typeof el.setSinkId !== "function") {
    return { ok: false, reason: "unsupported" };
  }
  try {
    await el.setSinkId(sinkId);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "setSinkId failed",
    };
  }
}

export async function promptNativeAudioOutputPicker(): Promise<AudioOutputDeviceInfo | null> {
  if (!supportsSelectAudioOutput()) return null;
  const md = navigator.mediaDevices as SelectAudioOutputMediaDevices;
  const chosen = await md.selectAudioOutput?.();
  if (!chosen) return null;
  const label = chosen.label?.trim() || "Selected Speaker";
  return {
    deviceId: chosen.deviceId,
    label,
    route: classifyAudioOutputDevice(label, chosen.deviceId),
  };
}

export function isLikelyMobileDevice(): boolean {
  if (typeof window === "undefined") return false;
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const coarse =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(pointer: coarse)").matches
      : false;
  return coarse || /Android|iPhone|iPad|iPod/i.test(ua);
}

/**
 * Bridges call audio routing to Manageo's native Android AudioManager
 * (hardware earpiece / loudspeaker / Bluetooth SCO) when running inside the app wrapper.
 */
export function setNativeCallAudioRoute(mode: NativeCallAudioRouteMode): boolean {
  if (typeof window === "undefined") return false;
  const win = window as unknown as {
    __MANAGEO_NATIVE_APP__?: boolean;
    ReactNativeWebView?: { postMessage: (msg: string) => void };
  };
  if (!win.__MANAGEO_NATIVE_APP__ && !win.ReactNativeWebView) {
    return false;
  }
  try {
    win.ReactNativeWebView?.postMessage(
      JSON.stringify({ type: "manageo_set_audio_route", mode })
    );
    return Boolean(win.ReactNativeWebView);
  } catch {
    return false;
  }
}

/**
 * Configures navigator.audioSession ("play-and-record" vs "auto") on browsers that
 * expose the Web Audio Session API (Safari 17+ / modern Chromium) so mobile WebRTC calls
 * use the OS communication/earpiece audio pipeline instead of media loudness mode.
 */
export function configureWebAudioSessionForCall(active: boolean): void {
  if (typeof navigator === "undefined") return;
  const nav = navigator as Navigator & {
    audioSession?: { type: string };
  };
  if (!nav.audioSession) return;
  try {
    nav.audioSession.type = active ? "play-and-record" : "auto";
  } catch {
    // Ignore unsupported audioSession type assignment
  }
}
