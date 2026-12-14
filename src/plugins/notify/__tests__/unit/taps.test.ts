import { describe, expect, it, vi } from "vitest";

import { err, ok } from "../../../runtime/result";
import { createNotifyApi } from "../../api";
import type { NotifyProvider } from "../../providers/types";
import { createNotifyState } from "../../state";
import { haltTaps, resumeTaps } from "../../taps";
import type { NotifyContext, TappedNotice } from "../../types";
import { createMockLog, flush } from "./test-helpers";

const ENERGY_TAP: TappedNotice = { id: "energy.full", data: { kind: "energy" } };

/** A fake Tauri provider: `takeTap` takes the held tap once (as native does), `watchTaps` records each wake. */
function createTapProvider(overrides: Partial<NotifyProvider> = {}) {
  let held: TappedNotice | undefined;
  const wakes: Array<() => void> = [];
  const stops: Array<ReturnType<typeof vi.fn>> = [];

  const provider: NotifyProvider = {
    isPermissionGranted: vi.fn(async () => ok(true, "tauri")),
    requestPermission: vi.fn(async () => ok(true, "tauri")),
    show: vi.fn(async () => ok(undefined, "tauri")),
    permission: vi.fn(async () => ok("granted" as const, "tauri")),
    schedule: vi.fn(async () => ok(undefined, "tauri")),
    cancel: vi.fn(async () => ok(undefined, "tauri")),
    pending: vi.fn(async () => ok([], "tauri")),
    takeTap: vi.fn(async () => {
      const tap = held;
      held = undefined;
      // eslint-disable-next-line unicorn/no-null -- the public "no tap" value
      return ok(tap ?? null, "tauri");
    }),
    watchTaps: vi.fn(async (wake: () => void) => {
      wakes.push(wake);
      const stop = vi.fn();
      stops.push(stop);
      return stop;
    }),
    dispose: vi.fn(async () => undefined),
    ...overrides
  };

  return {
    provider,
    hold: (tap: TappedNotice) => {
      held = tap;
    },
    isHeld: () => held !== undefined,
    /** Fire the wake of the latest watch, as a native moment does. */
    wake: () => wakes.at(-1)?.(),
    stops
  };
}

/** A notify context over a fresh state; the provider slot stays empty (app not started). */
function createCtx(): NotifyContext {
  return {
    config: {},
    state: createNotifyState(),
    emit: vi.fn(),
    global: {},
    runtime: { kind: "tauri", platform: "ios" },
    log: createMockLog()
  };
}

/** What notify's onStart does: install the resolved provider, then resume the tap hub. */
function start(ctx: NotifyContext, provider: NotifyProvider): void {
  ctx.state.provider = Promise.resolve({ ok: true, provider });
  resumeTaps(ctx);
}

