/**
 * @file notify plugin — API factory. Every method awaits the resolution slot
 * and returns SystemResult (see spec 04-notify.md worked example).
 */
import { awaitProvider } from "../runtime/provider";
import type { SystemResult } from "../runtime/result";
import type {
  LocalNotice,
  NotifyApi,
  NotifyContext,
  NotifyOptions,
  NotifyPermission,
  PendingNotice
} from "./types";

/**
 * Creates the notify API surface mounted at app.notify.
 *
 * @param {NotifyContext} ctx - Notify domain context (config + state + runtime + log).
 * @returns {NotifyApi} The notify API surface.
 * @example
 * ```ts
 * const api = createNotifyApi(ctx);
 * ```
 */
export function createNotifyApi(ctx: NotifyContext): NotifyApi {
  return {
    /**
     * Whether notification permission is currently granted.
     *
     * @returns {Promise<SystemResult<boolean>>} Granted state.
     * @example
     * ```ts
     * const r = await api.isPermissionGranted();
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
     * Prompt the user for notification permission. The ONLY place a prompt may originate.
     *
     * @returns {Promise<SystemResult<boolean>>} Granted after the prompt.
     * @example
     * ```ts
     * const r = await api.requestPermission();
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
     * Show a notification. Never auto-prompts — err("denied") when permission is not granted.
     *
     * @param {NotifyOptions} options - Notification content.
     * @returns {Promise<SystemResult<void>>} ok when displayed.
     * @example
     * ```ts
     * const r = await api.show({ title: "Done" });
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
     * Read the permission as granted / denied / ask. Never prompts.
     *
     * @returns {Promise<SystemResult<NotifyPermission>>} The permission state.
     * @example
     * ```ts
     * const r = await api.permission();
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
     * const r = await api.schedule({ id: "energy.full", title: "Full", at: Date.now() + 60_000 });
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
     * @param {readonly string[]} [ids] - The game's ids.
     * @returns {Promise<SystemResult<void>>} ok when handed to the OS.
     * @example
     * ```ts
     * await api.cancel(["energy.full"]);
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
     * const r = await api.pending();
     * ```
     */
    pending: async (): Promise<SystemResult<readonly PendingNotice[]>> => {
      const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
      if (!resolved.ok) {
        return resolved.failure;
      }
      return resolved.provider.pending();
    }
  };
}
