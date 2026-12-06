/**
 * @file notify providers — pure helpers for local notices: field validation and the
 * plugin's pending date. Kept apart from tauri.ts so the provider stays glue.
 */
import type { LocalNotice, NotifyPermission } from "../types";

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
