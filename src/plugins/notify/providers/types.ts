/**
 * @file notify providers — structural provider interface. Both providers satisfy this
 * shape; no `@tauri-apps` types appear here.
 */
import type { SystemResult } from "../../runtime/result";
import type {
  LocalNotice,
  NotifyOptions,
  NotifyPermission,
  PendingNotice,
  TappedNotice
} from "../types";

/** Method names consumed by unsupportedProvider() for absence branches. */
export const NOTIFY_METHODS = [
  "isPermissionGranted",
  "requestPermission",
  "show",
  "permission",
  "schedule",
  "cancel",
  "pending",
  "takeTap"
] as const;

/**
 * Structural notify provider contract (satisfies CapabilityProvider via dispose).
 *
 * Method-shorthand syntax (not arrow-property syntax) is deliberate: TypeScript
 * checks method-shorthand members bivariantly, which is what lets the shared
 * `unsupportedProvider("web", NOTIFY_METHODS)` stand-in (typed
 * `Record<M, (...args: never[]) => Promise<SystemErr>>`) satisfy this interface —
 * arrow-property members are checked contravariantly and would reject it.
 *
 * @example
 * ```ts
 * const provider: NotifyProvider = await createWebNotifyProvider(log);
 * ```
 */
export type NotifyProvider = {
  /** Whether notification permission is currently granted. */
  isPermissionGranted(): Promise<SystemResult<boolean>>;
  /** Prompt the user for notification permission. */
  requestPermission(): Promise<SystemResult<boolean>>;
  /** Show a notification (never auto-prompts). */
  show(options: NotifyOptions): Promise<SystemResult<void>>;
  /** Read the permission as granted / denied / ask (never prompts). */
  permission(): Promise<SystemResult<NotifyPermission>>;
  /** Schedule a local reminder (Tauri mobile only). */
  schedule(notice: LocalNotice): Promise<SystemResult<void>>;
  /** Cancel the given reminders, or every pending one when `ids` is omitted (Tauri mobile only). */
  cancel(ids?: readonly string[]): Promise<SystemResult<void>>;
  /** List the reminders this app scheduled that still wait (Tauri mobile only). */
  pending(): Promise<SystemResult<readonly PendingNotice[]>>;
  /** Take the tap the player made on a local reminder, once; ok(null) when there is none (Tauri mobile only). */
  takeTap(): Promise<SystemResult<TappedNotice | null>>;
  /**
   * Call `wake` at every moment a tap may be waiting (the tap event, back from the
   * background). Resolves with the stop. Optional: a provider without it never watches (web).
   */
  watchTaps?(wake: () => void): Promise<() => void>;
  /** Teardown: releases every tap watch still open (required by CapabilityProvider — F3). */
  dispose(): Promise<void>;
};
