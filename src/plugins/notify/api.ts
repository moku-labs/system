/**
 * @file notify plugin — API factory. Every method awaits the resolution slot
 * and returns SystemResult (see spec 04-notify.md worked example). The contract of each
 * member lives on `NotifyApi` in types.ts.
 */
import { awaitProvider } from "../runtime/provider";
import type { SystemResult } from "../runtime/result";
import { subscribeTap, takeTap } from "./taps";
import type {
  LocalNotice,
  NotifyApi,
  NotifyContext,
  NotifyOptions,
  NotifyPermission,
  PendingNotice,
  TappedNotice
} from "./types";

/**
 * Creates the notify API surface mounted at app.notify. Each method waits for the
 * provider resolution started in `onStart`, then delegates to the resolved provider; a
 * failed or missing resolution comes back as that method's `err(...)` result.
 *
 * @param {NotifyContext} ctx - Notify domain context (config + state + runtime + log).
 * @returns {NotifyApi} The notify API surface.
 * @example
 * ```ts
 * const api = createNotifyApi(ctx);
 * const granted = await api.isPermissionGranted(); // { ok: true, value: false, provider: "web" }
 * ```
 */
export function createNotifyApi(ctx: NotifyContext): NotifyApi {
  return {
    /**
     * Whether notification permission is currently granted; never prompts.
     *
     * @returns {Promise<SystemResult<boolean>>} Granted state.
     * @example
     * ```ts
     * const r = await api.isPermissionGranted(); // { ok: true, value: true, provider: "web" }
     * ```
     */
    isPermissionGranted: async (): Promise<SystemResult<boolean>> => {
      const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
      if (!resolved.ok) {
        return resolved.failure;
      }
      return resolved.provider.isPermissionGranted();
    },

    /**
     * Prompt the user for notification permission; the only method that may open the prompt.
     *
     * @returns {Promise<SystemResult<boolean>>} Granted after the prompt.
     * @example
     * ```ts
     * const r = await api.requestPermission(); // { ok: true, value: true, provider: "web" }
     * ```
     */
    requestPermission: async (): Promise<SystemResult<boolean>> => {
      const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
      if (!resolved.ok) {
        return resolved.failure;
      }
      return resolved.provider.requestPermission();
    },

    /**
     * Show a notification now; answers `err("denied")` when permission is not granted.
     *
     * @param {NotifyOptions} options - Notification content.
     * @returns {Promise<SystemResult<void>>} ok when displayed.
     * @example
     * ```ts
     * const r = await api.show({ title: "Done", body: "Export finished." }); // { ok: true, value: undefined, provider: "web" }
     * ```
     */
    show: async (options: NotifyOptions): Promise<SystemResult<void>> => {
      const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
      if (!resolved.ok) {
        return resolved.failure;
      }
      return resolved.provider.show(options);
    },

    /**
     * Read the permission as granted / denied / ask without prompting.
     *
     * @returns {Promise<SystemResult<NotifyPermission>>} The permission state.
     * @example
     * ```ts
     * const r = await api.permission(); // { ok: true, value: "ask", provider: "web" }
     * ```
     */
    permission: async (): Promise<SystemResult<NotifyPermission>> => {
      const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
      if (!resolved.ok) {
        return resolved.failure;
      }
      return resolved.provider.permission();
    },

    /**
     * Schedule a local reminder (Tauri mobile only).
     *
     * @param {LocalNotice} notice - The reminder.
     * @returns {Promise<SystemResult<void>>} ok when handed to the OS.
     * @example
     * ```ts
     * const r = await api.schedule({ id: "energy.full", title: "Energy is full", at: Date.now() + 3_600_000 });
     * // on web: { ok: false, reason: "unsupported", provider: "web" }
     * ```
     */
    schedule: async (notice: LocalNotice): Promise<SystemResult<void>> => {
      const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
      if (!resolved.ok) {
        return resolved.failure;
      }
      return resolved.provider.schedule(notice);
    },

    /**
     * Cancel the given reminders, or every pending one when `ids` is omitted.
     *
     * @param {readonly string[]} [ids] - The game's ids; omit for every reminder.
     * @returns {Promise<SystemResult<void>>} ok when handed to the OS.
     * @example
     * ```ts
     * const r = await api.cancel(["energy.full"]); // cancels one reminder
     * ```
     */
    cancel: async (ids?: readonly string[]): Promise<SystemResult<void>> => {
      const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
      if (!resolved.ok) {
        return resolved.failure;
      }
      return resolved.provider.cancel(ids);
    },

    /**
     * List the reminders this app scheduled that still wait.
     *
     * @returns {Promise<SystemResult<readonly PendingNotice[]>>} The waiting reminders.
     * @example
     * ```ts
     * const r = await api.pending(); // ok: [{ id: "energy.full", at: 1767225600000 }]
     * ```
     */
    pending: async (): Promise<SystemResult<readonly PendingNotice[]>> => {
      const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
      if (!resolved.ok) {
        return resolved.failure;
      }
      return resolved.provider.pending();
    },

    /**
     * Take the tap the player made on a local reminder, once (Tauri mobile only).
     *
     * @returns {Promise<SystemResult<TappedNotice | null>>} The tapped reminder, or null when there is none.
     * @example
     * ```ts
     * const r = await api.takeTap(); // ok: { id: "energy.full", data: { kind: "energy" } }, then ok(null)
     * ```
     */
    takeTap: (): Promise<SystemResult<TappedNotice | null>> => takeTap(ctx),

    /**
     * Call `fn` with every tap on a local reminder, each tap once (Tauri mobile only).
     *
     * @param {(tap: TappedNotice) => void} fn - Called with each tapped reminder.
     * @returns {() => void} Unsubscribe; calling it again does nothing.
     * @example
     * ```ts
     * const off = api.onTap(tap => openScreenFor(tap.id)); // tap.id: "energy.full"
     * off();
     * ```
     */
    onTap: (fn: (tap: TappedNotice) => void): (() => void) => subscribeTap(ctx, fn)
  };
}
