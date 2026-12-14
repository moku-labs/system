/**
 * @file notify plugin — the tap hub behind `onTap()`. Listeners live in notify state and
 * survive `app.stop()` (D-TAP-2). One provider watch is shared by every listener: it starts
 * with the first listener of a running app and stops with the last. Every moment (subscribe,
 * the watch's wake, `onStart`) takes the tap through `take_tap`, never from an event payload,
 * so native's take-once delivers one tap once however many moments fire for it (D-TAP-1).
 * A generation counter retires a watch that was dropped while it still registered.
 */
import type { LogApi } from "@moku-labs/common";
import { awaitProvider } from "../runtime/provider";
import type { SystemResult } from "../runtime/result";
import type { RuntimeApi } from "../runtime/types";
import type { NotifyState, TappedNotice } from "./types";

/** A listener given to `onTap()`. */
type TapListener = (tap: TappedNotice) => void;

/** The tap hub in notify state. Not part of the public types (it lives here, not in types.ts). */
export type TapHub = {
  /** One entry per `onTap()` subscription, in subscription order. */
  listeners: Set<TapListener>;
  /** The open watch's stop; undefined while none is open (or it is still registering). */
  stop: (() => void) | undefined;
  /** A watch was started in this generation (open, registering, or none possible on web). */
  watching: boolean;
  /** Between notify's `onStart` and `onStop`: only then is the provider live. */
  running: boolean;
  /** Bumped whenever the watch is dropped; a watch of an older generation is stale. */
  generation: number;
};

/** The ctx slice the hub reads: notify state, the runtime kind and the logger. */
type TapContext = {
  readonly state: NotifyState;
  readonly runtime: RuntimeApi;
  readonly log: LogApi;
};

/**
 * Create an empty hub: no listeners, no watch, app not running.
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
 * Take the held tap through the resolved provider — the one path for `takeTap()` and the hub.
 *
 * @param {TapContext} ctx - Notify state, runtime and log.
 * @returns {Promise<SystemResult<TappedNotice | null>>} The provider's answer, or the resolution's failure.
 * @example
 * ```ts
 * await takeTap(ctx); // before app.start(): { ok: false, reason: "unavailable", ... }
 * ```
 */
export async function takeTap(ctx: TapContext): Promise<SystemResult<TappedNotice | null>> {
  const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
  if (!resolved.ok) {
    return resolved.failure;
  }
  return resolved.provider.takeTap();
}

/**
 * Hand a tap to every listener subscribed now. A listener that throws is logged and the
 * others still get the tap.
 *
 * @param {TapContext} ctx - Notify state and log.
 * @param {TappedNotice} tap - The tap just taken.
 * @example
 * ```ts
 * deliver(ctx, { id: "energy.full", data: { kind: "energy" } }); // every listener, in order
 * ```
 */
function deliver(ctx: TapContext, tap: TappedNotice): void {
  // A listener that subscribes from inside another one was not subscribed at this moment.
  const listeners = [...ctx.state.taps.listeners];
  for (const listener of listeners) {
    try {
      listener(tap);
    } catch (error) {
      ctx.log.error("notify:tap-listener-failed", { id: tap.id }, toError(error));
    }
  }
}

/**
 * Take the tap once and deliver it. `ok(null)` and every failure deliver nothing; never rejects.
 *
 * @param {TapContext} ctx - Notify state, runtime and log.
 * @returns {Promise<void>} Resolves once the tap was taken (and delivered).
 * @example
 * ```ts
 * void pump(ctx); // native held a tap: every listener gets it; nothing held: nothing happens
 * ```
 */
async function pump(ctx: TapContext): Promise<void> {
  const result = await takeTap(ctx);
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
 * stopped at once, and its wakes take nothing.
 *
 * @param {TapContext} ctx - Notify state, runtime and log.
 * @param {number} generation - The generation this watch belongs to.
 * @returns {Promise<void>} Resolves once the watch is open, stopped, or not possible.
 * @example
 * ```ts
 * void openWatch(ctx, hub.generation); // hub.stop is set once the provider registered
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
      void pump(ctx);
    }
  });
  if (hub.generation !== generation) {
    stop();
    return;
  }
  hub.stop = stop;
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
  if (!hub.running || hub.watching || hub.listeners.size === 0) {
    return;
  }
  hub.watching = true;
  void openWatch(ctx, hub.generation);
}

/**
 * Subscribe a listener. While the app runs it takes the tap at once (the tap that launched the
 * app) and starts the shared watch; before `app.start()` the listener waits for `resumeTaps`.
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
    void pump(ctx);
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
  void pump(ctx);
}

/**
 * From notify's `onStop`, before `stopResolution`: retire the watch and mark the app stopped.
 * The listeners stay for the next start; the watch's stop is not called here because the
 * provider's `dispose()` releases its registrations and `app.stop()` waits for that.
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
