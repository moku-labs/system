/**
 * @file notify plugin — type definitions. Provider interface types are STRUCTURAL and
 * local (never re-export `@tauri-apps/*` types — .d.mts leakage guard).
 */

import type { LogApi } from "@moku-labs/common";
import type { PluginCtx } from "@moku-labs/core";
import type { Config } from "../../config";
import type { ResolutionState } from "../runtime/provider";
import type { JsonValue, SystemResult } from "../runtime/result";
import type { RuntimeApi } from "../runtime/types";
import type { NotifyProvider } from "./providers/types";

/**
 * Notification content.
 *
 * @example
 * ```ts
 * await app.notify.show({ title: "Done", body: "Export finished." });
 * ```
 */
export type NotifyOptions = {
  /** Notification title. */
  title: string;
  /** Optional body text. */
  body?: string;
};

/**
 * Notification permission as the OS reports it — `"ask"` means the player has not been
 * asked yet (show your own explainer, then call `requestPermission()`); `"denied"` means
 * refused (hide the switch, point to the system settings).
 *
 * @example
 * ```ts
 * const state = await app.notify.permission();
 * if (state.ok && state.value === "ask") await app.notify.requestPermission();
 * ```
 */
export type NotifyPermission = "granted" | "denied" | "ask";

/**
 * A local notification the app schedules for later (mobile only); a tap on it comes back
 * through `takeTap()` / `onTap()`.
 *
 * @example
 * ```ts
 * const notice: LocalNotice = {
 *   id: "energy.full",
 *   title: "Energy is full",
 *   at: Date.now() + 3 * 3_600_000,
 *   data: { screen: "map" }
 * };
 * ```
 */
export type LocalNotice = {
  /** The game's key, e.g. "energy.full". Scheduling the same id again replaces the earlier one. Non-empty. */
  id: string;
  /** Title line. Non-empty. */
  title: string;
  /** Body text. */
  body?: string;
  /** When to show it: epoch milliseconds. Must be a finite number later than Date.now(). Inexact: the OS may deliver minutes late. */
  at: number;
  /** Plain JSON stored with the notification; handed back as `TappedNotice.data` by `takeTap()` / `onTap()` when the player taps it. */
  data?: JsonValue;
};

/**
 * A reminder the app scheduled that the OS has not shown yet.
 *
 * @example
 * ```ts
 * const waiting = await app.notify.pending();
 * const ids = waiting.ok ? waiting.value.map(notice => notice.id) : []; // ["energy.full"]
 * ```
 */
export type PendingNotice = {
  /** The game's id, as given to schedule(). */
  id: string;
  /** When it is due, epoch ms; undefined when the plugin does not report the date. */
  at: number | undefined;
};

/**
 * A local reminder the player tapped, with the game's own id and the data it was scheduled with.
 *
 * @example
 * ```ts
 * // The player tapped the reminder scheduled as { id: "energy.full", data: { kind: "energy" } }.
 * const tap: TappedNotice = { id: "energy.full", data: { kind: "energy" } };
 * ```
 */
export type TappedNotice = {
  /** The game's id, as given to `schedule()`. */
  id: string;
  /** The `data` given to `schedule()`; undefined when the reminder had none. */
  data: JsonValue | undefined;
};

/** Internal — a listener given to `onTap()`, as the tap hub keeps it. */
export type TapListener = (tap: TappedNotice) => void;

/** Internal — the tap hub in notify state behind `onTap()` / `takeTap()` (see taps.ts). */
export type TapHub = {
  /** One entry per `onTap()` subscription, in subscription order. */
  listeners: Set<TapListener>;
  /** A tap taken when no listener was left; the next listener or `takeTap()` gets it, once. */
  unclaimed: TappedNotice | undefined;
  /** The open watch's stop; undefined while none is open (or it is still registering). */
  stop: (() => void) | undefined;
  /** A watch was started in this generation (open, registering, or none possible on web). */
  watching: boolean;
  /** Between notify's `onStart` and `onStop`: only then is the provider live. */
  running: boolean;
  /** Bumped whenever the watch is dropped; a watch of an older generation is stale. */
  generation: number;
};

