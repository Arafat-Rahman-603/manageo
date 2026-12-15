import fs from "fs";
import path from "path";
import {
  dispatchClientNotification,
  getEffectiveNotificationPermission,
  getNativeBubbleStatus,
  getNativeFcmToken,
  isNativeBubblesAllowed,
  isNativeFcmSynced,
  isNativeManageoApp,
  openNativeBubbleSettings,
  openNativePhoneSettings,
  openNativeSystemBubbleSettings,
  refreshNativeBubbleStatus,
  triggerNativeTestBubble,
} from "@/lib/notifications/dispatch-client-notification";
import { openFloatingChatPopout } from "@/lib/comm/popout";

describe("Unified Client Notification Dispatch (PWA + Native WebView)", () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origNavigator = (globalThis as { navigator?: unknown }).navigator;

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
    if (origNavigator === undefined) {
      delete (globalThis as { navigator?: unknown }).navigator;
    } else {
      (globalThis as { navigator?: unknown }).navigator = origNavigator;
    }
    jest.restoreAllMocks();
  });

  it("detects native Manageo WebView and reads native permission + detailed bubble status", () => {
    const postMessage = jest.fn();
    const bubbleStatus = {
      sdkInt: 33,
      androidVersion: "13",
      manufacturer: "samsung",
      supported: true,
      notificationsEnabled: true,
      systemBubblesEnabled: true,
      appBubblePreference: "all",
      channelCanBubble: true,
      ready: true,
    };
    (globalThis as { window?: unknown }).window = {
      __MANAGEO_NATIVE_APP__: true,
      __MANAGEO_NATIVE_NOTIF_PERM__: "granted",
      __MANAGEO_NATIVE_BUBBLES_ALLOWED__: false,
      __MANAGEO_NATIVE_BUBBLE_STATUS__: bubbleStatus,
      __MANAGEO_NATIVE_FCM_TOKEN__: "fcm-native-tok-123",
      __MANAGEO_NATIVE_FCM_SYNCED__: true,
      ReactNativeWebView: { postMessage },
      setTimeout: global.setTimeout.bind(global),
      clearTimeout: global.clearTimeout.bind(global),
    };

    expect(isNativeManageoApp()).toBe(true);
    expect(getEffectiveNotificationPermission()).toBe("granted");
    expect(isNativeBubblesAllowed()).toBe(true);
    expect(getNativeBubbleStatus()).toEqual(bubbleStatus);
    expect(getNativeFcmToken()).toBe("fcm-native-tok-123");
    expect(isNativeFcmSynced()).toBe(true);
    expect(openNativePhoneSettings()).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({ type: "manageo_open_settings" })
    );
    expect(openNativeBubbleSettings()).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({ type: "manageo_open_bubble_settings" })
    );
    expect(openNativeSystemBubbleSettings()).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({ type: "manageo_open_system_bubble_settings" })
    );
    expect(refreshNativeBubbleStatus()).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({ type: "manageo_refresh_bubble_status" })
    );
    expect(triggerNativeTestBubble()).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({ type: "manageo_test_bubble" })
    );
  });

  it("dispatches notifications via ReactNativeWebView bridge inside native Android APK", async () => {
    const postMessage = jest.fn();
    (globalThis as { window?: unknown }).window = {
      __MANAGEO_NATIVE_APP__: true,
      __MANAGEO_NATIVE_NOTIF_PERM__: "granted",
      ReactNativeWebView: { postMessage },
    };

    const ok = await dispatchClientNotification({
      title: "Arafat Rahman",
      body: "New message",
      url: "/dashboard/messages?chat=123",
      tag: "msg-123",
      conversationId: "123",
      channel: "messages",
    });

    expect(ok).toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(postMessage.mock.calls[0][0] as string);
    expect(parsed).toEqual({
      type: "manageo_notify",
      title: "Arafat Rahman",
      body: "New message",
      url: "/dashboard/messages?chat=123",
      tag: "msg-123",
      conversationId: "123",
      channel: "messages",
      silent: false,
    });
  });

  it("prefers ServiceWorkerRegistration.showNotification over raw Notification constructor in PWA", async () => {
    const showNotification = jest.fn().mockResolvedValue(undefined);
    const ctorSpy = jest.fn(() => {
      throw new Error("Illegal constructor on Android Chrome");
    });

    function FakeNotification() {
      ctorSpy();
    }
    (FakeNotification as unknown as { permission: string }).permission = "granted";

    (globalThis as { window?: unknown }).window = {
      Notification: FakeNotification,
      setTimeout: global.setTimeout.bind(global),
      clearTimeout: global.clearTimeout.bind(global),
    };
    (globalThis as { navigator?: unknown }).navigator = {
      serviceWorker: {
        getRegistration: jest.fn().mockResolvedValue({
          showNotification,
        }),
      },
    };

    expect(isNativeManageoApp()).toBe(false);
    expect(getEffectiveNotificationPermission()).toBe("granted");

    const ok = await dispatchClientNotification({
      title: "Task Reminder",
      body: "Pay electric bill",
      url: "/dashboard/tasks",
      tag: "task-1",
      channel: "reminders",
    });

    expect(ok).toBe(true);
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(ctorSpy).not.toHaveBeenCalled();
  });

  it("opens desktop floating chat popout via Document PiP or popup fallback", async () => {
    const mockOpen = jest.fn().mockReturnValue({});
    (globalThis as { window?: unknown }).window = {
      open: mockOpen,
      location: { origin: "https://manageo.axiomixs.com" },
    };

    const popupMode = await openFloatingChatPopout("conv-99");
    expect(popupMode).toBe("popup");
    expect(mockOpen).toHaveBeenCalledWith(
      "/dashboard/messages?mini=1&chat=conv-99",
      "manageo-floating-chat",
      "popup=yes,width=390,height=600,resizable=yes,scrollbars=yes"
    );
  });

  it("configures public/sw.js v8 to handle background data.link push notifications and call requireInteraction", () => {
    const swSrc = fs.readFileSync(
      path.resolve(__dirname, "../public/sw.js"),
      "utf-8"
    );
    expect(swSrc).toContain('const CACHE_VERSION = "manageo-v8"');
    expect(swSrc).toContain("data.link");
    expect(swSrc).toContain("requireInteraction: isCallPush");
  });
});
