interface FsDirent {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}

interface FsLike {
  existsSync(filePath: string): boolean;
  readdirSync(dirPath: string, options: { withFileTypes: true }): FsDirent[];
  readFileSync(filePath: string, encoding: string): string;
}

interface PathLike {
  join(...paths: string[]): string;
  relative(from: string, to: string): string;
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs") as FsLike;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path") as PathLike;

import {
  AVATAR_PRESET_IDS,
  AVATAR_PRESETS,
  getAvatarPresetConfig,
  getDefaultPresetForUser,
  isAvatarPreset,
  LEGACY_PRESET_MAP,
  normalizeAvatarPresetId,
  type AvatarPresetId,
  type LegacyAvatarPresetId,
} from "../src/components/CharacterAvatar";
import {
  callAction,
  clearChat,
  deleteCustomRingtone,
  deleteDraftUpload,
  extractMeetRoomCode,
  getAuthToken,
  getConversations,
  getMessages,
  getUsers,
  login,
  logout,
  openViewOnceMessage,
  pinMessage,
  resolveAssetUrl,
  sendMessage,
  setBaseUrl,
  updateConversation,
  uploadCustomRingtone,
} from "../src/services/api";
import {
  getStitchPalette,
  STITCH_DARK,
  STITCH_LIGHT,
  type StitchPalette,
} from "../src/theme/stitch";
import {
  deriveMobileCallStatus,
  formatCompactDuration,
  getSenderColor,
  hasGroupPermission,
  isAudioAttachment,
  isImageAttachment,
} from "../src/utils/format";

function collectSourceFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(fullPath));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

