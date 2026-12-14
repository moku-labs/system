/**
 * @file notify web provider — Web Notification API. No browser globals at module scope
 * (SSR-safe); absence of the Notification global → unsupportedProvider. show() reads
 * Notification.permission itself (never calls Notification.requestPermission()) so it
 * can never trigger the browser prompt. A tap on a local reminder never reaches a browser:
 * takeTap() is unsupported and there is no watchTaps(), so onTap() stays inert.
 */
import type { LogApi } from "@moku-labs/common";
import type { SystemResult } from "../../runtime/result";
import { err, mapThrownToResult, ok, unsupportedProvider } from "../../runtime/result";
import type {
  LocalNotice,
  NotifyOptions,
  NotifyPermission,
  PendingNotice,
  TappedNotice
} from "../types";
import type { NotifyProvider } from "./types";
import { NOTIFY_METHODS } from "./types";

const PROVIDER = "web";
const MOBILE_ONLY = "scheduling is mobile-only";

/**
 * Structural, local mirror of the DOM `NotificationPermission` union. Declared locally
 * (rather than relying on the DOM lib) because this project's tsconfig targets
 * Bun/Node with `lib: ["ESNext"]` only — no ambient `Notification` global.
 */
type WebNotificationPermission = "default" | "denied" | "granted";

/**
 * Structural, local mirror of the browser's global `Notification` constructor — the
 * minimal surface this provider uses.
 */
type WebNotificationConstructor = {
  new (title: string, options?: { body?: string }): unknown;
  readonly permission: WebNotificationPermission;
  requestPermission: () => Promise<WebNotificationPermission>;
};

/**
 * Read the `Notification` global through a local structural type, undefined when the
 * global is absent (SSR / old browser / insecure context).
 *
 * @returns {WebNotificationConstructor | undefined} The Notification constructor, or undefined.
 * @example
 * ```ts
 * readNotificationGlobal(); // undefined during SSR
 * ```
 */
function readNotificationGlobal(): WebNotificationConstructor | undefined {
  const globalScope = globalThis as { Notification?: WebNotificationConstructor };
  return globalScope.Notification;
}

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
 * Map the browser's permission value to the public tri-state — `default` is "not asked yet".
 *
 * @param {WebNotificationPermission} permission - `Notification.permission`.
 * @returns {NotifyPermission} `"granted"`, `"denied"` or `"ask"`.
 * @example
 * ```ts
 * toNotifyPermission("default"); // "ask"
 * ```
 */
function toNotifyPermission(permission: WebNotificationPermission): NotifyPermission {
  if (permission === "default") {
    return "ask";
  }
  return permission;
}

/**
 * Create the web notification provider. Missing Notification global yields the
 * unsupported branch (NOTIFY_METHODS via unsupportedProvider).
 *
 * @param {LogApi} log - ctx.log for error reporting (MC2).
 * @returns {Promise<NotifyProvider>} The Notification-API-backed provider, or the
 *   all-unsupported stand-in when the global is absent.
 * @example
 * ```ts
 * const provider = await createWebNotifyProvider(ctx.log);
 * await provider.permission(); // { ok: true, value: "ask", provider: "web" }
 * ```
 */
