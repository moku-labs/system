/**
 * @file opener providers — URL scheme helper. Logs name the scheme and never the URL: a
 * mailto body or a query string carries user data.
 */

const SCHEME_PATTERN = /^([a-z][\d+.a-z-]*):/i;

/**
 * Read the scheme of a URL, lowercased; "unknown" when the text has none.
 *
 * @param {string} url - The URL text.
 * @returns {string} The lowercased scheme, or "unknown".
 * @example
 * ```ts
 * urlScheme("MAILTO:a@b.c?body=secret"); // "mailto"
 * ```
 */
export function urlScheme(url: string): string {
  return SCHEME_PATTERN.exec(url)?.[1]?.toLowerCase() ?? "unknown";
}
