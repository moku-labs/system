/**
 * @file notify Tauri provider — `@tauri-apps/plugin-notification` glue. The package (and
 * `@tauri-apps/api/core` for the `take_tap` command) is reached ONLY via `await import(...)`
 * inside the factory body (stays a live lazy import in dist). show() checks isPermissionGranted() itself
 * (never requestPermission()) so it can never trigger the OS prompt — requestPermission()
 * is the ONLY place a prompt may originate.
 */
import type { LogApi } from "@moku-labs/common";
import type { RuntimePlatform, SystemResult } from "../../runtime/result";
import { err, mapThrownToResult, ok } from "../../runtime/result";
import type {
  LocalNotice,
  NotifyOptions,
  NotifyPermission,
  PendingNotice,
  TappedNotice
} from "../types";
import { createIdTable } from "./id-table";
import { numericId } from "./ids";
import type { PendingDate, PermissionAnswer, RawTap } from "./notice";
import { parsePendingDate, parseTap, toPermission, validateNotice } from "./notice";
import { createTapWatches, stopNothing } from "./tap-watch";
import type { NotifyProvider } from "./types";

const PROVIDER = "tauri";
const MOBILE_ONLY = "scheduling is mobile-only";
const TAPS_MOBILE_ONLY = "notification taps are mobile-only";
const NO_WEBVIEW_NOTIFICATION = "window.Notification is unavailable in this webview";
const NOT_GRANTED = "notification permission not granted";

/** Native command that answers the held tap and forgets it (native 0.3.31; desktop answers null). */
const TAKE_TAP = "plugin:notification|take_tap";

// `Schedule.at(date, repeating, allowWhileIdle)`: a one-shot alarm that still fires in Doze.
const REPEATING = false;
const ALLOW_WHILE_IDLE = true;

/**
 * Convert a thrown/rejected value into an Error for ctx.log.error's typed `error` param.
 *
 * @param {unknown} thrown - Whatever was thrown or rejected.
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
 * Whether the webview exposes a `Notification` constructor. The plugin's
 * `sendNotification` is a synchronous void call that does `new window.Notification(...)`
 * under the hood, so its absence is a capability gap ("unavailable"), not a caller
 * error — probing it keeps `show()` from reporting an opaque TypeError.
 *
 * @returns {boolean} True when `window.Notification` can be constructed.
 * @example
 * ```ts
 * hasNotificationConstructor(); // false in a webview without window.Notification
 * ```
 */
function hasNotificationConstructor(): boolean {
  const scope = globalThis as { window?: { Notification?: unknown } };
  return typeof scope.window?.Notification === "function";
}

/** A pending entry as the plugin reports it, read structurally (the date arrives as a Date or an ISO string over IPC). */
type PendingEntry = {
  id: number;
  schedule?: { at?: { date?: PendingDate } | undefined } | undefined;
};

/**
 * Whether the runtime is a mobile shell — the plugin schedules only on iOS and Android.
 *
 * @param {RuntimePlatform} platform - The detected platform.
 * @returns {boolean} True on iOS and Android.
 * @example
 * ```ts
 * isMobile("ios"); // true
 * ```
 */
function isMobile(platform: RuntimePlatform): boolean {
  return platform === "ios" || platform === "android";
}

/**
 * Create the Tauri notification provider. Factory-time throws propagate (folded to
 * "unavailable" by startResolution); method-time throws map to "error" — never "denied"
 * (D-004). "denied" is produced only from the plugin's own returned permission signals.
 *
 * @param {LogApi} log - ctx.log for error reporting (MC2).
 * @param {RuntimePlatform} [platform] - ctx.runtime.platform; scheduling, cancelling and
 *   pending(), takeTap() and watchTaps() work on "ios" / "android" only; elsewhere the first
 *   four answer "unsupported" and watchTaps registers nothing (default "unknown").
 * @returns {Promise<NotifyProvider>} The Tauri-backed notification provider.
 * @example
 * ```ts
 * const provider = await createTauriNotifyProvider(ctx.log, "android");
 * await provider.isPermissionGranted(); // { ok: true, value: false, provider: "tauri" }
 * ```
 */