describe("onTap", () => {
  it("delivers the tap that launched the app as soon as a listener subscribes", async () => {
    const fake = createTapProvider();
    fake.hold(ENERGY_TAP);
    const ctx = createCtx();
    start(ctx, fake.provider);
    const listener = vi.fn();

    createNotifyApi(ctx).onTap(listener);
    await flush();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(ENERGY_TAP);
  });

  it("a tap while the app runs reaches the listener when the watch wakes", async () => {
    const fake = createTapProvider();
    const ctx = createCtx();
    start(ctx, fake.provider);
    const listener = vi.fn();
    createNotifyApi(ctx).onTap(listener);
    await flush();

    fake.hold(ENERGY_TAP);
    fake.wake();
    await flush();

    expect(listener).toHaveBeenCalledWith(ENERGY_TAP);
  });

  it("the same tap waking on the action event and on resume is delivered once", async () => {
    const fake = createTapProvider();
    const ctx = createCtx();
    start(ctx, fake.provider);
    const listener = vi.fn();
    createNotifyApi(ctx).onTap(listener);
    await flush();

    fake.hold(ENERGY_TAP);
    fake.wake();
    fake.wake();
    await flush();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("shares one watch; off() stops delivery, and the last off() stops the watch once", async () => {
    const fake = createTapProvider();
    const ctx = createCtx();
    start(ctx, fake.provider);
    const api = createNotifyApi(ctx);
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = api.onTap(first);
    const offSecond = api.onTap(second);
    await flush();

    offFirst();
    fake.hold(ENERGY_TAP);
    fake.wake();
    await flush();
    expect(fake.stops[0]).not.toHaveBeenCalled();
    offSecond();
    offSecond();

    expect(fake.provider.watchTaps).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(fake.stops[0]).toHaveBeenCalledTimes(1);
  });

  it("a listener that throws is logged and the next listener still gets the tap", async () => {
    const fake = createTapProvider();
    const ctx = createCtx();
    start(ctx, fake.provider);
    const api = createNotifyApi(ctx);
    const after = vi.fn();
    api.onTap(() => {
      throw new Error("listener broke");
    });
    api.onTap(after);
    await flush();

    fake.hold(ENERGY_TAP);
    fake.wake();
    await flush();

    expect(after).toHaveBeenCalledWith(ENERGY_TAP);
    expect(ctx.log.error).toHaveBeenCalledWith(
      "notify:tap-listener-failed",
      expect.anything(),
      expect.any(Error)
    );
  });

  it("the last off() while watchTaps is pending stops the watch once it resolves; its wake reaches no one", async () => {
    const stop = vi.fn();
    const watching = Promise.withResolvers<() => void>();
    const wakes: Array<() => void> = [];
    const fake = createTapProvider({
      watchTaps: vi.fn((wake: () => void) => {
        wakes.push(wake);
        return watching.promise;
      })
    });
    const ctx = createCtx();
    start(ctx, fake.provider);
    const listener = vi.fn();

    const off = createNotifyApi(ctx).onTap(listener);
    await flush();
    off();
    watching.resolve(stop);
    await flush();
    fake.hold(ENERGY_TAP);
    wakes[0]?.();
    await flush();

    expect(stop).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
    // A stale wake must not take the tap away from the next listener.
    expect(fake.isHeld()).toBe(true);
  });

  it("before the app starts, onTap keeps the listener and touches no provider", async () => {
    const ctx = createCtx();
    const listener = vi.fn();

    const off = createNotifyApi(ctx).onTap(listener);
    await flush();

    expect(off).toBeTypeOf("function");
    expect(listener).not.toHaveBeenCalled();
    expect(ctx.state.taps.listeners.size).toBe(1);
  });

  it("a failed resolution delivers nothing and nothing throws", async () => {
    const ctx = createCtx();
    ctx.state.provider = Promise.resolve({ ok: false, failure: err("tauri", "unavailable") });
    resumeTaps(ctx);
    const listener = vi.fn();

    const off = createNotifyApi(ctx).onTap(listener);
    await flush();
    off();

    expect(listener).not.toHaveBeenCalled();
  });
});

describe("haltTaps / resumeTaps (app.stop() then app.start())", () => {
  it("halt keeps the listener and leaves the old watch to dispose; its wake takes nothing", async () => {
    const fake = createTapProvider();
    const ctx = createCtx();
    start(ctx, fake.provider);
    const listener = vi.fn();
    createNotifyApi(ctx).onTap(listener);
    await flush();

    haltTaps(ctx);
    fake.hold(ENERGY_TAP);
    fake.wake();
    await flush();

    expect(listener).not.toHaveBeenCalled();
    expect(fake.isHeld()).toBe(true);
    expect(fake.stops[0]).not.toHaveBeenCalled();
    expect(ctx.state.taps.listeners.size).toBe(1);
  });

  it("resume after halt watches the new provider and takes its held tap", async () => {
    const first = createTapProvider();
    const second = createTapProvider();
    const ctx = createCtx();
    start(ctx, first.provider);
    const listener = vi.fn();
    createNotifyApi(ctx).onTap(listener);
    await flush();

    haltTaps(ctx);
    second.hold(ENERGY_TAP);
    start(ctx, second.provider);
    await flush();

    expect(second.provider.watchTaps).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(ENERGY_TAP);
  });

  it("resume without a halt first stops the open watch before it opens a new one", async () => {
    const fake = createTapProvider();
    const ctx = createCtx();
    start(ctx, fake.provider);
    createNotifyApi(ctx).onTap(vi.fn());
    await flush();

    resumeTaps(ctx);
    await flush();

    expect(fake.stops[0]).toHaveBeenCalledTimes(1);
    expect(fake.provider.watchTaps).toHaveBeenCalledTimes(2);
  });
});

describe("takeTap", () => {
  it("before app.start() answers 'unavailable'", async () => {
    const result = await createNotifyApi(createCtx()).takeTap();

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "unavailable",
      message: "app not started — call app.start() first"
    });
  });

  it("forwards the provider's answer", async () => {
    const fake = createTapProvider();
    fake.hold(ENERGY_TAP);
    const ctx = createCtx();
    start(ctx, fake.provider);

    const result = await createNotifyApi(ctx).takeTap();

    expect(result).toEqual({ ok: true, value: ENERGY_TAP, provider: "tauri" });
  });
});
