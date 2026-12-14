/**
 * @file notify providers — pure helpers for local notices: field validation, the
 * plugin's pending date and the tap native holds. Kept apart from tauri.ts so the provider
 * stays glue.
 */
import type { JsonValue } from "../../runtime/result";
import type { LocalNotice, NotifyPermission, TappedNotice } from "../types";

/** What the plugin's `isPermissionGranted` really answers: mobile gives null for "not asked yet". */
export type PermissionAnswer = boolean | null | undefined;

/** A pending date as it arrives over IPC: a Date, an ISO string, or a number. */
export type PendingDate = Date | string | number | undefined;

/**
 * Name the first invalid field of a notice, or undefined when it is valid.
 *
 * @param {LocalNotice} notice - The notice to check.
 * @param {number} now - `Date.now()` at the time of the call.
 * @returns {string | undefined} A message naming the field, or undefined when valid.
 * @example
 * ```ts
 * validateNotice({ id: "", title: "t", at: 1 }, Date.now()); // "id must be a non-empty string"
 * ```
 */
export function validateNotice(notice: LocalNotice, now: number): string | undefined {
  if (notice.id === "") {
    return "id must be a non-empty string";
  }
  if (notice.title === "") {
    return "title must be a non-empty string";
  }
  if (!Number.isFinite(notice.at)) {
    return "at must be a finite epoch-ms number";
  }
  if (notice.at <= now) {
    return "at must be later than Date.now()";
  }
  return undefined;
}

/**
 * Map the plugin's raw permission answer to the public tri-state.
 *
 * @param {PermissionAnswer} answer - `true`, `false`, or null/undefined for "not asked yet".
 * @returns {NotifyPermission} `"granted"`, `"denied"` or `"ask"`.
 * @example
 * ```ts
 * toPermission(null); // "ask"
 * ```
 */
export function toPermission(answer: PermissionAnswer): NotifyPermission {
  if (answer === true) {
    return "granted";
  }
  return answer === false ? "denied" : "ask";
}

/**
 * Parse a pending notification's date to epoch ms.
 *
 * @param {PendingDate} date - A Date, an ISO string, a number, or nothing.
 * @returns {number | undefined} Epoch ms, or undefined when missing or unparsable.
 * @example
 * ```ts
 * parsePendingDate("2026-01-01T00:00:00.000Z"); // 1767225600000
 * parsePendingDate("soon"); // undefined
 * ```
 */
export function parsePendingDate(date: PendingDate): number | undefined {
  if (date === undefined) {
    return undefined;
  }
  const ms = date instanceof Date ? date.getTime() : new Date(date).getTime();
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * The tap native `take_tap` holds: the shape of the plugin's `actionPerformed` event, read
 * structurally. `extra` is what `schedule()` sent; `mokuId` is checked at runtime because the
 * value crossed IPC.
 */
export type RawTap = {
  notification?: {
    id?: number;
    // `unknown` on purpose: the raw IPC payload is not trusted; parseTap narrows it to a string.
    extra?: { mokuId?: unknown; data?: JsonValue } | null;
  };
};

/**
 * Read the game's tap out of the tap native held. The id is `extra.mokuId` when that is a
 * non-empty string, otherwise the id table's name for the numeric id.
 *
 * @param {RawTap} raw - The held tap.
 * @param {(n: number) => string | undefined} lookup - The id table's lookup.
 * @returns {TappedNotice | undefined} The tap, or undefined when its reminder is not ours.
 * @example
 * ```ts
 * parseTap({ notification: { id: 42, extra: { mokuId: "energy.full", data: { kind: "energy" } } } }, () => undefined);
 * // { id: "energy.full", data: { kind: "energy" } }
 * parseTap({ notification: { id: 7 } }, () => undefined); // undefined
 * ```
 */
export function parseTap(
  raw: RawTap,
  lookup: (n: number) => string | undefined
): TappedNotice | undefined {
  const extra = raw.notification?.extra ?? undefined;
  const data = extra?.data;

  const mokuId = extra?.mokuId;
  if (typeof mokuId === "string" && mokuId !== "") {
    return { id: mokuId, data };
  }

  const n = raw.notification?.id;
  const id = n === undefined ? undefined : lookup(n);
  return id === undefined ? undefined : { id, data };
}
