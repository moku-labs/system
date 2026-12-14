/**
 * @file notify plugin — the tap hub behind `onTap()`. Listeners live in notify state and
 * survive `app.stop()` (D-TAP-2). One provider watch is shared by every listener: it starts
 * with the first listener of a running app and stops with the last. Every moment (subscribe,
 * the watch registering, the watch's wake, `onStart`) takes the tap through `take_tap`, never
 * from an event payload, so native's take-once delivers one tap once however many moments fire
 * for it (D-TAP-1). A tap taken when no listener is left is kept in the hub for the next
 * listener or `takeTap()`, once. A generation counter retires a watch that was dropped while it
 * still registered.
 */
import type { LogApi } from "@moku-labs/common";
import { awaitProvider } from "../runtime/provider";
import type { SystemResult } from "../runtime/result";
import { ok } from "../runtime/result";
import type { RuntimeApi } from "../runtime/types";
import type { NotifyState, TapHub, TapListener, TappedNotice } from "./types";

/** Log key for a take of the hub that rejected (a provider broke its never-reject contract). */
const TAKE_FAILED = "notify:tap-take-failed";

/** Log key for a watch of the hub that rejected (a provider broke its never-reject contract). */
const WATCH_FAILED = "notify:tap-watch-failed";

/** The ctx slice the hub reads: notify state, the runtime kind and the logger. */
type TapContext = {
  readonly state: NotifyState;
  readonly runtime: RuntimeApi;
  readonly log: LogApi;
};

/**
 * Create an empty hub: no listeners, no kept tap, no watch, app not running.
 *
 * @returns {TapHub} The hub.
 * @example
 * ```ts
 * const state = { provider: null, taps: createTapHub() };
 * ```
 */
export function createTapHub(): TapHub {
  return {
    listeners: new Set(),
    unclaimed: undefined,
    stop: undefined,
    watching: false,
    running: false,
    generation: 0
  };
}

/**
 * Convert a thrown value into an Error for ctx.log.error's typed `error` param.
 *
 * @param {unknown} thrown - Whatever a listener threw.
 * @returns {Error} The thrown value as an Error, wrapping non-Error throws.
 * @example
 * ```ts
 * toError("boom").message; // "boom"
 * ```
 */
function toError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

/**
 * Run a hub task without awaiting it; a rejection is logged instead of left unhandled.
 *
 * @param {TapContext} ctx - For the log.
 * @param {Promise<void>} task - The task already started.
 * @param {string} key - The log key for its failure.
 * @example
 * ```ts
 * runDetached(ctx, pump(ctx), TAKE_FAILED); // a rejected take: log.error("notify:tap-take-failed", ...)
 * ```
 */
function runDetached(ctx: TapContext, task: Promise<void>, key: string): void {
  task.catch((error: unknown) => {
    ctx.log.error(key, undefined, toError(error));
  });
}

/**
 * Take the tap kept in the hub, leaving none.
 *
 * @param {TapHub} hub - The hub.
 * @returns {TappedNotice | undefined} The kept tap, or undefined when none was kept.
 * @example
 * ```ts
 * claimUnclaimed(hub); // { id: "energy.full", data: undefined }, then undefined
 * ```
 */
function claimUnclaimed(hub: TapHub): TappedNotice | undefined {
  const tap = hub.unclaimed;
  hub.unclaimed = undefined;
  return tap;
}

/**
 * Take the held tap from native through the resolved provider.
 *
 * @param {TapContext} ctx - Notify state, runtime and log.
 * @returns {Promise<SystemResult<TappedNotice | null>>} The provider's answer, or the resolution's failure.
 * @example
 * ```ts
 * await takeFromProvider(ctx); // before app.start(): { ok: false, reason: "unavailable", ... }
 * ```
 */
async function takeFromProvider(ctx: TapContext): Promise<SystemResult<TappedNotice | null>> {
  const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
  if (!resolved.ok) {
    return resolved.failure;
  }
  return resolved.provider.takeTap();
}

