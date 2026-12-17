import fs from "fs";
import path from "path";
import React from "react";
import { renderToString } from "react-dom/server";
import { isAudioAsset, isImageAsset, isVideoAsset } from "@/lib/media-utils";
import {
  hasGroupPermission,
  normalizeGroupPermissions,
} from "@/lib/comm/permissions";
import { CommAvatar } from "@/components/comm/CommAvatar";
import { detectPreviewFileType } from "@/components/ui/FilePreviewModal";
import {
  AVATAR_PRESET_IDS,
  AVATAR_PRESETS,
  getAvatarPresetConfig,
  LEGACY_PRESET_MAP,
  normalizeAvatarPresetId,
  resolveUserAvatarUrl,
  type LegacyAvatarPresetId,
} from "@/lib/comm/avatars";

describe("Messaging Media Classification, Group Permissions, Character Avatars & Zero AI Sparkles", () => {
  describe("1. Media & Voice Note Classification", () => {
    it("isAudioAsset classifies voice notes, audio extensions, and audio MIME types accurately", () => {
      expect(
        isAudioAsset({
          originalFilename: "voice-note-123.webm",
          resourceType: "video",
          url: "/api/assets/chat/voice-note-123.webm",
        })
      ).toBe(true);
      expect(
        isAudioAsset({
          originalFilename: "clip.mp3",
          resourceType: "video",
          url: "/api/assets/chat/clip.mp3",
        })
      ).toBe(true);
      expect(
        isAudioAsset({
          originalFilename: "photo.png",
          resourceType: "image",
          url: "/api/assets/chat/photo.png",
        })
      ).toBe(false);
    });

    it("isImageAsset and isVideoAsset classify media extensions accurately", () => {
      expect(
        isImageAsset({
          originalFilename: "screenshot.png",
          resourceType: "image",
          url: "/api/assets/chat/screenshot.png",
        })
      ).toBe(true);
      expect(
        isImageAsset({
          originalFilename: "report.pdf",
          resourceType: "raw",
          url: "/api/assets/chat/report.pdf",
        })
      ).toBe(false);
      expect(
        isVideoAsset({
          originalFilename: "demo.mp4",
          resourceType: "video",
          url: "/api/assets/chat/demo.mp4",
        })
      ).toBe(true);
      expect(
        isVideoAsset({
          originalFilename: "voice-note-1.webm",
          resourceType: "video",
          url: "/api/assets/chat/voice-note-1.webm",
        })
      ).toBe(false);
    });

    it("detectPreviewFileType resolves lightbox types cleanly", () => {
      expect(
        detectPreviewFileType({
          title: "pic.webp",
          url: "/api/assets/pic.webp",
          originalFilename: "pic.webp",
          resourceType: "image",
        })
      ).toBe("image");
      expect(
        detectPreviewFileType({
          title: "note.ogg",
          url: "/api/assets/note.ogg",
          originalFilename: "note.ogg",
          resourceType: "video",
        })
      ).toBe("audio");
      expect(
        detectPreviewFileType({
          title: "clip.mp4",
          url: "/api/assets/clip.mp4",
          originalFilename: "clip.mp4",
          resourceType: "video",
        })
      ).toBe("video");
      expect(
        detectPreviewFileType({
          title: "invoice.pdf",
          url: "/api/assets/invoice.pdf",
          originalFilename: "invoice.pdf",
          resourceType: "raw",
        })
      ).toBe("pdf");
    });
  });

  describe("2. Granular Group Permissions", () => {
    it("normalizes defaults and enforces admins_only, everyone, and selected_members scopes", () => {
      const defaults = normalizeGroupPermissions(null);
      expect(defaults.sendMessages).toBe("everyone");
      expect(defaults.editGroupInfo).toBe("admins_only");
      expect(defaults.pinMessages).toBe("admins_only");

      const groupConv = {
        type: "group",
        participants: [
          { userId: "admin-1", role: "admin" },
          { userId: "member-1", role: "member" },
          { userId: "member-2", role: "member" },
        ],
        groupPermissions: {
          sendMessages: "selected_members",
          allowedSenders: ["member-1"],
          pinMessages: "admins_only",
        },
      };

      expect(hasGroupPermission(groupConv, "admin-1", "sendMessages")).toBe(true);
      expect(hasGroupPermission(groupConv, "admin-1", "pinMessages")).toBe(true);
      expect(hasGroupPermission(groupConv, "member-1", "sendMessages")).toBe(true);
      expect(hasGroupPermission(groupConv, "member-2", "sendMessages")).toBe(false);
      expect(hasGroupPermission(groupConv, "member-1", "pinMessages")).toBe(false);
      expect(hasGroupPermission(groupConv, "outsider", "sendMessages")).toBe(false);
    });
  });

  describe("3. Illustrated Character Avatars & Zero AI Sparkles Check", () => {
    it("normalizes all 8 AVATAR_PRESET_IDS and all legacy aliases, and resolves avatars deterministically", () => {
      expect(AVATAR_PRESET_IDS).toHaveLength(8);

      for (const presetId of AVATAR_PRESET_IDS) {
        expect(normalizeAvatarPresetId(presetId)).toBe(presetId);
        expect(normalizeAvatarPresetId(`preset:${presetId}`)).toBe(presetId);
        const cfg = getAvatarPresetConfig(`preset:${presetId}`);
        expect(cfg).toEqual(AVATAR_PRESETS[presetId]);
        expect(cfg.character).toBe(presetId);

        const html = renderToString(
          React.createElement(CommAvatar, {
            name: cfg.label,
            avatarUrl: `preset:${presetId}`,
            size: "md",
          })
        );
        expect(html).toContain("<svg");
        expect(html).toContain(`bg-${presetId}`);
      }

      const legacyKeys = Object.keys(LEGACY_PRESET_MAP) as LegacyAvatarPresetId[];
      expect(legacyKeys).toEqual([
        "aurora",
        "cyber",
        "emerald",
        "sunset",
        "nebula",
        "indigo",
        "minimal",
        "prism",
      ]);

      for (const legacyKey of legacyKeys) {
        const mapped = normalizeAvatarPresetId(legacyKey);
        expect(mapped).toBe(LEGACY_PRESET_MAP[legacyKey]);
        expect(AVATAR_PRESET_IDS).toContain(mapped);
        expect(normalizeAvatarPresetId(`preset:${legacyKey}`)).toBe(mapped);
        const cfg = getAvatarPresetConfig(`preset:${legacyKey}`);
        expect(cfg.id).toBe(mapped);
      }

      expect(normalizeAvatarPresetId("unknown-preset")).toBeNull();
      expect(normalizeAvatarPresetId("")).toBeNull();

      const first = resolveUserAvatarUrl({ id: "user-seed-42", name: "Alice" });
      const second = resolveUserAvatarUrl({ id: "user-seed-42", name: "Alice" });
      expect(first).toBe(second);
      expect(first.startsWith("preset:")).toBe(true);
      expect(AVATAR_PRESET_IDS).toContain(normalizeAvatarPresetId(first));

      expect(resolveUserAvatarUrl({ id: "u1", avatarUrl: "preset:aurora" })).toBe(
        "preset:dev_coder"
      );
      expect(
        resolveUserAvatarUrl({
          id: "u1",
          avatarUrl: "preset:aurora",
          avatarPublicId: "manageo/avatars/u1",
        })
      ).toBe("/api/assets/manageo/avatars/u1?resourceType=image");
    });

    it("contains ZERO Sparkles references across src/components/comm/ and AiIncidentWatchdogCard.tsx", () => {
      const rootDir = process.cwd();
      const commDir = path.join(rootDir, "src", "components", "comm");
      const tsxFiles: string[] = [];

      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
            tsxFiles.push(full);
          }
        }
      };
      walk(commDir);
      tsxFiles.push(
        path.join(rootDir, "src", "components", "admin", "AiIncidentWatchdogCard.tsx")
      );

      expect(tsxFiles.length).toBeGreaterThan(0);

      for (const filePath of tsxFiles) {
        const content = fs.readFileSync(filePath, "utf8");
        expect(content).not.toContain("Sparkles");
      }
    });

    it("MiniMessengerWidget & GlobalCallLayer wire Stitch floating quick chat without AI icons", () => {
      const rootDir = process.cwd();
      const miniSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "MiniMessengerWidget.tsx"),
        "utf8"
      );
      const layerSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "GlobalCallLayer.tsx"),
        "utf8"
      );
      expect(layerSrc).toContain("<MiniMessengerWidget />");
      expect(miniSrc).toContain("/dashboard/messages");
      expect(miniSrc).toContain("bg-surface-container-low");
      expect(miniSrc).toContain("bg-stitch-primary");
      expect(miniSrc).not.toContain("zinc-");
      expect(miniSrc).not.toContain("gray-");
    });
  });

  describe("4. PWA / App Long-Press Context Menu Suppression & Archive UX", () => {
    it("suppresses native browser callouts in globals.css & SafeAreaManager while keeping inputs editable", () => {
      const rootDir = process.cwd();
      const cssSrc = fs.readFileSync(
        path.join(rootDir, "src", "app", "globals.css"),
        "utf8"
      );
      const safeAreaSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "pwa", "SafeAreaManager.tsx"),
        "utf8"
      );
      const layoutSrc = fs.readFileSync(
        path.join(rootDir, "src", "app", "layout.tsx"),
        "utf8"
      );
      const translateSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "public", "GoogleTranslateScript.tsx"),
        "utf8"
      );

      expect(cssSrc).toContain("html.pwa-standalone");
      expect(cssSrc).toContain("-webkit-touch-callout: none");
      expect(cssSrc).toContain("-webkit-user-select: text !important");
      expect(cssSrc).toContain(".goog-text-highlight");
      expect(cssSrc).toContain(".VIpgJd-yAWNEb-L7lbkb");
      expect(cssSrc).toContain("@media (hover: none) and (pointer: coarse)");

      expect(safeAreaSrc).toContain('document.addEventListener("contextmenu", handleContextMenu)');
      expect(safeAreaSrc).toContain("contenteditable");
      expect(safeAreaSrc).toContain(".allow-native-contextmenu");
      expect(safeAreaSrc).toContain(".allow-select");
      expect(safeAreaSrc).not.toContain("if (!isAppMode) return;");

      expect(layoutSrc).toContain('<meta name="google" content="notranslate" />');
      expect(translateSrc).toContain("shouldLoadTranslate");
      expect(translateSrc).toContain("manageo-language-updated");
    });

    it("MessengerWorkspace handles long-press/contextmenu on active & archived rows, bubbles, and mobile archive notice", () => {
      const rootDir = process.cwd();
      const wsSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "MessengerWorkspace.tsx"),
        "utf8"
      );
      const miniSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "MiniMessengerWidget.tsx"),
        "utf8"
      );

      expect(wsSrc).toContain('data-row-menu-popover="true"');
      expect(wsSrc).toContain('data-row-menu-sheet="true"');
      expect(wsSrc).toContain("openRowQuickMenu(aconv.id)");
      expect(wsSrc).toContain("openRowQuickMenu(conv.id)");
      expect(wsSrc).toContain("bubbleSheetOpenedAtRef");
      expect(wsSrc).toContain("handleLeaveGroupRow");
      expect(wsSrc).toContain("handleDeleteConversationRow");
      expect(miniSrc).toContain("archivedMiniConvs");
      expect(miniSrc).toContain("handleMiniToggleConv");
    });
  });

  describe("5. WhatsApp Swipe-to-Reply, Composer Collapse, Call Z-Index & Multi-Device Push", () => {
    it("enforces axis-locked swipe-to-reply, composer collapse while typing, and latest-message scroll pin", () => {
      const rootDir = process.cwd();
      const wsSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "MessengerWorkspace.tsx"),
        "utf8"
      );
      const miniSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "MiniMessengerWidget.tsx"),
        "utf8"
      );

      expect(wsSrc).toContain("swipeAxisRef");
      expect(wsSrc).toContain("overflow-x-hidden overflow-y-auto");
      expect(wsSrc).toContain("touch-pan-y");
      expect(wsSrc).toContain("composerToolsExpanded");
      expect(wsSrc).toContain('aria-label="Show emoji and attachments"');
      expect(wsSrc).toContain("pendingInitialScrollConvRef");
      expect(wsSrc).toContain("ResizeObserver");
      expect(wsSrc).toContain("showScrollToBottom");

      expect(miniSrc).toContain("miniSwipeAxisRef");
      expect(miniSrc).toContain("composerToolsExpanded");
      expect(miniSrc).toContain('aria-label="Show emoji and attachments"');
      expect(miniSrc).toContain("pendingInitialScrollRef");
      expect(miniSrc).toContain("closeMiniChat()");
      expect(miniSrc).toContain("prevMiniListHeightRef");
      expect(miniSrc).toContain("miniKeyboardPinUntilRef");
      expect(miniSrc).toContain("pinMiniToLatestForKeyboard");

      expect(wsSrc).not.toContain('document.addEventListener("mousedown", onDown)');
      expect(wsSrc).toContain('data-row-menu-trigger="true"');
      expect(wsSrc).toContain('[data-row-menu-trigger="true"]');
      expect(wsSrc).toContain("prevScrollClientHeightRef");
      expect(wsSrc).toContain("keyboardPinUntilRef");
      expect(wsSrc).toContain("pinScrollToLatestForKeyboard");
    });

    it("hides blocked users from both directions in people search & chat search while keeping Blocked list intact", () => {
      const rootDir = process.cwd();
      const backendCommPath = path.resolve(rootDir, "..", "backend", "src", "routes", "comm.rs");
      const commRs = fs.readFileSync(backendCommPath, "utf8");
      const wsSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "MessengerWorkspace.tsx"),
        "utf8"
      );
      const miniSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "MiniMessengerWidget.tsx"),
        "utf8"
      );

      expect(commRs).toContain("blocked_user_oids");
      expect(commRs).toContain('id_filter.insert("$nin", blocked_user_oids);');
      expect(commRs).toContain("async fn list_blocks");

      expect(wsSrc).toContain('u.connectionStatus !== "blocked"');
      expect(wsSrc).toContain('c.type === "direct" && (c.isBlockedByMe || c.isBlockedByPeer)');
      expect(miniSrc).toContain('c.type === "direct" && (c.isBlockedByMe || c.isBlockedByPeer)');
    });

    it("prevents filter-tab truncation and keeps composer input vertically & horizontally aligned while typing", () => {
      const rootDir = process.cwd();
      const wsSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "MessengerWorkspace.tsx"),
        "utf8"
      );
      const miniSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "MiniMessengerWidget.tsx"),
        "utf8"
      );

      expect(wsSrc).toContain("flex items-center gap-1 overflow-x-auto rounded-xl bg-surface-container p-1 no-scrollbar");
      expect(wsSrc).toContain('el.style.height = "0px"');
      expect(wsSrc).toContain("py-[3px]");
      expect(wsSrc).toContain("flex sm:hidden h-9 w-9 shrink-0");
      expect(miniSrc).toContain('el.style.height = "0px"');
      expect(miniSrc).toContain("py-[3px]");
      expect(miniSrc).toContain("flex sm:hidden h-8 w-8 shrink-0");
    });

    it("mounts CallStageModal & IncomingCallModal via React Portal above all chat/nav layers", () => {
      const rootDir = process.cwd();
      const callStageSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "CallStageModal.tsx"),
        "utf8"
      );
      const incomingSrc = fs.readFileSync(
        path.join(rootDir, "src", "components", "comm", "IncomingCallModal.tsx"),
        "utf8"
      );

      expect(callStageSrc).toContain("createPortal");
      expect(callStageSrc).toContain("z-[200]");
      expect(callStageSrc).toContain("z-[190]");
      expect(callStageSrc).toContain("setNativeCallAudioRoute");
      expect(callStageSrc).toContain("configureWebAudioSessionForCall");
      expect(callStageSrc).toContain('aria-label="Toggle earpiece or loudspeaker"');
      expect(incomingSrc).toContain("createPortal");
      expect(incomingSrc).toContain("z-[210]");
    });

    it("enforces per-device web/PWA push sync & updated Service Worker push handling", () => {
      const rootDir = process.cwd();
      const swSrc = fs.readFileSync(path.join(rootDir, "public", "sw.js"), "utf8");
      const fbClientSrc = fs.readFileSync(
        path.join(rootDir, "src", "lib", "notifications", "firebase-client.ts"),
        "utf8"
      );
      const healthHookSrc = fs.readFileSync(
        path.join(rootDir, "src", "hooks", "useNotificationHealth.ts"),
        "utf8"
      );

      expect(swSrc).toContain('const CACHE_VERSION = "manageo-v8";');
      expect(swSrc).toContain("client.focused &&");
      expect(swSrc).toContain('client.visibilityState === "visible"');
      expect(fbClientSrc).toContain("manageo_web_fcm_token");
      expect(fbClientSrc).toContain("waitForActiveServiceWorker");
      expect(healthHookSrc).toContain("/api/notifications/health?token=");
      expect(healthHookSrc).toContain("currentDeviceSubscribed");
    });
  });
});
