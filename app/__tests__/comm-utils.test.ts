import {
  AVATAR_PRESETS,
  getAvatarPresetConfig,
  getDefaultPresetForUser,
  isAvatarPreset,
  normalizeAvatarPresetId,
} from "../src/components/CharacterAvatar";
import { normalizeBaseUrl, resolveAssetUrl } from "../src/services/api";
import { getStitchPalette, STITCH_DARK, STITCH_LIGHT } from "../src/theme/stitch";
import {
  DEFAULT_GROUP_PERMISSIONS,
  extractMeetRoomCode,
  formatCompactDuration,
  getSenderColor,
  hasGroupPermission,
  isAudioAttachment,
  isImageAttachment,
  normalizeGroupPermissions,
} from "../src/utils/format";

describe("Manageo mobile utilities & theme", () => {
  test("Stitch Light and Dark palettes match design tokens", () => {
    expect(getStitchPalette("light")).toEqual(STITCH_LIGHT);
    expect(getStitchPalette("dark")).toEqual(STITCH_DARK);
    expect(STITCH_LIGHT.primary).toBe("#0369a1");
    expect(STITCH_DARK.primary).toBe("#7dd3fc");
    expect(STITCH_DARK.background).toBe("#0a0e1a");
  });

  test("formats call and voice durations cleanly", () => {
    expect(formatCompactDuration(0)).toBe("0:00");
    expect(formatCompactDuration(-5)).toBe("0:00");
    expect(formatCompactDuration(9)).toBe("0:09");
    expect(formatCompactDuration(75)).toBe("1:15");
    expect(formatCompactDuration(3665)).toBe("1:01:05");
  });

  test("extracts Manageo Meet room codes from invite messages", () => {
    expect(
      extractMeetRoomCode("Join here: https://manageo.app/dashboard/messages/meet/abc-1234-xyz")
    ).toBe("abc-1234-xyz");
    expect(extractMeetRoomCode("/dashboard/messages/meet/ROOM-99")).toBe("room-99");
    expect(extractMeetRoomCode("Regular chat message")).toBeNull();
  });

  test("classifies image and audio attachments accurately", () => {
    expect(
      isImageAttachment({ url: "/api/assets/chat/img", originalFilename: "photo.webp" })
    ).toBe(true);
    expect(
      isImageAttachment({ url: "/api/assets/chat/doc", resourceType: "image", originalFilename: "invoice.pdf" })
    ).toBe(false);
    expect(
      isAudioAttachment({ url: "/api/assets/chat/vn", originalFilename: "voice-note-123.m4a" })
    ).toBe(true);
    expect(
      isAudioAttachment({ url: "/api/assets/chat/ring", resourceType: "audio" })
    ).toBe(true);
  });

  test("generates deterministic sender colors and avatar presets including legacy aliases", () => {
    expect(getSenderColor("user-1")).toBe(getSenderColor("user-1"));
    expect(Object.keys(AVATAR_PRESETS)).toHaveLength(8);
    expect(normalizeAvatarPresetId("preset:aurora")).toBe("dev_coder");
    expect(normalizeAvatarPresetId("cyber")).toBe("gamer");
    expect(normalizeAvatarPresetId("preset:neon_cat")).toBe("neon_cat");
    expect(isAvatarPreset("preset:friendly_bot")).toBe(true);
    expect(isAvatarPreset("https://example.com/a.png")).toBe(false);
    expect(getAvatarPresetConfig("preset:prism").character).toBe("designer");
    expect(getDefaultPresetForUser("alice@manageo.app")).toMatch(/^preset:/);
  });

  test("resolves relative API asset paths against server base URL", () => {
    expect(normalizeBaseUrl("192.168.1.10:3000/")).toBe("http://192.168.1.10:3000");
    expect(
      resolveAssetUrl("https://app.manageo.io/", "/api/assets/manageo/chat/abc?resourceType=image")
    ).toBe("https://app.manageo.io/api/assets/manageo/chat/abc?resourceType=image");
    expect(resolveAssetUrl("http://localhost:3000", "preset:gamer")).toBe("preset:gamer");
  });

  test("normalizes group permissions and evaluates granular scopes accurately", () => {
    expect(normalizeGroupPermissions(null)).toEqual(DEFAULT_GROUP_PERMISSIONS);

    const conv = {
      type: "group",
      participants: [
        { userId: "admin-1", role: "admin" },
        { userId: "member-a", role: "member" },
        { userId: "member-b", role: "member" },
      ],
      groupPermissions: {
        sendMessages: "everyone",
        editGroupInfo: "selected_members",
        addMembers: "admins_only",
        startCalls: "selected_members",
        pinMessages: "selected_members",
        allowedInfoEditors: ["member-a"],
        allowedCallStarters: ["member-b"],
        allowedMessagePinners: ["member-a", "member-a"],
      },
    };

    expect(hasGroupPermission(conv, "admin-1", "addMembers")).toBe(true);
    expect(hasGroupPermission(conv, "admin-1", "pinMessages")).toBe(true);
    expect(hasGroupPermission(conv, "member-a", "sendMessages")).toBe(true);
    expect(hasGroupPermission(conv, "member-a", "editGroupInfo")).toBe(true);
    expect(hasGroupPermission(conv, "member-b", "editGroupInfo")).toBe(false);
    expect(hasGroupPermission(conv, "member-a", "addMembers")).toBe(false);
    expect(hasGroupPermission(conv, "member-b", "startCalls")).toBe(true);
    expect(hasGroupPermission(conv, "member-a", "pinMessages")).toBe(true);
    expect(hasGroupPermission(conv, "outsider", "sendMessages")).toBe(false);
    expect(hasGroupPermission({ type: "direct" }, "anyone", "pinMessages")).toBe(true);
  });
});