/**
 * The `takeTap()` API: the tap the hub kept (taken when no listener was left) first, once;
 * otherwise the held tap from native.
 *
 * @param {TapContext} ctx - Notify state, runtime and log.
 * @returns {Promise<SystemResult<TappedNotice | null>>} The tap, ok(null), or the failure.
 * @example
 * ```ts
 * await takeTap(ctx); // before app.start(), nothing kept: { ok: false, reason: "unavailable", ... }
 * ```
 */
export async function takeTap(ctx: TapContext): Promise<SystemResult<TappedNotice | null>> {
  const kept = claimUnclaimed(ctx.state.taps);
  if (kept !== undefined) {
    return ok(kept, ctx.runtime.kind);
  }
  return takeFromProvider(ctx);
}

/**
 * Hand a tap to every listener subscribed now. A listener that throws is logged and the
 * others still get the tap. With no listener left the hub keeps the tap (the latest one).
 *
 * @param {TapContext} ctx - Notify state and log.
 * @param {TappedNotice} tap - The tap just taken.
 * @example
 * ```ts
 * deliver(ctx, { id: "energy.full", data: { kind: "energy" } }); // every listener, in order
 * ```
 */
function deliver(ctx: TapContext, tap: TappedNotice): void {
  const hub = ctx.state.taps;
  if (hub.listeners.size === 0) {
    hub.unclaimed = tap;
    return;
  }

  // A listener that subscribes from inside another one was not subscribed at this moment.
  const listeners = [...hub.listeners];
  for (const listener of listeners) {
    try {
      listener(tap);
    } catch (error) {
      ctx.log.error("notify:tap-listener-failed", { id: tap.id }, toError(error));
    }
  }
}

/**
 * Take the tap once and deliver it, after the kept tap when a listener is there for it.
 * `ok(null)` and every failure deliver nothing.
 *
 * @param {TapContext} ctx - Notify state, runtime and log.
 * @returns {Promise<void>} Resolves once the tap was taken (and delivered).
 * @example
 * ```ts
 * runDetached(ctx, pump(ctx), TAKE_FAILED); // native held a tap: every listener gets it
 * ```
 */
async function pump(ctx: TapContext): Promise<void> {
  const result = await takeFromProvider(ctx);
  const hub = ctx.state.taps;
  if (hub.listeners.size > 0) {
    const kept = claimUnclaimed(hub);
    if (kept !== undefined) {
      deliver(ctx, kept);
    }
  }
  if (result.ok && result.value !== null) {
    deliver(ctx, result.value);
  }
}

/**
 * Retire the current watch: a new generation, no stop, nothing watching.
 *
 * @param {TapHub} hub - The hub.
 * @returns {(() => void) | undefined} The retired watch's stop, for the caller to call or leave.
 * @example
 * ```ts
 * dropWatch(hub)?.(); // retire and stop the open watch
 * ```
 */
function dropWatch(hub: TapHub): (() => void) | undefined {
  const stop = hub.stop;
  hub.generation += 1;
  hub.stop = undefined;
  hub.watching = false;
  return stop;
}

/**
 * Open the provider's watch for one generation. A provider without `watchTaps` (web) or a
 * failed resolution watches nothing. A watch that lands after its generation was retired is
 * stopped at once, and its wakes take nothing. A watch that lands in time takes once more: a
 * tap whose event fired while the watch was still registering woke nobody.
 *
 * @param {TapContext} ctx - Notify state, runtime and log.
 * @param {number} generation - The generation this watch belongs to.
 * @returns {Promise<void>} Resolves once the watch is open, stopped, or not possible.
 * @example
 * ```ts
 * runDetached(ctx, openWatch(ctx, hub.generation), WATCH_FAILED); // hub.stop is set once it registered
 * ```
 */
async function openWatch(ctx: TapContext, generation: number): Promise<void> {
  const hub = ctx.state.taps;
  const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
  if (!resolved.ok || resolved.provider.watchTaps === undefined) {
    return;
  }

  const stop = await resolved.provider.watchTaps(() => {
    if (hub.generation === generation) {
      runDetached(ctx, pump(ctx), TAKE_FAILED);
    }
  });
  if (hub.generation !== generation) {
    stop();
    return;
  }
  hub.stop = stop;
  runDetached(ctx, pump(ctx), TAKE_FAILED);
}