export async function createWebNotifyProvider(log: LogApi): Promise<NotifyProvider> {
  const NotificationCtor = readNotificationGlobal();
  if (NotificationCtor === undefined) {
    return unsupportedProvider(PROVIDER, NOTIFY_METHODS);
  }

  return {
    /**
     * Whether notification permission is currently granted.
     *
     * @returns {Promise<SystemResult<boolean>>} Granted state.
     * @example
     * ```ts
     * await provider.isPermissionGranted(); // { ok: true, value: false, provider: "web" }
     * ```
     */
    isPermissionGranted: (): Promise<SystemResult<boolean>> =>
      Promise.resolve(ok(NotificationCtor.permission === "granted", PROVIDER)),

    /**
     * Prompt the user for notification permission. Returns ok(false) for any
     * non-granted returned signal ("denied", "default") — that mapping is allowed
     * because the value is a returned permission state, never a thrown ambiguous
     * error (D-004 covers throws only).
     *
     * @returns {Promise<SystemResult<boolean>>} Granted after the prompt.
     * @example
     * ```ts
     * await provider.requestPermission(); // { ok: true, value: true, provider: "web" }
     * ```
     */
    requestPermission: async (): Promise<SystemResult<boolean>> => {
      try {
        const permission = await NotificationCtor.requestPermission();
        return ok(permission === "granted", PROVIDER);
      } catch (error) {
        log.error("notify:web-request-permission-failed", undefined, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * Show a notification. Reads Notification.permission itself — never calls
     * Notification.requestPermission() — so this method can never trigger the prompt.
     *
     * @param {NotifyOptions} options - Notification content.
     * @returns {Promise<SystemResult<void>>} ok when displayed.
     * @example
     * ```ts
     * await provider.show({ title: "Done", body: "Export finished." });
     * // { ok: true, value: undefined, provider: "web" }
     * ```
     */
    show: (options: NotifyOptions): Promise<SystemResult<void>> => {
      if (NotificationCtor.permission !== "granted") {
        return Promise.resolve(err(PROVIDER, "denied", "notification permission not granted"));
      }
      try {
        if (options.body === undefined) {
          new NotificationCtor(options.title);
        } else {
          new NotificationCtor(options.title, { body: options.body });
        }
        return Promise.resolve(ok(undefined, PROVIDER));
      } catch (error) {
        log.error("notify:web-show-failed", { title: options.title }, toError(error));
        return Promise.resolve(mapThrownToResult(PROVIDER, error));
      }
    },

    /**
     * Read `Notification.permission` as granted / denied / ask — never prompts.
     *
     * @returns {Promise<SystemResult<NotifyPermission>>} The permission state.
     * @example
     * ```ts
     * await provider.permission(); // { ok: true, value: "ask", provider: "web" }
     * ```
     */
    permission: (): Promise<SystemResult<NotifyPermission>> =>
      Promise.resolve(ok(toNotifyPermission(NotificationCtor.permission), PROVIDER)),

    /**
     * Scheduling is not available in a browser — no validation, always unsupported.
     *
     * @param {LocalNotice} _notice - Ignored.
     * @returns {Promise<SystemResult<void>>} err("web", "unsupported", "scheduling is mobile-only").
     * @example
     * ```ts
     * await provider.schedule({ id: "energy.full", title: "Energy is full", at: Date.now() + 3_600_000 });
     * // { ok: false, reason: "unsupported", provider: "web", message: "scheduling is mobile-only" }
     * ```
     */
    schedule: (_notice: LocalNotice): Promise<SystemResult<void>> =>
      Promise.resolve(err(PROVIDER, "unsupported", MOBILE_ONLY)),

    /**
     * Cancelling is not available in a browser — always unsupported.
     *
     * @param {readonly string[]} [_ids] - Ignored.
     * @returns {Promise<SystemResult<void>>} err("web", "unsupported", "scheduling is mobile-only").
     * @example
     * ```ts
     * await provider.cancel(["energy.full"]);
     * // { ok: false, reason: "unsupported", provider: "web", message: "scheduling is mobile-only" }
     * ```
     */
    cancel: (_ids?: readonly string[]): Promise<SystemResult<void>> =>
      Promise.resolve(err(PROVIDER, "unsupported", MOBILE_ONLY)),

    /**
     * Listing pending reminders is not available in a browser — always unsupported.
     *
     * @returns {Promise<SystemResult<readonly PendingNotice[]>>} err("web", "unsupported", "scheduling is mobile-only").
     * @example
     * ```ts
     * await provider.pending();
     * // { ok: false, reason: "unsupported", provider: "web", message: "scheduling is mobile-only" }
     * ```
     */
    pending: (): Promise<SystemResult<readonly PendingNotice[]>> =>
      Promise.resolve(err(PROVIDER, "unsupported", MOBILE_ONLY)),

    /**
     * Taps on local reminders are not available in a browser — always unsupported.
     *
     * @returns {Promise<SystemResult<TappedNotice | null>>} err("web", "unsupported").
     * @example
     * ```ts
     * await provider.takeTap(); // { ok: false, reason: "unsupported", provider: "web" }
     * ```
     */
    takeTap: (): Promise<SystemResult<TappedNotice | null>> =>
      Promise.resolve(err(PROVIDER, "unsupported")),

    /**
     * Teardown — no-op; there is no OS artifact to release for the web provider.
     *
     * @returns {Promise<void>} Resolves immediately.
     * @example
     * ```ts
     * await provider.dispose(); // resolves immediately; nothing to release
     * ```
     */
    dispose: (): Promise<void> => Promise.resolve()
  };
}
