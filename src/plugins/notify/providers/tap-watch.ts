/**
 * @file notify providers — the Tauri tap watch. Calls `wake` at every moment a tapped
 * reminder may be waiting in native: the plugin's `actionPerformed` event, the native
 * `tauri://resumed` event and a `visibilitychange` to a page that shows. The payloads are never
 * read: the hub takes the tap through `take_tap`, whose take-once makes several moments for
 * one tap deliver it once (D-TAP-1). `@tauri-apps/api/event` is reached ONLY via
 * `await import()` inside a watch. Pattern: `lifecycle/providers/tauri.ts`.
 */
import type { LogApi } from "@moku-labs/common";

/** Native event for an app back from the background (`TauriEvent.WINDOW_RESUMED` in `@tauri-apps/api` 2.12). */
const RESUMED_EVENT = "tauri://resumed";

/** Log key for a registration that could not be made. */
const WATCH_UNAVAILABLE = "notify:tauri-tap-watch-unavailable";

/** Log key for an unregister that threw or rejected. */
const UNWATCH_FAILED = "notify:tauri-tap-unwatch-failed";

/**
 * Remove one registration. `UnlistenFn` is typed `() => void` in `@tauri-apps/api` 2.x but
 * returns a Promise (an IPC call), so the type allows both.
 */
type Unregister = () => void | Promise<void>;

/** The plugin's `onAction`, read structurally: the handler's payload is never used. */
export type OnAction = (handler: () => void) => Promise<{ unregister: () => Promise<void> }>;

/** The slice of `document` the watch uses (no DOM lib in this project's tsconfig). */
type VisibilityDocument = {
  readonly visibilityState: string;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
};

/** One open watch: its registrations so far, and whether it was stopped. */
type Watch = { closed: boolean; unregisters: Unregister[] };

/** The tap watches of one provider. */
export type TapWatches = {
  /** Start a watch that calls `wake` at every moment; resolves with its stop. */
  watch(wake: () => void): Promise<() => void>;
  /** Stop every open watch and wait for the unregisters. Idempotent. */
  dispose(): Promise<void>;
};

/**
 * The stop of a watch that registered nothing (desktop, or a provider already disposed).
 *
 * @example
 * ```ts
 * const stop = mobile ? await watches.watch(wake) : stopNothing;
 * stop(); // nothing happens
 * ```
 */
export function stopNothing(): void {
  // Nothing was registered, so there is nothing to remove.
}

/**
 * Best-effort message of a thrown or rejected value, for the warning.
 *
 * @param {unknown} thrown - Whatever was thrown or rejected.
 * @returns {string} The Error message, or the value as a string.
 * @example
 * ```ts
 * messageOf(new Error("not allowed")); // "not allowed"
 * ```
 */
function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/**
 * Call one unregister and wait for it. A throw or a rejection is a warn, never an error.
 *
 * @param {LogApi} log - ctx.log for the warning (MC2).
 * @param {Unregister} unregister - The registration to remove.
 * @returns {Promise<void>} Resolves once it is removed or the failure is logged.
 * @example
 * ```ts
 * // The IPC channel closed: the unlisten rejects with Error("ipc closed").
 * await unregisterSafely(log, unlisten);
 * // log.warn("notify:tauri-tap-unwatch-failed", { message: "ipc closed" })
 * ```
 */
async function unregisterSafely(log: LogApi, unregister: Unregister): Promise<void> {
  try {
    await unregister();
  } catch (error) {
    log.warn(UNWATCH_FAILED, { message: messageOf(error) });
  }
}

/**
 * Listen to `tauri://resumed`; a failed import of `@tauri-apps/api/event` rejects like a
 * failed `listen`, so it counts as one failed registration.
 *
 * @param {() => void} fire - Called on every resume.
 * @returns {Promise<Unregister>} The unlisten.
 * @example
 * ```ts
 * const unlisten = await listenResumed(fire); // the app comes back: fire()
 * ```
 */
async function listenResumed(fire: () => void): Promise<Unregister> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen(RESUMED_EVENT, fire);
}

/**
 * Fire when the page turns visible; a page that turns hidden is not a moment to take a tap.
 *
 * @param {() => void} fire - Called on every change to a page that shows.
 * @returns {Unregister | undefined} The listener's removal, or undefined without a `document`.
 * @example
 * ```ts
 * const remove = watchVisibility(fire); // undefined in a webview without document
 * ```
 */
