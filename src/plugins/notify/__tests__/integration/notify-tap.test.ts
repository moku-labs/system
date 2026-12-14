import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

// Native as the tests see it: `take_tap` hands the held tap back once (native take-once), the
// plugin's onAction and `listen` record each handler with its unregister spy.
const { native, mockInvoke, mockOnAction, mockListen, actions, resumes } = vi.hoisted(() => {
  const native: { held: object | undefined } = { held: undefined };
  const actions: Array<{ fire: () => void; unregister: ReturnType<typeof vi.fn> }> = [];
  const resumes: Array<{ fire: () => void; unlisten: ReturnType<typeof vi.fn> }> = [];
  return {
    native,
    actions,
    resumes,
    mockInvoke: vi.fn(async (command: string) => {
      if (command !== "plugin:notification|take_tap") {
        throw new Error(`unexpected command ${command}`);
      }
      const tap = native.held;
      native.held = undefined;
      // eslint-disable-next-line unicorn/no-null -- what native take_tap answers when no tap is held
      return tap ?? null;
    }),
    mockOnAction: vi.fn(async (fire: () => void) => {
      const unregister = vi.fn(async () => undefined);
      actions.push({ fire, unregister });
      return { unregister };
    }),
    mockListen: vi.fn(async (_event: string, fire: () => void) => {
      const unlisten = vi.fn();
      resumes.push({ fire, unlisten });
      return unlisten;
    })
  };
});

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn(async () => true),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
  cancel: vi.fn(),
  cancelAll: vi.fn(),
  pending: vi.fn(),
  onAction: mockOnAction,
  Schedule: { at: vi.fn() }
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mockListen }));

import { coreConfig } from "../../../../config";
import type { SystemResult } from "../../../runtime/result";
import type { RuntimeConfig } from "../../../runtime/types";
import { createNotifyApi } from "../../api";
import { notifyPlugin } from "../../index";
import { numericId } from "../../providers/ids";
import { createNotifyState } from "../../state";
import type { NotifyContext, TappedNotice } from "../../types";
import {
  createFakeDocument,
  createFakeStorage,
  createMockLog,
  flush,
  heldTap
} from "../unit/test-helpers";

const ENERGY_TAP: TappedNotice = { id: "energy.full", data: { kind: "energy" } };

/** Native holds the tap the player made on the energy.full reminder. */
function holdEnergyTap(): void {
  native.held = heldTap(numericId("energy.full"), {
    mokuId: "energy.full",
    data: { kind: "energy" }
  });
}

/** Same bootstrap as notify.test.ts: the real coreConfig with notify as the sole regular plugin. */
function buildNotifyApp(overrides: { runtime?: Partial<RuntimeConfig> }) {
  const framework = coreConfig.createCore(coreConfig, {
    plugins: [notifyPlugin],
    pluginConfigs: overrides
  });
  return framework.createApp();
}

/**
 * A notify context on Tauri iOS for driving the plugin's own onStart/onStop twice: the
 * kernel's `app.start()` refuses a second start, so a restart is exercised at the hooks.
 */
function createIosCtx(): NotifyContext {
  return {
    config: {},
    state: createNotifyState(),
    emit: vi.fn(),
    global: {},
    runtime: { kind: "tauri", platform: "ios" },
    log: createMockLog()
  };
}

/** Notify needs no other plugin: `require` and `has` are never reached. */
function requireNothing(): never {
  throw new Error("notify requires no plugin");
}

/** The plugin's onStart, as the kernel calls it (the same state object, so the hub is shared). */
async function startHook(ctx: NotifyContext): Promise<void> {
  await notifyPlugin.spec.onStart?.({
    ...ctx,
    emit: vi.fn(),
    require: requireNothing,
    has: () => false
  });
}

/** The plugin's onStop, as the kernel calls it. */
async function stopHook(ctx: NotifyContext): Promise<void> {
  await notifyPlugin.spec.onStop?.(ctx);
}

