import appConfig from "../app.json";
import appPkg from "../package.json";
import { AnimatedScreenTransition } from "../src/components/AnimatedScreenTransition";
import { ManageoLogo } from "../src/components/ManageoLogo";
import {
  getAdminOverview,
  getTrashItems,
  getWorkspaceAnalytics,
  normalizeBaseUrl,
  PRODUCTION_API_URL,
  sendAiChatMessage,
} from "../src/services/api";
import { buildMobileCallAudioMode } from "../src/utils/callAudio";

interface FsLike {
  existsSync(p: string): boolean;
  readFileSync(p: string): Uint8Array;
}
interface PathLike {
  resolve(...parts: string[]): string;
  join(...parts: string[]): string;
}

declare const __dirname: string;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs") as FsLike;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path") as PathLike;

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

describe("Production API Default, PWA Wrapper, Branding & Permissions", () => {
  it("defaults empty base URLs directly to production Manageo domain", () => {
    expect(PRODUCTION_API_URL).toBe("https://manageo.axiomixs.com");
    expect(normalizeBaseUrl("")).toBe(PRODUCTION_API_URL);
    expect(normalizeBaseUrl(undefined)).toBe(PRODUCTION_API_URL);
  });

  it("includes react-native-webview and expo-notifications dependencies for PWA mobile wrapper", () => {
    expect(typeof appPkg.dependencies?.["react-native-webview"]).toBe("string");
    expect(typeof appPkg.dependencies?.["expo-notifications"]).toBe("string");
  });

  it("exports AnimatedScreenTransition, ManageoLogo, and Trash/AI/Workspace/Admin API helpers", () => {
    expect(typeof AnimatedScreenTransition).toBe("function");
    expect(typeof ManageoLogo).toBe("function");
    expect(typeof getTrashItems).toBe("function");
    expect(typeof sendAiChatMessage).toBe("function");
    expect(typeof getWorkspaceAnalytics).toBe("function");
    expect(typeof getAdminOverview).toBe("function");
  });

  it("configures valid PNG Manageo logos/icons, New Arch compatibility, Chat Bubbles plugin, audio/camera/notification permissions, and versionCode >= 10", () => {
    const expo = appConfig.expo;
    expect(expo.newArchEnabled).toBe(true);
    expect(expo.userInterfaceStyle).toBe("dark");
    expect(expo.icon).toBe("./assets/icon.png");
    expect(expo.splash?.image).toBe("./assets/icon.png");
    expect(expo.android?.adaptiveIcon?.foregroundImage).toBe(
      "./assets/adaptive-icon.png"
    );
    expect(expo.android?.adaptiveIcon?.monochromeImage).toBe(
      "./assets/monochrome-icon.png"
    );
    expect(expo.plugins).toContain("./plugins/withAndroidChatBubbles");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const bubblesPlugin = require("../plugins/withAndroidChatBubbles");
    expect(typeof bubblesPlugin).toBe("function");
    expect(expo.android?.permissions).toContain("android.permission.INTERNET");
    expect(expo.android?.permissions).toContain("android.permission.CAMERA");
    expect(expo.android?.permissions).toContain("android.permission.RECORD_AUDIO");
    expect(expo.android?.permissions).toContain("android.permission.POST_NOTIFICATIONS");
    expect(expo.android?.permissions).not.toContain("android.permission.SYSTEM_ALERT_WINDOW");
    expect(Number(expo.android?.versionCode)).toBeGreaterThanOrEqual(10);

    const assetsDir = path.resolve(__dirname, "../assets");
    const pngMagic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (const fileName of [
      "icon.png",
      "adaptive-icon.png",
      "monochrome-icon.png",
      "logo.png",
      "logo-icon.png",
    ]) {
      const fullPath = path.join(assetsDir, fileName);
      expect(fs.existsSync(fullPath)).toBe(true);
      const bytes = fs.readFileSync(fullPath);
      expect(Array.from(bytes.slice(0, 8))).toEqual(pngMagic);
    }
  });
});