function watchVisibility(fire: () => void): Unregister | undefined {
  const doc = (globalThis as { document?: VisibilityDocument }).document;
  if (doc === undefined) {
    return undefined;
  }

  /**
   * Fire unless the page just turned hidden.
   *
   * @example
   * ```ts
   * doc.addEventListener("visibilitychange", onChange); // visible: fire()
   * ```
   */
  const onChange = (): void => {
    if (doc.visibilityState !== "hidden") {
      fire();
    }
  };
  doc.addEventListener("visibilitychange", onChange);
  return () => doc.removeEventListener("visibilitychange", onChange);
}

/**
 * Create the tap watches of one Tauri provider. Each registration that fails is a warn and
 * the others stay. A stopped watch never wakes, and a registration landing after its watch was
 * stopped (or the provider disposed) is unregistered at once.
 *
 * @param {LogApi} log - ctx.log for the warnings (MC2).
 * @param {OnAction} onAction - The plugin's `onAction`.
 * @returns {TapWatches} The watches.
 * @example
 * ```ts
 * const watches = createTapWatches(log, handler => plugin.onAction(handler));
 * const stop = await watches.watch(() => void pump()); // the player taps: pump()
 * stop(); // or, on app.stop(): await watches.dispose()
 * ```
 */
export function createTapWatches(log: LogApi, onAction: OnAction): TapWatches {
  const open = new Set<Watch>();
  let disposed = false;

  /**
   * Keep a registration that landed, or remove it at once when its watch already stopped.
   *
   * @param {Watch} watch - The watch it belongs to.
   * @param {Unregister} unregister - The registration's removal.
   * @example
   * ```ts
   * keep(watch, unlisten); // kept until the watch stops
   * ```
   */
  function keep(watch: Watch, unregister: Unregister): void {
    if (watch.closed) {
      void unregisterSafely(log, unregister);
      return;
    }
    watch.unregisters.push(unregister);
  }

  /**
   * Stop one watch: no more wakes, every registration it holds removed.
   *
   * @param {Watch} watch - The watch to stop.
   * @returns {Promise<void>} Resolves once its unregisters settled.
   * @example
   * ```ts
   * await close(watch); // its registrations are gone
   * ```
   */
  async function close(watch: Watch): Promise<void> {
    watch.closed = true;
    open.delete(watch);
    const unregisters = watch.unregisters.splice(0);
    await Promise.all(unregisters.map(unregister => unregisterSafely(log, unregister)));
  }

  return {
    /**
     * Start a watch: the visibility listener at once, the action event and
     * `tauri://resumed` as they register. After dispose it registers nothing. Never rejects.
     *
     * @param {() => void} wake - Called at every moment a tap may be waiting.
     * @returns {Promise<() => void>} The stop; it does not wait for the unregisters.
     * @example
     * ```ts
     * const stop = await watches.watch(wake); // the player taps: wake()
     * stop();
     * ```
     */
    watch: async (wake: () => void): Promise<() => void> => {
      if (disposed) {
        return stopNothing;
      }

      const watch: Watch = { closed: false, unregisters: [] };
      open.add(watch);
      /**
       * Wake while this watch is open; a stopped watch never wakes.
       *
       * @example
       * ```ts
       * onAction(fire); // the player taps: wake()
       * ```
       */
      const fire = (): void => {
        if (!watch.closed) {
          wake();
        }
      };

      const visibility = watchVisibility(fire);
      if (visibility !== undefined) {
        keep(watch, visibility);
      }

      // `onAction` is called inside a then: a synchronous throw becomes one failed registration
      // instead of rejecting the whole watch (and skipping `tauri://resumed`).
      const registrations: Promise<Unregister>[] = [
        Promise.resolve()
          .then(() => onAction(fire))
          .then(listener => () => listener.unregister()),
        listenResumed(fire)
      ];
      await Promise.all(
        registrations.map(registration =>
          registration.then(
            unregister => keep(watch, unregister),
            (error: unknown) => log.warn(WATCH_UNAVAILABLE, { message: messageOf(error) })
          )
        )
      );

      return () => {
        void close(watch);
      };
    },

    /**
     * Stop every open watch and wait for their unregisters; a watch still registering removes
     * the rest as they land. Idempotent.
     *
     * @returns {Promise<void>} Resolves once every unregister settled.
     * @example
     * ```ts
     * await watches.dispose(); // no wake after this
     * ```
     */
    dispose: async (): Promise<void> => {
      disposed = true;
      await Promise.all([...open].map(watch => close(watch)));
    }
  };
}
