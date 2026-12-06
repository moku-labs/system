import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

const { mockIsPermissionGranted, mockCancel, mockCancelAll, mockPending, mockSendNotification } =
  vi.hoisted(() => ({
    mockIsPermissionGranted: vi.fn(),
    mockCancel: vi.fn(),
    mockCancelAll: vi.fn(),
    mockPending: vi.fn(),
    mockSendNotification: vi.fn()
  }));

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: mockIsPermissionGranted,
  requestPermission: vi.fn(),
  sendNotification: mockSendNotification,
  cancel: mockCancel,
  cancelAll: mockCancelAll,
  pending: mockPending,
  Schedule: {
    at: (date: Date, repeating: boolean, allowWhileIdle: boolean) => ({
      at: { date, repeating, allowWhileIdle }
    })
  }
}));

import { coreConfig } from "../../../../config";
import type { SystemResult } from "../../../runtime/result";
import type { RuntimeConfig } from "../../../runtime/types";
import { notifyPlugin } from "../../index";
import { numericId } from "../../providers/ids";
import type { NotifyPermission, PendingNotice } from "../../types";
import { createFakeStorage } from "../unit/test-helpers";

/** Same bootstrap as notify.test.ts: the real coreConfig with notify as the sole regular plugin. */
function buildNotifyApp(overrides: { runtime?: Partial<RuntimeConfig> }) {
  const framework = coreConfig.createCore(coreConfig, {
    plugins: [notifyPlugin],
    pluginConfigs: overrides
  });
  return framework.createApp();
}

beforeEach(() => {
  mockIsPermissionGranted.mockReset().mockResolvedValue(true);
  mockCancel.mockReset().mockResolvedValue(undefined);
  mockCancelAll.mockReset().mockResolvedValue(undefined);
  mockPending.mockReset().mockResolvedValue([]);
  mockSendNotification.mockReset();
  vi.stubGlobal("window", { Notification: class {} });
  vi.stubGlobal("localStorage", createFakeStorage().storage);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("complex tier: notify local notifications (integration)", () => {
  it("on Tauri iOS, schedule, pending and cancel reach the plugin through createApp", async () => {
    const at = Date.now() + 3_600_000;
    const app = buildNotifyApp({ runtime: { forceKind: "tauri", forcePlatform: "ios" } });
    await app.start();

    const permission = await app.notify.permission();
    const scheduled = await app.notify.schedule({ id: "energy.full", title: "Energy is full", at });
    mockPending.mockResolvedValue([
      { id: numericId("energy.full"), schedule: { at: { date: new Date(at) } } }
    ]);
    const waiting = await app.notify.pending();
    const cancelled = await app.notify.cancel(["energy.full"]);
    const wiped = await app.notify.cancel();

    expect(permission).toEqual({ ok: true, value: "granted", provider: "tauri" });
    expect(scheduled).toEqual({ ok: true, value: undefined, provider: "tauri" });
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
    expect(waiting).toEqual({
      ok: true,
      value: [{ id: "energy.full", at }],
      provider: "tauri"
    });
    expect(cancelled.ok).toBe(true);
    expect(mockCancel).toHaveBeenLastCalledWith([numericId("energy.full")]);
    expect(wiped.ok).toBe(true);
    expect(mockCancelAll).toHaveBeenCalledTimes(1);

    await app.stop();
  });

  it("on Tauri desktop the same schedule answers 'unsupported' — the platform reaches the provider", async () => {
    const app = buildNotifyApp({ runtime: { forceKind: "tauri", forcePlatform: "macos" } });
    await app.start();

    const result = await app.notify.schedule({
      id: "energy.full",
      title: "Energy is full",
      at: Date.now() + 3_600_000
    });

    expect(result.ok ? undefined : result.reason).toBe("unsupported");
    expect(mockSendNotification).not.toHaveBeenCalled();

    await app.stop();
  });

  it("permission() before app.start() answers 'unavailable' like the v1 methods", async () => {
    const app = buildNotifyApp({ runtime: { forceKind: "tauri", forcePlatform: "ios" } });

    const result = await app.notify.permission();

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "unavailable",
      message: "app not started — call app.start() first"
    });
  });

  it("types what a consumer reads and rejects a reminder without an id", async () => {
    const app = buildNotifyApp({ runtime: { forceKind: "tauri", forcePlatform: "ios" } });

    expectTypeOf(app.notify.permission()).resolves.toEqualTypeOf<SystemResult<NotifyPermission>>();
    expectTypeOf(app.notify.pending()).resolves.toEqualTypeOf<
      SystemResult<readonly PendingNotice[]>
    >();
    // @ts-expect-error -- a reminder needs an id: schedule replaces by it and cancel names it
    await app.notify.schedule({ title: "x", at: 1 });
  });
});