beforeEach(() => {
  native.held = undefined;
  actions.length = 0;
  resumes.length = 0;
  mockInvoke.mockClear();
  mockOnAction.mockClear();
  mockListen.mockClear();
  vi.stubGlobal("window", { Notification: class {} });
  vi.stubGlobal("localStorage", createFakeStorage().storage);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("complex tier: notify taps on Tauri iOS (integration)", () => {
  it("onTap subscribed before app.start() gets the cold-start tap after start, once", async () => {
    holdEnergyTap();
    const app = buildNotifyApp({ runtime: { forceKind: "tauri", forcePlatform: "ios" } });
    const listener = vi.fn();

    app.notify.onTap(listener);
    await app.start();
    await vi.waitFor(() => expect(actions).toHaveLength(1));
    await flush();
    // Delivered by start itself, before any native moment fires.
    expect(listener).toHaveBeenCalledWith(ENERGY_TAP);
    actions[0]?.fire();
    resumes[0]?.fire();
    await flush();

    expect(listener).toHaveBeenCalledTimes(1);
    await app.stop();
    expect(actions[0]?.unregister).toHaveBeenCalledTimes(1);
  });

  it("takeTap answers the held tap once, then null", async () => {
    holdEnergyTap();
    const app = buildNotifyApp({ runtime: { forceKind: "tauri", forcePlatform: "ios" } });
    await app.start();

    const first = await app.notify.takeTap();
    const again = await app.notify.takeTap();

    expect(first).toEqual({ ok: true, value: ENERGY_TAP, provider: "tauri" });
    // eslint-disable-next-line unicorn/no-null -- the public "no tap" value
    expect(again).toEqual({ ok: true, value: null, provider: "tauri" });
    await app.stop();
  });

  it("stop then start with a listener still subscribed re-registers the watch, and a later tap arrives", async () => {
    const ctx = createIosCtx();
    const api = createNotifyApi(ctx);
    const listener = vi.fn();
    api.onTap(listener);

    await startHook(ctx);
    await vi.waitFor(() => expect(actions).toHaveLength(1));
    await flush();
    await stopHook(ctx);
    expect(actions[0]?.unregister).toHaveBeenCalledTimes(1);
    expect(resumes[0]?.unlisten).toHaveBeenCalledTimes(1);

    await startHook(ctx);
    await vi.waitFor(() => expect(actions).toHaveLength(2));
    await flush();
    holdEnergyTap();
    actions[1]?.fire();
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));

    expect(listener).toHaveBeenCalledWith(ENERGY_TAP);
    await stopHook(ctx);
  });

  it("onTap subscribed between stop and start gets a tap after the restart", async () => {
    const ctx = createIosCtx();
    const api = createNotifyApi(ctx);
    await startHook(ctx);
    await stopHook(ctx);
    const listener = vi.fn();

    api.onTap(listener);
    await flush();
    await startHook(ctx);
    await vi.waitFor(() => expect(actions).toHaveLength(1));
    await flush();
    holdEnergyTap();
    actions[0]?.fire();
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));

    expect(listener).toHaveBeenCalledWith(ENERGY_TAP);
    await stopHook(ctx);
  });

  it("types the tap a consumer reads", () => {
    const app = buildNotifyApp({ runtime: { forceKind: "tauri", forcePlatform: "ios" } });

    expectTypeOf(app.notify.takeTap()).resolves.toEqualTypeOf<SystemResult<TappedNotice | null>>();
    expectTypeOf(app.notify.onTap).parameter(0).parameter(0).toEqualTypeOf<TappedNotice>();
  });
});

describe("complex tier: notify taps on web and headless (integration)", () => {
  it.each([
    ["web", true],
    ["headless", false]
  ])("%s: takeTap is 'unsupported', onTap never calls back and adds no document listener", async (_name, hasNotification) => {
    vi.unstubAllGlobals();
    const doc = createFakeDocument();
    vi.stubGlobal("document", doc);
    if (hasNotification) {
      vi.stubGlobal("Notification", Object.assign(class {}, { permission: "default" }));
    }
    const app = buildNotifyApp({ runtime: { forceKind: "web" } });
    await app.start();
    const listener = vi.fn();

    const off = app.notify.onTap(listener);
    const result = await app.notify.takeTap();
    await flush();
    off();
    doc.setVisibility("visible");

    expect(result).toEqual({ ok: false, provider: "web", reason: "unsupported" });
    expect(listener).not.toHaveBeenCalled();
    expect(doc.listenerCount()).toBe(0);
    expect(mockInvoke).not.toHaveBeenCalled();
    await app.stop();
  });
});