describe("Manageo Expo Companion Mobile App QA Suite", () => {
  describe("1. API Client (mobile-expo/src/services/api.ts)", () => {
    const originalFetch = globalThis.fetch;
    let fetchMock: jest.Mock;

    beforeEach(async () => {
      await setBaseUrl("http://192.168.1.42:3000");
      await logout();
      fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({}),
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
    });

    afterEach(async () => {
      await logout();
      globalThis.fetch = originalFetch;
      jest.resetAllMocks();
    });

    test("login calls POST /api/comm/mobile-auth, persists token, and attaches Bearer token on subsequent requests", async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              token: "mobile-jwt-token-xyz",
              user: {
                id: "user-1",
                name: "Alex Morgan",
                email: "alex@manageo.app",
              },
            }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              conversations: [{ id: "conv-1", name: "Engineering", type: "group" }],
            }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              users: [{ id: "user-2", name: "Sam", email: "sam@manageo.app", online: true }],
            }),
        });

      const authResult = await login("  alex@manageo.app  ", "super-secret");
      expect(authResult.token).toBe("mobile-jwt-token-xyz");
      expect(authResult.user.id).toBe("user-1");
      expect(getAuthToken()).toBe("mobile-jwt-token-xyz");

      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        "http://192.168.1.42:3000/api/comm/mobile-auth",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ email: "alex@manageo.app", password: "super-secret" }),
          headers: expect.objectContaining({
            "Content-Type": "application/json",
          }),
        })
      );
      const loginCallHeaders = fetchMock.mock.calls[0][1].headers as Record<string, string>;
      expect(loginCallHeaders.Authorization).toBeUndefined();

      const conversations = await getConversations();
      expect(conversations).toHaveLength(1);
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        "http://192.168.1.42:3000/api/comm/conversations",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer mobile-jwt-token-xyz",
          }),
        })
      );

      const users = await getUsers("sam");
      expect(users).toHaveLength(1);
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        "http://192.168.1.42:3000/api/comm/users?q=sam",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer mobile-jwt-token-xyz",
          }),
        })
      );
    });

    test("getMessages sends proper query parameters ?q=sprint&mediaOnly=1", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            messages: [],
            hasMore: false,
            nextCursor: null,
          }),
      });

      const res = await getMessages("conv/alpha", { q: "sprint", mediaOnly: true });
      expect(res.messages).toEqual([]);
      expect(res.hasMore).toBe(false);
      expect(fetchMock).toHaveBeenCalledWith(
        "http://192.168.1.42:3000/api/comm/conversations/conv%2Falpha/messages?q=sprint&mediaOnly=1",
        expect.any(Object)
      );
    });

    test("clearChat calls POST /api/comm/conversations/<id>/clear", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ cleared: true, modifiedCount: 12 }),
      });

      const res = await clearChat("conv-42");
      expect(res).toEqual({ cleared: true, modifiedCount: 12 });
      expect(fetchMock).toHaveBeenCalledWith(
        "http://192.168.1.42:3000/api/comm/conversations/conv-42/clear",
        expect.objectContaining({
          method: "POST",
        })
      );
    });

    test("callAction sends expected POST payload for join, leave, end, and mute_all", async () => {
      const actions: Array<"join" | "leave" | "end" | "mute_all"> = [
        "join",
        "leave",
        "end",
        "mute_all",
      ];

      for (const action of actions) {
        await callAction("call-abc", { action });
      }

      expect(fetchMock).toHaveBeenCalledTimes(4);
      actions.forEach((action, index) => {
        expect(fetchMock).toHaveBeenNthCalledWith(
          index + 1,
          "http://192.168.1.42:3000/api/comm/calls/call-abc",
          expect.objectContaining({
            method: "POST",
            body: JSON.stringify({ action }),
            headers: expect.objectContaining({
              "Content-Type": "application/json",
            }),
          })
        );
      });
    });

    test("updateConversation sends expected PATCH payload for groupPermissions and updateMemberRole", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ conversation: { id: "grp-7" } }),
      });

      const patch = {
        groupPermissions: {
          sendMessages: "admins_only" as const,
          editGroupInfo: "admins_only" as const,
          addMembers: "everyone" as const,
          startCalls: "admins_only" as const,
        },
        updateMemberRole: {
          userId: "user-9",
          role: "admin" as const,
        },
      };

      const res = await updateConversation("grp-7", patch);
      expect(res.conversation?.id).toBe("grp-7");
      expect(fetchMock).toHaveBeenCalledWith(
        "http://192.168.1.42:3000/api/comm/conversations/grp-7",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify(patch),
          headers: expect.objectContaining({
            "Content-Type": "application/json",
          }),
        })
      );
    });

    test("uploadCustomRingtone and deleteCustomRingtone send expected POST and DELETE calls", async () => {
      const uploadedSettings = {
        ringtone: "custom" as const,
        ringtoneVolume: 0.9,
        muteMessageChime: false,
        customRingtoneUrl: "/api/assets/manageo/ringtone/custom.mp3",
        customRingtoneName: "chime.mp3",
      };
      const resetSettings = {
        ringtone: "manageo_chime" as const,
        ringtoneVolume: 0.9,
        muteMessageChime: false,
      };

      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ commSettings: uploadedSettings }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ commSettings: resetSettings }),
        });

      const uploadRes = await uploadCustomRingtone("file:///tmp/chime.mp3", "chime.mp3", "audio/mpeg");
      expect(uploadRes.commSettings.ringtone).toBe("custom");
      expect(uploadRes.commSettings.customRingtoneName).toBe("chime.mp3");

      const [postUrl, postInit] = fetchMock.mock.calls[0];
      expect(postUrl).toBe("http://192.168.1.42:3000/api/comm/ringtone-upload");
      expect(postInit.method).toBe("POST");
      expect(postInit.body).toBeInstanceOf(FormData);
      expect((postInit.body as FormData).get("filename")).toBe("chime.mp3");
      expect((postInit.headers as Record<string, string>)["Content-Type"]).toBeUndefined();

      const deleteRes = await deleteCustomRingtone();
      expect(deleteRes.commSettings.ringtone).toBe("manageo_chime");
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        "http://192.168.1.42:3000/api/comm/ringtone-upload",
        expect.objectContaining({
          method: "DELETE",
        })
      );
    });

    test("resolveAssetUrl and extractMeetRoomCode handle relative, absolute, preset, and meet URLs", () => {
      expect(resolveAssetUrl("https://app.manageo.io/", "/api/assets/chat/123")).toBe(
        "https://app.manageo.io/api/assets/chat/123"
      );
      expect(resolveAssetUrl("http://localhost:3000", "api/assets/chat/123")).toBe(
        "http://localhost:3000/api/assets/chat/123"
      );
      expect(resolveAssetUrl("http://localhost:3000", "https://cdn.example.com/a.png")).toBe(
        "https://cdn.example.com/a.png"
      );
      expect(resolveAssetUrl("http://localhost:3000", "preset:dev_coder")).toBe("preset:dev_coder");
      expect(resolveAssetUrl("http://localhost:3000", null)).toBe("");
      expect(resolveAssetUrl("http://localhost:3000", "   ")).toBe("");

      expect(
        extractMeetRoomCode("Join video call: https://manageo.app/dashboard/messages/meet/Alpha-99-Room")
      ).toBe("alpha-99-room");
      expect(extractMeetRoomCode("/dashboard/messages/meet/sprint-sync-01")).toBe("sprint-sync-01");
      expect(extractMeetRoomCode("")).toBeNull();
      expect(extractMeetRoomCode("No meeting link here")).toBeNull();
    });

    test("pinMessage, getMessages({ pinnedOnly: true }), view-once API, and deleteDraftUpload issue expected requests", async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ message: { id: "msg-9", pinnedAt: "2026-12-10T00:00:00Z" } }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ messages: [{ id: "msg-9" }], hasMore: false, nextCursor: null }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          text: async () => JSON.stringify({ message: { id: "msg-vo", viewOnce: true } }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              attachments: [{ url: "/api/assets/x", publicId: "manageo/chat/x" }],
              openedAt: "2026-12-10T00:01:00Z",
              message: { id: "msg-vo", viewOnce: true, viewOnceOpened: true },
            }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ deleted: true }),
        });

      const pinned = await pinMessage("conv-1", "msg-9", true);
      expect(pinned.message.id).toBe("msg-9");
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        "http://192.168.1.42:3000/api/comm/conversations/conv-1/messages/msg-9",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ pinned: true }),
        })
      );

      const pinnedList = await getMessages("conv-1", { pinnedOnly: true });
      expect(pinnedList.messages).toHaveLength(1);
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        "http://192.168.1.42:3000/api/comm/conversations/conv-1/messages?pinnedOnly=1",
        expect.any(Object)
      );

      const sentVo = await sendMessage("conv-1", {
        attachments: [{ url: "https://cdn.test/vo.png", publicId: "manageo/chat/x", resourceType: "image" }],
        viewOnce: true,
      });
      expect(sentVo.message.viewOnce).toBe(true);
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        "http://192.168.1.42:3000/api/comm/conversations/conv-1/messages",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining('"viewOnce":true'),
        })
      );

      const opened = await openViewOnceMessage("conv-1", "msg-vo");
      expect(opened.message.viewOnceOpened).toBe(true);
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        "http://192.168.1.42:3000/api/comm/conversations/conv-1/messages/msg-vo/view-once",
        expect.objectContaining({ method: "POST" })
      );

      const delDraft = await deleteDraftUpload("manageo/chat/draft-1", "image");
      expect(delDraft.deleted).toBe(true);
      expect(fetchMock).toHaveBeenNthCalledWith(
        5,
        "http://192.168.1.42:3000/api/comm/upload?publicId=manageo%2Fchat%2Fdraft-1&resourceType=image",
        expect.objectContaining({ method: "DELETE" })
      );
    });
  });

  describe("2. Illustrated Character Avatars & Legacy Aliases", () => {
    const expectedPresets: AvatarPresetId[] = [
      "dev_coder",
      "designer",
      "astronaut",
      "cyber_fox",
      "neon_cat",
      "friendly_bot",
      "scholar",
      "gamer",
    ];

    const expectedLegacyAliases: Record<LegacyAvatarPresetId, AvatarPresetId> = {
      aurora: "dev_coder",
      cyber: "gamer",
      emerald: "astronaut",
      sunset: "cyber_fox",
      nebula: "neon_cat",
      indigo: "scholar",
      minimal: "friendly_bot",
      prism: "designer",
    };

    test("all 8 character presets resolve cleanly with complete palette fields and no Sparkles references", () => {
      expect(AVATAR_PRESET_IDS).toEqual(expectedPresets);
      expect(Object.keys(AVATAR_PRESETS)).toHaveLength(8);

      for (const presetId of expectedPresets) {
        expect(normalizeAvatarPresetId(presetId)).toBe(presetId);
        expect(normalizeAvatarPresetId(`preset:${presetId}`)).toBe(presetId);
        expect(isAvatarPreset(`preset:${presetId}`)).toBe(true);
        expect(isAvatarPreset(presetId)).toBe(false);

        const cfg = getAvatarPresetConfig(`preset:${presetId}`);
        expect(cfg.id).toBe(presetId);
        expect(cfg.character).toBe(presetId);
        expect(cfg.label.length).toBeGreaterThan(0);
        expect(cfg.bgFrom).toMatch(/^#[0-9a-f]{6}$/i);
        expect(cfg.bgTo).toMatch(/^#[0-9a-f]{6}$/i);
        expect(cfg.accent).toMatch(/^#[0-9a-f]{6}$/i);
        expect(cfg.skin).toMatch(/^#[0-9a-f]{6}$/i);
        expect(cfg.hair).toMatch(/^#[0-9a-f]{6}$/i);
        expect(cfg.shirt).toMatch(/^#[0-9a-f]{6}$/i);
        expect(JSON.stringify(cfg)).not.toMatch(/sparkles/i);
      }

      expect(normalizeAvatarPresetId("unknown")).toBeNull();
      expect(normalizeAvatarPresetId(null)).toBeNull();
      expect(getAvatarPresetConfig("unknown").id).toBe("dev_coder");
      expect(isAvatarPreset(getDefaultPresetForUser("qa@manageo.app"))).toBe(true);
    });

    test("all 8 legacy aliases normalize and resolve to their corresponding character presets", () => {
      const legacyKeys = Object.keys(expectedLegacyAliases) as LegacyAvatarPresetId[];
      expect(legacyKeys).toHaveLength(8);
      expect(LEGACY_PRESET_MAP).toEqual(expectedLegacyAliases);

      for (const legacyId of legacyKeys) {
        const target = expectedLegacyAliases[legacyId];
        expect(normalizeAvatarPresetId(legacyId)).toBe(target);
        expect(normalizeAvatarPresetId(`preset:${legacyId}`)).toBe(target);
        expect(isAvatarPreset(`preset:${legacyId}`)).toBe(true);

        const cfg = getAvatarPresetConfig(`preset:${legacyId}`);
        expect(cfg.id).toBe(target);
        expect(cfg.character).toBe(target);
        expect(JSON.stringify(cfg)).not.toMatch(/sparkles/i);
      }
    });
  });

  describe("3. Zero AI Sparkles Static Guard across mobile-expo/src/**", () => {
    test("no .ts or .tsx file under mobile-expo/src/ contains Sparkles", () => {
      const cwd = process.cwd();
      const candidateSrc = path.join(cwd, "src");
      const srcRoot = fs.existsSync(candidateSrc)
        ? candidateSrc
        : path.join(cwd, "mobile-expo", "src");
      const files = collectSourceFiles(srcRoot);
      expect(files.length).toBeGreaterThan(0);

      const matches: string[] = [];
      for (const filePath of files) {
        const content = fs.readFileSync(filePath, "utf8");
        if (/\bSparkles\b|sparkles/i.test(content)) {
          matches.push(path.relative(srcRoot, filePath));
        }
      }

      expect(matches).toEqual([]);
    });
  });

  describe("4. Format Utilities & Stitch Dark/Light Palettes", () => {
    test("isAudioAttachment classifies audio filenames, voice-notes, and resourceType correctly", () => {
      expect(isAudioAttachment({ url: "/api/assets/1", originalFilename: "ringtone.mp3" })).toBe(true);
      expect(isAudioAttachment({ url: "/api/assets/2", originalFilename: "memo.M4A" })).toBe(true);
      expect(isAudioAttachment({ url: "/api/assets/3", originalFilename: "clip.ogg" })).toBe(true);
      expect(isAudioAttachment({ url: "/api/assets/4", originalFilename: "voice-note-99" })).toBe(true);
      expect(isAudioAttachment({ url: "/api/assets/5", resourceType: "audio" })).toBe(true);
      expect(isAudioAttachment({ url: "/api/assets/6", originalFilename: "report.pdf", resourceType: "raw" })).toBe(false);
    });

    test("isImageAttachment classifies image filenames and resourceType while excluding PDFs", () => {
      expect(isImageAttachment({ url: "/api/assets/1", originalFilename: "avatar.png" })).toBe(true);
      expect(isImageAttachment({ url: "/api/assets/2", originalFilename: "photo.JPEG" })).toBe(true);
      expect(isImageAttachment({ url: "/api/assets/3", originalFilename: "banner.webp" })).toBe(true);
      expect(isImageAttachment({ url: "/api/assets/4", resourceType: "image" })).toBe(true);
      expect(
        isImageAttachment({ url: "/api/assets/5", resourceType: "image", originalFilename: "contract.pdf" })
      ).toBe(false);
      expect(
        isImageAttachment({ url: "/api/assets/6", resourceType: "raw", originalFilename: "notes.txt" })
      ).toBe(false);
    });

    test("formatCompactDuration formats zero, negative, non-finite, seconds, minutes, and hours", () => {
      expect(formatCompactDuration(0)).toBe("0:00");
      expect(formatCompactDuration(-10)).toBe("0:00");
      expect(formatCompactDuration(Number.NaN)).toBe("0:00");
      expect(formatCompactDuration(Number.POSITIVE_INFINITY)).toBe("0:00");
      expect(formatCompactDuration(5.9)).toBe("0:05");
      expect(formatCompactDuration(65)).toBe("1:05");
      expect(formatCompactDuration(3600)).toBe("1:00:00");
      expect(formatCompactDuration(3729)).toBe("1:02:09");
    });

    test("getSenderColor returns deterministic valid hex colors", () => {
      const a1 = getSenderColor("user-alpha");
      const a2 = getSenderColor("user-alpha");
      const emptyDefault = getSenderColor("");
      const nullDefault = getSenderColor(null);

      expect(a1).toBe(a2);
      expect(a1).toMatch(/^#[0-9a-f]{6}$/i);
      expect(emptyDefault).toBe(nullDefault);
      expect(emptyDefault).toMatch(/^#[0-9a-f]{6}$/i);
    });

    test("STITCH_LIGHT and STITCH_DARK define identical, complete token sets including bubble colors", () => {
      const requiredBubbleTokens: Array<keyof StitchPalette> = [
        "bubbleIncoming",
        "bubbleIncomingBorder",
        "bubbleIncomingText",
        "bubbleIncomingMeta",
        "bubbleOutgoing",
        "bubbleOutgoingBorder",
        "bubbleOutgoingText",
        "bubbleOutgoingMeta",
        "bubbleReplyBgIncoming",
        "bubbleReplyBgOutgoing",
        "tickDefault",
        "tickRead",
        "onlineDot",
      ];

      const lightKeys = Object.keys(STITCH_LIGHT).sort();
      const darkKeys = Object.keys(STITCH_DARK).sort();
      expect(lightKeys).toEqual(darkKeys);
      expect(STITCH_LIGHT.mode).toBe("light");
      expect(STITCH_DARK.mode).toBe("dark");
      expect(getStitchPalette("light")).toBe(STITCH_LIGHT);
      expect(getStitchPalette("dark")).toBe(STITCH_DARK);

      for (const token of requiredBubbleTokens) {
        expect(typeof STITCH_LIGHT[token]).toBe("string");
        expect(STITCH_LIGHT[token].length).toBeGreaterThan(0);
        expect(typeof STITCH_DARK[token]).toBe("string");
        expect(STITCH_DARK[token].length).toBeGreaterThan(0);
      }

      for (const key of lightKeys as Array<keyof StitchPalette>) {
        expect(typeof STITCH_LIGHT[key]).toBe("string");
        expect(STITCH_LIGHT[key].trim().length).toBeGreaterThan(0);
        expect(typeof STITCH_DARK[key]).toBe("string");
        expect(STITCH_DARK[key].trim().length).toBeGreaterThan(0);
      }
    });

    test("hasGroupPermission enforces everyone, admins_only, and selected_members allowlists", () => {
      const baseConv = {
        type: "group" as const,
        participants: [
          { userId: "admin-1", role: "admin" as const },
          { userId: "member-allowed", role: "member" as const },
          { userId: "member-blocked", role: "member" as const },
        ],
        groupPermissions: {
          sendMessages: "everyone" as const,
          editGroupInfo: "admins_only" as const,
          addMembers: "admins_only" as const,
          startCalls: "admins_only" as const,
          pinMessages: "selected_members" as const,
          allowedSenders: [],
          allowedInfoEditors: [],
          allowedMemberAdders: [],
          allowedCallStarters: [],
          allowedMessagePinners: ["member-allowed"],
        },
      };

      expect(hasGroupPermission(baseConv, "member-blocked", "sendMessages")).toBe(true);
      expect(hasGroupPermission(baseConv, "member-allowed", "editGroupInfo")).toBe(false);
      expect(hasGroupPermission(baseConv, "admin-1", "pinMessages")).toBe(true);
      expect(hasGroupPermission(baseConv, "member-allowed", "pinMessages")).toBe(true);
      expect(hasGroupPermission(baseConv, "member-blocked", "pinMessages")).toBe(false);
    });

    test("deriveMobileCallStatus handles calling, ringing, waiting, connecting, and connected timer states", () => {
      const hostOnly = [
        {
          userId: "u1",
          name: "Host",
          joinedAt: 1000,
          media: {
            audioEnabled: true,
            videoEnabled: false,
            screenSharing: false,
            handRaised: false,
          },
        },
      ];

      expect(
        deriveMobileCallStatus(
          {
            status: "ringing",
            participants: hostOnly,
            invitedUserIds: ["u2"],
            calleeOnline: false,
            answeredAt: null,
            connectedAt: null,
          },
          "u1"
        )
      ).toMatchObject({ phase: "calling", label: "Calling...", showTimer: false, connectedAt: null });

      expect(
        deriveMobileCallStatus(
          {
            status: "ringing",
            participants: hostOnly,
            invitedUserIds: ["u2"],
            invitedOnlineUserIds: ["u2"],
            calleeOnline: true,
            answeredAt: null,
            connectedAt: null,
          },
          "u1"
        )
      ).toMatchObject({ phase: "ringing", label: "Ringing...", showTimer: false, connectedAt: null });

      expect(
        deriveMobileCallStatus(
          {
            status: "active",
            participants: hostOnly,
            invitedUserIds: [],
            answeredAt: null,
            connectedAt: null,
          },
          "u1"
        )
      ).toMatchObject({ phase: "waiting", showTimer: false, connectedAt: null });

      const twoPeers = [
        ...hostOnly,
        {
          userId: "u2",
          name: "Peer",
          joinedAt: 2000,
          media: {
            audioEnabled: true,
            videoEnabled: false,
            screenSharing: false,
            handRaised: false,
          },
        },
      ];

      expect(
        deriveMobileCallStatus(
          {
            status: "active",
            participants: twoPeers,
            invitedUserIds: ["u2"],
            answeredAt: null,
            connectedAt: null,
          },
          "u1"
        )
      ).toMatchObject({ phase: "connecting", label: "Connecting...", showTimer: false });

      expect(
        deriveMobileCallStatus(
          {
            status: "active",
            participants: twoPeers,
            invitedUserIds: ["u2"],
            answeredAt: 2000,
            connectedAt: 3500,
          },
          "u1"
        )
      ).toMatchObject({ phase: "connected", label: "Connected", showTimer: true, connectedAt: 3500 });
    });

    test("withAndroidChatBubbles plugin exposes diagnostics and avoids invalid Kotlin regex escapes", () => {
      const pluginPath = path.join(__dirname, "../plugins/withAndroidChatBubbles.js");
      const appJsonPath = path.join(__dirname, "../app.json");
      const pluginSrc = fs.readFileSync(pluginPath, "utf-8");
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const bubblesPlugin = require("../plugins/withAndroidChatBubbles") as {
        MANAGEO_BUBBLES_MODULE_KT: string;
        MANAGEO_FIREBASE_MESSAGING_SERVICE_KT: string;
      };
      const appConfig = JSON.parse(fs.readFileSync(appJsonPath, "utf-8")) as {
        expo?: {
          android?: {
            versionCode?: number;
            googleServicesFile?: string;
            softwareKeyboardLayoutMode?: string;
          };
        };
      };
      const appTsxSrc = fs.readFileSync(path.join(__dirname, "../App.tsx"), "utf-8");

      expect(appConfig.expo?.android?.versionCode).toBe(15);
      expect(appConfig.expo?.android?.softwareKeyboardLayoutMode).toBe("resize");
      expect(appConfig.expo?.android?.googleServicesFile).toBe("./google-services.json");
      expect(fs.existsSync(path.join(__dirname, "../google-services.json"))).toBe(true);
      expect(pluginSrc).toContain("getBubbleStatus");
      expect(pluginSrc).toContain("openSystemBubbleSettings");
      expect(pluginSrc).toContain("getFcmToken");
      expect(pluginSrc).toContain("getInitialNotificationUrl");
      expect(pluginSrc).toContain("setCallAudioRoute");
      expect(pluginSrc).toContain("AudioManager.MODE_IN_COMMUNICATION");
      expect(pluginSrc).toContain("onShowFileChooser");
      expect(pluginSrc).toContain("onPermissionRequest");
      expect(pluginSrc).toContain("ManageoFirebaseMessagingService");
      expect(pluginSrc).toContain("com.google.firebase:firebase-messaging");
      expect(pluginSrc).toContain("manageo-bubble-view");
      expect(pluginSrc).toContain("__MANAGEO_CTX_GUARD__");
      expect(pluginSrc).not.toContain('Regex("\\\\s+")');
      expect(pluginSrc).not.toContain('Regex("\\s+")');
      expect(bubblesPlugin.MANAGEO_BUBBLES_MODULE_KT).not.toContain('promise.resolve("{"');
      expect(bubblesPlugin.MANAGEO_BUBBLES_MODULE_KT).toContain("JSONObject().apply");
      expect(bubblesPlugin.MANAGEO_BUBBLES_MODULE_KT).toContain("fun setCallAudioRoute");
      expect(bubblesPlugin.MANAGEO_FIREBASE_MESSAGING_SERVICE_KT).toContain("onMessageReceived");
      expect(bubblesPlugin.MANAGEO_FIREBASE_MESSAGING_SERVICE_KT).toContain("postChatBubble");
      expect(bubblesPlugin.MANAGEO_FIREBASE_MESSAGING_SERVICE_KT).toContain("emitFcmToken");
      expect(appTsxSrc).toContain("onRenderProcessGone");
      expect(appTsxSrc).toContain("isTopFrame");
      expect(appTsxSrc).toContain("__MANAGEO_CTX_GUARD__");
      expect(appTsxSrc).toContain("manageo_set_audio_route");
    });
  });
});
