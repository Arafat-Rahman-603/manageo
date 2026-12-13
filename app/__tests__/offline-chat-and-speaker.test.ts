import appConfig from "../app.json";
import { AnimatedScreenTransition } from "../src/components/AnimatedScreenTransition";
import { normalizeBaseUrl, PRODUCTION_API_URL } from "../src/services/api";
import { buildMobileCallAudioMode } from "../src/utils/callAudio";

describe("Mobile Call Speaker / Earpiece Routing", () => {
  it("sets playThroughEarpieceAndroid cleanly based on speaker mode", () => {
    const loud = buildMobileCallAudioMode("loudspeaker");
    expect(loud.playThroughEarpieceAndroid).toBe(false);
    expect(loud.playsInSilentModeIOS).toBe(true);

    const ear = buildMobileCallAudioMode("earpiece");
    expect(ear.playThroughEarpieceAndroid).toBe(true);
    expect(ear.allowsRecordingIOS).toBe(true);
  });
});

describe("Production API Default, Branding & Screen Transitions", () => {
  it("defaults empty base URLs directly to production Manageo domain", () => {
    expect(PRODUCTION_API_URL).toBe("https://manageo.axiomixs.com");
    expect(normalizeBaseUrl("")).toBe(PRODUCTION_API_URL);
    expect(normalizeBaseUrl(undefined)).toBe(PRODUCTION_API_URL);
  });

  it("exports AnimatedScreenTransition component for page switch animations", () => {
    expect(typeof AnimatedScreenTransition).toBe("function");
  });

  it("configures official Manageo branding and versionCode >= 4 in app.json", () => {
    const expo = appConfig.expo;
    expect(expo.icon).toBe("./assets/icon.png");
    expect(expo.splash?.image).toBe("./assets/icon.png");
    expect(expo.android?.adaptiveIcon?.foregroundImage).toBe(
      "./assets/adaptive-icon.png"
    );
    expect(Number(expo.android?.versionCode)).toBeGreaterThanOrEqual(4);
  });
});
