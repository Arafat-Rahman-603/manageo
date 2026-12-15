import {
  applyAudioOutputSink,
  clampSpeakerVolume,
  classifyAudioOutputDevice,
  configureWebAudioSessionForCall,
  pickPreferredOutputDevice,
  setNativeCallAudioRoute,
  toAudioOutputDeviceList,
} from "@/lib/comm/audio-output";

describe("Audio Output & Speaker Selection", () => {
  it("classifies speaker, earpiece, headset, and bluetooth devices accurately", () => {
    expect(classifyAudioOutputDevice("Phone Earpiece (Internal)", "ear-1")).toBe("earpiece");
    expect(classifyAudioOutputDevice("Communications Default", "communications")).toBe("earpiece");
    expect(classifyAudioOutputDevice("AirPods Pro Hands-Free", "bt-1")).toBe("bluetooth");
    expect(classifyAudioOutputDevice("Wired USB-C Headset", "hs-1")).toBe("headphones");
    expect(classifyAudioOutputDevice("Realtek High Definition Speaker", "spk-1")).toBe("speaker");
    expect(classifyAudioOutputDevice("Unknown DAC", "xyz-1")).toBe("custom");
  });

  it("bridges native call audio route via ReactNativeWebView and configures navigator.audioSession", () => {
    const postMessage = jest.fn();
    const g = globalThis as unknown as {
      window?: {
        __MANAGEO_NATIVE_APP__?: boolean;
        ReactNativeWebView?: { postMessage: (msg: string) => void };
      };
      navigator?: { audioSession?: { type: string } };
    };
    const origWindow = g.window;
    const origNavigator = g.navigator;

    g.window = {
      __MANAGEO_NATIVE_APP__: true,
      ReactNativeWebView: { postMessage },
    };

    expect(setNativeCallAudioRoute("earpiece")).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({ type: "manageo_set_audio_route", mode: "earpiece" })
    );

    g.navigator = { audioSession: { type: "auto" } };
    configureWebAudioSessionForCall(true);
    expect(g.navigator.audioSession?.type).toBe("play-and-record");
    configureWebAudioSessionForCall(false);
    expect(g.navigator.audioSession?.type).toBe("auto");

    g.window = origWindow;
    g.navigator = origNavigator;
  });

  it("picks preferred loudspeaker vs earpiece output route", () => {
    const devices = toAudioOutputDeviceList([
      { deviceId: "default", kind: "audiooutput", label: "System Default" },
      { deviceId: "spk-1", kind: "audiooutput", label: "Built-in Speakerphone" },
      { deviceId: "ear-1", kind: "audiooutput", label: "Handset Earpiece" },
    ] as MediaDeviceInfo[]);

    expect(pickPreferredOutputDevice(devices, "loudspeaker")?.deviceId).toBe("spk-1");
    expect(pickPreferredOutputDevice(devices, "earpiece")?.deviceId).toBe("ear-1");
  });

  it("clamps speaker volume cleanly between 0 and 1", () => {
    expect(clampSpeakerVolume(-0.4)).toBe(0);
    expect(clampSpeakerVolume(1.8)).toBe(1);
    expect(clampSpeakerVolume(0.45)).toBe(0.45);
    expect(clampSpeakerVolume(Number.NaN)).toBe(1);
  });

  it("calls setSinkId when supported and returns unsupported gracefully otherwise", async () => {
    const setSinkId = jest.fn().mockResolvedValue(undefined);
    const elSupported = { setSinkId } as unknown as HTMLMediaElement;
    const resOk = await applyAudioOutputSink(elSupported, "ear-1");
    expect(resOk.ok).toBe(true);
    expect(setSinkId).toHaveBeenCalledWith("ear-1");

    const elUnsupported = {} as HTMLMediaElement;
    const resFail = await applyAudioOutputSink(elUnsupported, "ear-1");
    expect(resFail.ok).toBe(false);
    expect(resFail.reason).toBe("unsupported");
  });
});
