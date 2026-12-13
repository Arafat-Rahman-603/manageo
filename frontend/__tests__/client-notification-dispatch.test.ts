import {
  dispatchClientNotification,
  getEffectiveNotificationPermission,
  isNativeManageoApp,
  openNativePhoneSettings,
} from "@/lib/notifications/dispatch-client-notification";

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

  it("detects native Manageo WebView and reads native permission state", () => {
    const postMessage = jest.fn();
    (globalThis as { window?: unknown }).window = {
      __MANAGEO_NATIVE_APP__: true,
      __MANAGEO_NATIVE_NOTIF_PERM__: "granted",
      ReactNativeWebView: { postMessage },
      setTimeout: global.setTimeout.bind(global),
      clearTimeout: global.clearTimeout.bind(global),
    };

    expect(isNativeManageoApp()).toBe(true);
    expect(getEffectiveNotificationPermission()).toBe("granted");
    expect(openNativePhoneSettings()).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({ type: "manageo_open_settings" })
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
});