/** Internal notify state — the resolution slot plus the tap hub (listeners survive stop/start). */
export type NotifyState = ResolutionState<NotifyProvider> & { taps: TapHub };

/**
 * Internal domain context — global/runtime/log extensions (spec/15 §6; not part of the public contract).
 */
export type NotifyContext = PluginCtx<Record<string, never>, NotifyState> & {
  readonly global: Readonly<Config>;
  readonly runtime: RuntimeApi;
  readonly log: LogApi;
};

/**
 * Notification API — explicit permission flow; show() never auto-prompts.
 *
 * @example
 * ```ts
 * const granted = await app.notify.isPermissionGranted();
 * if (granted.ok && !granted.value) await app.notify.requestPermission();
 * ```
 */
export type NotifyApi = {
  /**
   * Whether notification permission is currently granted. Asks the platform on every call
   * (no cache of ours), so call it again after the player may have changed the setting in
   * the OS. On Tauri the plugin answers from `window.Notification.permission` when that is
   * not "default", so a change may not show until the page reloads. A boolean cannot tell
   * "not asked yet" from "refused": use `permission()` when the difference matters. Never
   * prompts.
   *
   * @returns {Promise<SystemResult<boolean>>} Granted state.
   * @example
   * ```ts
   * // A settings screen opens: show the switch as on only when permission is granted.
   * const granted = await app.notify.isPermissionGranted();
   * // { ok: true, value: false, provider: "tauri" }
   * ```
   */
  isPermissionGranted: () => Promise<SystemResult<boolean>>;
  /**
   * Prompt the user for notification permission. This is the ONLY method that may open
   * the OS or browser prompt: `show()`, `schedule()` and the reads never do, so call it
   * from a deliberate tap, after your own explainer. A denied or dismissed prompt is a
   * returned `ok(false)`, not an error.
   *
   * @returns {Promise<SystemResult<boolean>>} Granted after the prompt.
   * @example
   * ```ts
   * // The player taps "Turn on reminders": ask now, from the tap.
   * const answer = await app.notify.requestPermission();
   * // { ok: true, value: true, provider: "tauri" }
   * ```
   */
  requestPermission: () => Promise<SystemResult<boolean>>;
  /**
   * Show a notification now. Never auto-prompts: when permission is not granted it
   * answers `err("denied")`, so ask first with `requestPermission()`.
   *
   * @param {NotifyOptions} options - Notification content.
   * @returns {Promise<SystemResult<void>>} ok when displayed.
   * @example
   * ```ts
   * // An export finished while the app is in the background.
   * const shown = await app.notify.show({ title: "Done", body: "Export finished." });
   * // { ok: true, value: undefined, provider: "tauri" }
   * ```
   */
  show: (options: NotifyOptions) => Promise<SystemResult<void>>;
  /**
   * Read the notification permission without prompting. Tell "not asked yet" (`"ask"`)
   * from "refused" (`"denied"`), which the boolean `isPermissionGranted()` cannot.
   *
   * @returns {Promise<SystemResult<NotifyPermission>>} `"granted"`, `"denied"` or `"ask"`.
   * @example
   * ```ts
   * const state = await app.notify.permission();
   * if (state.ok && state.value === "ask") {
   *   showOwnExplainer(); // then, from a tap: app.notify.requestPermission()
   * } else if (state.ok && state.value === "denied") {
   *   hideReminderSwitch();
   * }
   * ```
   */
  permission: () => Promise<SystemResult<NotifyPermission>>;
  /**
   * Schedule a local reminder the OS shows later, app open or closed (Tauri mobile only;
   * `unsupported` on desktop and web). Never prompts: `err("denied")` without permission.
   * The same `id` again replaces the earlier reminder. `ok` means handed to the OS, not
   * delivered; delivery time is inexact (minutes late is normal).
   *
   * @param {LocalNotice} notice - The reminder: id, title, optional body and data, and `at` (epoch ms, in the future).
   * @returns {Promise<SystemResult<void>>} ok when handed to the OS.
   * @example
   * ```ts
   * const r = await app.notify.schedule({
   *   id: "energy.full",
   *   title: "Energy is full",
   *   at: Date.now() + 3 * 3_600_000,
   *   data: { screen: "map" }
   * });
   * if (!r.ok && r.reason === "denied") showOwnExplainer();
   * ```
   */
  schedule: (notice: LocalNotice) => Promise<SystemResult<void>>;
  /**
   * Take back reminders: the given ids, or every pending one of the app when `ids` is
   * omitted. An empty array does nothing. Tauri mobile only.
   *
   * @param {readonly string[]} [ids] - The game's ids; omit to cancel every pending reminder.
   * @returns {Promise<SystemResult<void>>} ok when handed to the OS.
   * @example
   * ```ts
   * await app.notify.cancel(["energy.full"]); // one reminder
   * await app.notify.cancel(); // every pending reminder of the app
   * ```
   */
  cancel: (ids?: readonly string[]) => Promise<SystemResult<void>>;
  /**
   * List the reminders this app scheduled that still wait. A reminder the OS already
   * showed drops out by itself. Tauri mobile only.
   *
   * @returns {Promise<SystemResult<readonly PendingNotice[]>>} The waiting reminders, with the game's own ids.
   * @example
   * ```ts
   * const at = Date.now() + 3_600_000;
   * await app.notify.schedule({ id: "energy.full", title: "Energy is full", at });
   * const waiting = await app.notify.pending();
   * // waiting.ok && waiting.value => [{ id: "energy.full", at }]  (the same `at` as scheduled)
   * ```
   */
  pending: () => Promise<SystemResult<readonly PendingNotice[]>>;
  /**
   * Take the tap the player made on a local reminder, once: native hands it back and forgets
   * it, so a second call answers `ok(null)` unless the player tapped again. `ok(null)` also when nothing was tapped, or the
   * tapped reminder was not scheduled through this API. Tauri mobile only: `unsupported` on
   * desktop and web. Never throws. A tap `onTap()` took when its last listener had just left
   * is kept and answered here first, once. Prefer `onTap()`, which takes the tap at every moment
   * one may be waiting.
   *
   * @returns {Promise<SystemResult<TappedNotice | null>>} The tapped reminder, or null when there is none.
   * @example
   * ```ts
   * // The player tapped the reminder scheduled as { id: "energy.full", data: { kind: "energy" } }.
   * const first = await app.notify.takeTap();
   * // { ok: true, value: { id: "energy.full", data: { kind: "energy" } }, provider: "tauri" }
   * const again = await app.notify.takeTap();
   * // { ok: true, value: null, provider: "tauri" }
   * ```
   */
  takeTap: () => Promise<SystemResult<TappedNotice | null>>;
  /**
   * Call `fn` with every tap the player makes on a local reminder, each tap once. The tap is
   * taken when `fn` subscribes (the tap that launched the app), when the player taps while the
   * app runs, and when the app comes back from the background. Every listener subscribed at
   * that moment gets the tap; one that throws is logged and does not stop the others. A tap taken
   * just as the last listener left is kept for the next listener (or `takeTap()`). May be
   * called before `app.start()`: the listener is kept and gets the cold-start tap once the app
   * starts. On web and desktop `fn` is never called. Synchronous, never throws.
   *
   * @param {(tap: TappedNotice) => void} fn - Called with each tapped reminder.
   * @returns {() => void} Unsubscribe; calling it again does nothing.
   * @example
   * ```ts
   * // Once, where the app is created: before or after `await app.start()`.
   * const off = app.notify.onTap(tap => {
   *   // tap: { id: "energy.full", data: { kind: "energy" } }
   *   openScreenFor(tap.id);
   * });
   * // When taps should no longer open screens:
   * off();
   * ```
   */
  onTap: (fn: (tap: TappedNotice) => void) => () => void;
};
