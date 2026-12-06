/**
 * @file notify Tauri provider — `@tauri-apps/plugin-notification` glue. The package is
 * reached ONLY via `await import("@tauri-apps/plugin-notification")` inside the factory
 * body (stays a live lazy import in dist). show() checks isPermissionGranted() itself
 * (never requestPermission()) so it can never trigger the OS prompt — requestPermission()
 * is the ONLY place a prompt may originate.
 */
import type { LogApi } from "@moku-labs/common";
import type { RuntimePlatform, SystemResult } from "../../runtime/result";
import { err, mapThrownToResult, ok } from "../../runtime/result";
import type { LocalNotice, NotifyOptions, NotifyPermission, PendingNotice } from "../types";
import { createIdTable } from "./id-table";
import { numericId } from "./ids";
import type { PendingDate, PermissionAnswer } from "./notice";
import { parsePendingDate, toPermission, validateNotice } from "./notice";
import type { NotifyProvider } from "./types";

const PROVIDER = "tauri";
const MOBILE_ONLY = "scheduling is mobile-only";

/**
 * Convert a thrown/rejected value into an Error for ctx.log.error's typed `error` param.
 *
 * @param {unknown} thrown - Whatever was thrown or rejected.
 * @returns {Error} The thrown value as an Error, wrapping non-Error throws.
 * @example
 * ```ts
 * catch (error) { log.error("notify:tauri-show-failed", undefined, toError(error)); }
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
 * if (!hasNotificationConstructor()) return err("tauri", "unavailable", "...");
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
 * if (!isMobile(platform)) return err("tauri", "unsupported", "scheduling is mobile-only");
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
 *   pending() work on "ios" / "android" only and answer "unsupported" elsewhere (default "unknown").
 * @returns {Promise<NotifyProvider>} The Tauri-backed notification provider.
 * @example
 * ```ts
 * const provider = await createTauriNotifyProvider(log, "ios");
 * ```
 */
export async function createTauriNotifyProvider(
  log: LogApi,
  platform: RuntimePlatform = "unknown"
): Promise<NotifyProvider> {
  const plugin = await import("@tauri-apps/plugin-notification");
  const { isPermissionGranted, requestPermission, sendNotification } = plugin;
  // The plugin types say Promise<boolean>; mobile answers null for "not asked yet".
  const readPermission: () => Promise<PermissionAnswer> = isPermissionGranted;
  const mobile = isMobile(platform);
  const idTable = createIdTable();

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
   * return ok(rememberGranted(await isPermissionGranted()), PROVIDER);
   * ```
   */
  function rememberGranted(granted: boolean): boolean {
    grantedCache = granted ? true : undefined;
    return granted;
  }

  /**
   * Read the granted state, reusing the cached value only while it says "granted".
   *
   * @returns {Promise<boolean>} Whether notification permission is granted.
   * @example
   * ```ts
   * if (!(await readGranted())) return err(PROVIDER, "denied", "...");
   * ```
   */
  async function readGranted(): Promise<boolean> {
    if (grantedCache === true) {
      return true;
    }
    return rememberGranted(await isPermissionGranted());
  }

  return {
    /**
     * Whether notification permission is currently granted. Always reads through to the
     * plugin and refreshes the cache — this is the caller's way to pick up a permission
     * the user changed in OS settings while the app was running.
     *
     * @returns {Promise<SystemResult<boolean>>} Granted state.
     * @example
     * ```ts
     * const r = await provider.isPermissionGranted();
     * ```
     */
    isPermissionGranted: async (): Promise<SystemResult<boolean>> => {
      try {
        return ok(rememberGranted(await isPermissionGranted()), PROVIDER);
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
     * const r = await provider.requestPermission();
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
     * Show a notification. Checks the granted state itself — never calls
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
     * const r = await provider.show({ title: "Done" });
     * ```
     */
    show: async (options: NotifyOptions): Promise<SystemResult<void>> => {
      try {
        const granted = await readGranted();
        if (!granted) {
          return err(PROVIDER, "denied", "notification permission not granted");
        }
        if (!hasNotificationConstructor()) {
          return err(PROVIDER, "unavailable", "window.Notification is unavailable in this webview");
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
     * const r = await provider.permission();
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
     * call; invalid fields → error; no permission → denied (never prompts). The earlier
     * reminder with the same id is cancelled first, only after the webview is known to
     * be able to show notifications. `ok` means handed to the OS.
     *
     * @param {LocalNotice} notice - The reminder.
     * @returns {Promise<SystemResult<void>>} ok when handed to the OS.
     * @example
     * ```ts
     * const r = await provider.schedule({ id: "energy.full", title: "Full", at: Date.now() + 60_000 });
     * ```
     */
    schedule: async (notice: LocalNotice): Promise<SystemResult<void>> => {
      if (!mobile) {
        return err(PROVIDER, "unsupported", MOBILE_ONLY);
      }
      const invalid = validateNotice(notice, Date.now());
      if (invalid !== undefined) {
        return err(PROVIDER, "error", invalid);
      }
      try {
        if (!(await readGranted())) {
          return err(PROVIDER, "denied", "notification permission not granted");
        }
        if (!hasNotificationConstructor()) {
          return err(PROVIDER, "unavailable", "window.Notification is unavailable in this webview");
        }
        const n = numericId(notice.id);
        // Replace-by-id is not verified for the plugin on either OS: cancel explicitly.
        await plugin.cancel([n]);
        sendNotification({
          id: n,
          title: notice.title,
          ...(notice.body === undefined ? {} : { body: notice.body }),
          schedule: plugin.Schedule.at(new Date(notice.at), false, true),
          extra: {
            mokuId: notice.id,
            ...(notice.data === undefined ? {} : { data: notice.data })
          }
        });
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
     * await provider.cancel(["energy.full"]);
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
     * plugin reports numeric ids; the id table names them again, and entries it does not
     * know (not scheduled here) are skipped.
     *
     * @returns {Promise<SystemResult<readonly PendingNotice[]>>} The waiting reminders.
     * @example
     * ```ts
     * const r = await provider.pending(); // ok([{ id: "energy.full", at: 1767225600000 }])
     * ```
     */
    pending: async (): Promise<SystemResult<readonly PendingNotice[]>> => {
      if (!mobile) {
        return err(PROVIDER, "unsupported", MOBILE_ONLY);
      }
      try {
        const entries: readonly PendingEntry[] = await plugin.pending();
        const notices: PendingNotice[] = [];
        for (const entry of entries) {
          const id = idTable.lookup(entry.id);
          if (id !== undefined) {
            notices.push({ id, at: parsePendingDate(entry.schedule?.at?.date) });
          }
        }
        return ok(notices, PROVIDER);
      } catch (error) {
        log.error("notify:tauri-pending-failed", undefined, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * Teardown — no-op; there is no OS artifact to release for the notification provider.
     *
     * @returns {Promise<void>} Resolves immediately.
     * @example
     * ```ts
     * await provider.dispose();
     * ```
     */
    dispose: (): Promise<void> => Promise.resolve()
  };
}
