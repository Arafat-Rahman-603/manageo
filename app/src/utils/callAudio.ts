export type MobileSpeakerMode = "loudspeaker" | "earpiece";

export interface MobileCallAudioModeConfig {
  allowsRecordingIOS: boolean;
  playsInSilentModeIOS: boolean;
  shouldDuckAndroid: boolean;
  playThroughEarpieceAndroid: boolean;
  staysActiveInBackground: boolean;
}

/**
 * Builds the `expo-av` Audio.setAudioModeAsync configuration for switching
 * between phone loudspeaker and small earpiece during active calls.
 */
export function buildMobileCallAudioMode(
  mode: MobileSpeakerMode
): MobileCallAudioModeConfig {
  return {
    allowsRecordingIOS: true,
    playsInSilentModeIOS: true,
    shouldDuckAndroid: true,
    playThroughEarpieceAndroid: mode === "earpiece",
    staysActiveInBackground: false,
  };
}