/**
 * Start the shared watch when the app runs, someone listens and none is started yet.
 *
 * @param {TapContext} ctx - Notify state, runtime and log.
 * @example
 * ```ts
 * ensureWatch(ctx); // a second listener: nothing, the watch is shared
 * ```
 */
function ensureWatch(ctx: TapContext): void {
  const hub = ctx.state.taps;
  const shouldOpenWatch = hub.running && !hub.watching && hub.listeners.size > 0;
  if (!shouldOpenWatch) {
    return;
  }
  hub.watching = true;
  runDetached(ctx, openWatch(ctx, hub.generation), WATCH_FAILED);
}

/**
 * Subscribe a listener. While the app runs it takes the tap at once (the tap that launched the
 * app, or one kept in the hub) and starts the shared watch; before `app.start()` the listener
 * waits for `resumeTaps`.
 *
 * @param {TapContext} ctx - Notify state, runtime and log.
 * @param {(tap: TappedNotice) => void} fn - Called with each tap.
 * @returns {() => void} Unsubscribe; idempotent. The last one stops the watch.
 * @example
 * ```ts
 * const off = subscribeTap(ctx, tap => openScreenFor(tap.id));
 * off();
 * ```
 */
export function subscribeTap(ctx: TapContext, fn: (tap: TappedNotice) => void): () => void {
  const hub = ctx.state.taps;
  /**
   * A wrapper per subscription: the same fn subscribed twice is two listeners with two offs.
   *
   * @param {TappedNotice} tap - The tap taken.
   * @example
   * ```ts
   * listener({ id: "energy.full", data: undefined }); // fn(tap)
   * ```
   */
  const listener: TapListener = tap => {
    fn(tap);
  };
  hub.listeners.add(listener);

  ensureWatch(ctx);
  if (hub.running) {
    runDetached(ctx, pump(ctx), TAKE_FAILED);
  }

  let subscribed = true;

  /**
   * Remove this subscription once; the last one out stops the shared watch.
   *
   * @example
   * ```ts
   * off(); off(); // the second call does nothing
   * ```
   */
  const off = (): void => {
    if (!subscribed) {
      return;
    }
    subscribed = false;
    hub.listeners.delete(listener);
    if (hub.listeners.size === 0) {
      dropWatch(hub)?.();
    }
  };
  return off;
}

/**
 * From notify's `onStart`, right after `startResolution`: retire any older watch (calling its
 * stop), mark the app running, and when someone listens start a fresh watch against the new
 * provider and take the tap once (the cold-start tap).
 *
 * @param {TapContext} ctx - Notify state, runtime and log.
 * @example
 * ```ts
 * onStart: ctx => {
 *   startResolution(ctx.runtime.kind, ctx, loadNotifyProvider(ctx));
 *   resumeTaps(ctx);
 * }
 * ```
 */
export function resumeTaps(ctx: TapContext): void {
  const hub = ctx.state.taps;
  dropWatch(hub)?.();
  hub.running = true;
  if (hub.listeners.size === 0) {
    return;
  }

  ensureWatch(ctx);
  runDetached(ctx, pump(ctx), TAKE_FAILED);
}

/**
 * From notify's `onStop`, before `stopResolution`: retire the watch and mark the app stopped.
 * The listeners stay for the next start; the watch's stop is not called here because the
 * provider's `dispose()` releases its registrations and `app.stop()` waits for that. A take
 * already in flight still lands: its tap goes to the listeners, or is kept when none is left.
 *
 * @param {object} ctx - Teardown context slice.
 * @param {object} ctx.state - Notify state with the hub.
 * @param {TapHub} ctx.state.taps - The hub.
 * @example
 * ```ts
 * onStop: async ctx => {
 *   haltTaps(ctx);
 *   await stopResolution("notify", ctx);
 * }
 * ```
 */
export function haltTaps(ctx: { readonly state: { readonly taps: TapHub } }): void {
  dropWatch(ctx.state.taps);
  ctx.state.taps.running = false;
}