export async function createTauriNotifyProvider(
  log: LogApi,
  platform: RuntimePlatform = "unknown"
): Promise<NotifyProvider> {
  const plugin = await import("@tauri-apps/plugin-notification");
  const { invoke } = await import("@tauri-apps/api/core");
  const { requestPermission, sendNotification } = plugin;
  // The plugin types say Promise<boolean>; mobile answers null for "not asked yet".
  const readPermission: () => Promise<PermissionAnswer> = plugin.isPermissionGranted;
  const mobile = isMobile(platform);
  const idTable = createIdTable();
  // `plugin.onAction` is read only when a watch starts, never at factory time.
  const watches = createTapWatches(log, handler => plugin.onAction(handler));

  // Granted state is an IPC round-trip per read; show() would pay it on every call.
  // ONLY "granted" is cached: permission is granted once and stays granted for the
  // session, while a not-granted state is exactly what the user flips in OS settings
  // while the app runs. Caching `false` would pin the app in "denied" forever. A throw
  // is never cached either, so a transient IPC failure cannot pin the state.
  let grantedCache: true | undefined;

  /**
   * Record a freshly read granted state — `true` is cached, anything else clears the
   * cache so the next read goes back to the plugin.
   *
   * @param {boolean} granted - The granted state just read from the plugin.
   * @returns {boolean} The same granted state, for direct return.
   * @example
   * ```ts
   * rememberGranted(true); // true, and the next read skips the plugin
   * ```
   */
  function rememberGranted(granted: boolean): boolean {
    grantedCache = granted ? true : undefined;
    return granted;
  }

  /**
   * Read the granted state from the plugin and refresh the cache. Only a `true` answer
   * counts as granted: `null` ("not asked yet" on mobile) is not-granted, never leaked on.
   *
   * @returns {Promise<boolean>} Whether notification permission is granted.
   * @example
   * ```ts
   * await fetchGranted(); // false while the player has not allowed notifications
   * ```
   */
  async function fetchGranted(): Promise<boolean> {
    return rememberGranted((await readPermission()) === true);
  }

  /**
   * Read the granted state, reusing the cached value only while it says "granted".
   *
   * @returns {Promise<boolean>} Whether notification permission is granted.
   * @example
   * ```ts
   * await readGranted(); // true without an IPC call once "granted" was cached
   * ```
   */
  async function readGranted(): Promise<boolean> {
    if (grantedCache === true) {
      return true;
    }
    return fetchGranted();
  }

  /**
   * Build the plugin's notification for a reminder: the numeric id, the one-shot
   * schedule, and the game's own id (plus data) in `extra`, so a tap on it names it again.
   *
   * @param {LocalNotice} notice - The reminder.
   * @param {number} n - The numeric id handed to the plugin.
   * @returns {Parameters<typeof sendNotification>[0]} The notification to send.
   * @example
   * ```ts
   * buildScheduledNotification({ id: "energy.full", title: "Energy is full", at: 1767225600000 }, 42);
   * // { id: 42, title: "Energy is full", schedule: ..., extra: { mokuId: "energy.full" } }
   * ```
   */
  function buildScheduledNotification(
    notice: LocalNotice,
    n: number
  ): Parameters<typeof sendNotification>[0] {
    return {
      id: n,
      title: notice.title,
      ...(notice.body === undefined ? {} : { body: notice.body }),
      schedule: plugin.Schedule.at(new Date(notice.at), REPEATING, ALLOW_WHILE_IDLE),
      extra: {
        mokuId: notice.id,
        ...(notice.data === undefined ? {} : { data: notice.data })
      }
    };
  }

  /**
   * Name the tap native held: the game's id from `extra.mokuId`, else from the id table. A
   * tap on a reminder this API did not schedule (or whose entry is gone) is a warn.
   *
   * @param {RawTap | null | undefined} raw - What `take_tap` answered; null when nothing was tapped.
   * @returns {TappedNotice | undefined} The tap, or undefined when there is none of ours.
   * @example
   * ```ts
   * nameTap({ notification: { id: 7 } }); // undefined, and log.warn("notify:tauri-tap-unknown", { n: 7 })
   * ```
   */
  function nameTap(raw: RawTap | null | undefined): TappedNotice | undefined {
    if (raw === null || raw === undefined) {
      return undefined;
    }
    const tap = parseTap(raw, n => idTable.lookup(n));
    if (tap === undefined) {
      log.warn("notify:tauri-tap-unknown", { n: raw.notification?.id });
    }
    return tap;
  }

  return {
    /**
     * Whether notification permission is currently granted. Asks the plugin on every call
     * (no cache of ours) and refreshes the cache, so it is the caller's way to pick up a
     * permission the user changed in OS settings. The plugin itself answers from
     * `window.Notification.permission` when that is not "default", so a change may not
     * show until the page reloads.
     *
     * @returns {Promise<SystemResult<boolean>>} Granted state.
     * @example
     * ```ts
     * await provider.isPermissionGranted(); // { ok: true, value: true, provider: "tauri" }
     * ```
     */
    isPermissionGranted: async (): Promise<SystemResult<boolean>> => {
      try {
        return ok(await fetchGranted(), PROVIDER);
      } catch (error) {
        log.error("notify:tauri-is-permission-granted-failed", undefined, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * Prompt the user for notification permission. Returns ok(false) for any non-granted
     * returned signal ("denied", "default", …) — that mapping is allowed because the value
     * is a returned permission state, never a thrown ambiguous error (D-004 covers throws only).
     * The prompt's answer replaces the cached granted state; a non-granted answer clears it.
     *
     * @returns {Promise<SystemResult<boolean>>} Granted after the prompt.
     * @example
     * ```ts
     * await provider.requestPermission(); // { ok: true, value: true, provider: "tauri" }
     * ```
     */
    requestPermission: async (): Promise<SystemResult<boolean>> => {
      try {
        const permission = await requestPermission();
        return ok(rememberGranted(permission === "granted"), PROVIDER);
      } catch (error) {
        log.error("notify:tauri-request-permission-failed", undefined, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * Show a notification. Probes `window.Notification` first (the plugin's permission read
     * dereferences it), then checks the granted state itself — never calls
     * requestPermission() — so this method can never trigger the OS prompt. A
     * not-granted answer is re-read on every call, so a permission the user grants in
     * OS settings mid-session is picked up without restarting the app. The synchronous
     * `sendNotification` runs inside the try/catch, so its failure is observed and
     * returned instead of escaping as an unhandled throw.
     *
     * @param {NotifyOptions} options - Notification content.
     * @returns {Promise<SystemResult<void>>} ok when displayed.
     * @example
     * ```ts
     * await provider.show({ title: "Done", body: "Export finished." });
     * // { ok: true, value: undefined, provider: "tauri" }
     * ```
     */
    show: async (options: NotifyOptions): Promise<SystemResult<void>> => {
      try {
        // Probe first: the plugin's permission read dereferences window.Notification.
        if (!hasNotificationConstructor()) {
          return err(PROVIDER, "unavailable", NO_WEBVIEW_NOTIFICATION);
        }
        const granted = await readGranted();
        if (!granted) {
          return err(PROVIDER, "denied", NOT_GRANTED);
        }
        sendNotification(options);
        return ok(undefined, PROVIDER);
      } catch (error) {
        log.error("notify:tauri-show-failed", { title: options.title }, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * Read the permission as granted / denied / ask without prompting. `null` from a mobile
     * plugin means "not asked yet" and maps to "ask", never "denied". A granted answer
     * fills the cache; anything else clears it.
     *
     * @returns {Promise<SystemResult<NotifyPermission>>} The permission state.
     * @example
     * ```ts
     * await provider.permission(); // { ok: true, value: "ask", provider: "tauri" }
     * ```
     */
    permission: async (): Promise<SystemResult<NotifyPermission>> => {
      try {
        const answer = await readPermission();
        rememberGranted(answer === true);
        return ok(toPermission(answer), PROVIDER);
      } catch (error) {
        log.error("notify:tauri-permission-failed", undefined, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * Schedule a local reminder (mobile only). Desktop → unsupported before any plugin
     * call; invalid fields → error; no `window.Notification` → unavailable; no permission →
     * denied (never prompts). The earlier reminder with the same id is cancelled first,
     * only after both checks passed. `ok` means handed to the OS.
     *
     * @param {LocalNotice} notice - The reminder.
     * @returns {Promise<SystemResult<void>>} ok when handed to the OS.
     * @example
     * ```ts
     * await provider.schedule({ id: "energy.full", title: "Energy is full", at: Date.now() + 3_600_000 });
     * // on desktop: { ok: false, reason: "unsupported", provider: "tauri", message: "scheduling is mobile-only" }
     * ```
     */
    schedule: async (notice: LocalNotice): Promise<SystemResult<void>> => {
      // Reject what cannot be scheduled: desktop, or a notice with a bad field.
      if (!mobile) {
        return err(PROVIDER, "unsupported", MOBILE_ONLY);
      }
      const invalid = validateNotice(notice, Date.now());
      if (invalid !== undefined) {
        return err(PROVIDER, "error", invalid);
      }

      try {
        // A webview that can show the notification, then permission (never prompt). The probe
        // goes first: the plugin's permission read dereferences window.Notification.
        if (!hasNotificationConstructor()) {
          return err(PROVIDER, "unavailable", NO_WEBVIEW_NOTIFICATION);
        }
        if (!(await readGranted())) {
          return err(PROVIDER, "denied", NOT_GRANTED);
        }

        // Replace any earlier reminder with this id: replace-by-id is not verified for
        // the plugin on either OS, so cancel explicitly before the new send.
        const n = numericId(notice.id);
        await plugin.cancel([n]);

        // Hand it to the OS and remember its id, so pending() can name it again.
        sendNotification(buildScheduledNotification(notice, n));
        idTable.remember(n, notice.id);
        return ok(undefined, PROVIDER);
      } catch (error) {
        log.error("notify:tauri-schedule-failed", { id: notice.id }, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * Cancel the given reminders, or every pending one when `ids` is omitted (mobile
     * only). An empty array does nothing. The id table is pruned only after the plugin
     * confirmed, so a failed cancel keeps naming reminders that still wait.
     *
     * @param {readonly string[]} [ids] - The game's ids; omit for every reminder.
     * @returns {Promise<SystemResult<void>>} ok when handed to the OS.
     * @example
     * ```ts
     * await provider.cancel(["energy.full"]); // one reminder
     * await provider.cancel(); // every pending reminder
     * ```
     */
    cancel: async (ids?: readonly string[]): Promise<SystemResult<void>> => {
      if (!mobile) {
        return err(PROVIDER, "unsupported", MOBILE_ONLY);
      }

      if (ids?.length === 0) {
        return ok(undefined, PROVIDER);
      }

      try {
        if (ids === undefined) {
          await plugin.cancelAll();
          idTable.clear();
        } else {
          const numbers = ids.map(id => numericId(id));
          await plugin.cancel(numbers);
          idTable.forget(numbers);
        }
        return ok(undefined, PROVIDER);
      } catch (error) {
        log.error("notify:tauri-cancel-failed", undefined, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * List the reminders scheduled through this API that still wait (mobile only). The
     * plugin reports numeric ids; the id table names them again (read once per call), and
     * entries it does not know (not scheduled here) are skipped.
     *
     * @returns {Promise<SystemResult<readonly PendingNotice[]>>} The waiting reminders.
     * @example
     * ```ts
     * await provider.pending(); // ok: [{ id: "energy.full", at: 1767225600000 }]
     * ```
     */
    pending: async (): Promise<SystemResult<readonly PendingNotice[]>> => {
      if (!mobile) {
        return err(PROVIDER, "unsupported", MOBILE_ONLY);
      }

      try {
        const entries: readonly PendingEntry[] = await plugin.pending();
        const names = idTable.snapshot();
        const notices: PendingNotice[] = [];
        for (const entry of entries) {
          const id = names.get(String(entry.id));
          if (id === undefined) {
            continue;
          }
          notices.push({ id, at: parsePendingDate(entry.schedule?.at?.date) });
        }
        return ok(notices, PROVIDER);
      } catch (error) {
        log.error("notify:tauri-pending-failed", undefined, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * Take the tap native holds, once (mobile only). Desktop → unsupported, no IPC. A throw of
     * the command maps to "error", never "denied".
     *
     * @returns {Promise<SystemResult<TappedNotice | null>>} The tap, or ok(null) when there is none of ours.
     * @example
     * ```ts
     * await provider.takeTap();
     * // after a tap on energy.full: { ok: true, value: { id: "energy.full", data: { kind: "energy" } }, provider: "tauri" }
     * ```
     */
    takeTap: async (): Promise<SystemResult<TappedNotice | null>> => {
      if (!mobile) {
        return err(PROVIDER, "unsupported", TAPS_MOBILE_ONLY);
      }

      try {
        const raw = await invoke<RawTap | null | undefined>(TAKE_TAP);
        // eslint-disable-next-line unicorn/no-null -- the public "no tap" value (TappedNotice | null)
        return ok(nameTap(raw) ?? null, PROVIDER);
      } catch (error) {
        log.error("notify:tauri-take-tap-failed", undefined, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * Call `wake` on the tap event, on `tauri://resumed` and when the page turns visible
     * (mobile only; on desktop nothing registers and the stop does nothing).
     *
     * @param {() => void} wake - Called at every moment a tap may be waiting.
     * @returns {Promise<() => void>} The stop.
     * @example
     * ```ts
     * const stop = await provider.watchTaps(wake); // the player taps: wake()
     * stop();
     * ```
     */
    watchTaps: (wake: () => void): Promise<() => void> => {
      if (!mobile) {
        return Promise.resolve(stopNothing);
      }
      return watches.watch(wake);
    },

    /**
     * Teardown — stops every tap watch still open and waits for the unregisters (a failed
     * one is a warn). Idempotent.
     *
     * @returns {Promise<void>} Resolves once every watch is released.
     * @example
     * ```ts
     * await provider.dispose(); // no tap watch wakes after this
     * ```
     */
    dispose: (): Promise<void> => watches.dispose()
  };
}
