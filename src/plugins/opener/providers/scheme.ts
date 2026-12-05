/**
 * @file opener providers — URL scheme helper. The scheme comes from the same URL parser the
 * browser uses, so logs and the web allowlist agree on inputs the parser normalises (leading
 * spaces, tabs, newlines, control characters). Logs name the scheme and never the URL: a
 * mailto body or a query string carries user data.
 */

/**
 * Read the scheme of a URL as the URL parser sees it, lowercased and without the colon;
 * "unknown" when the text does not parse.
 *
 * @param {string} url - The URL text.
 * @returns {string} The lowercased scheme, or "unknown".
 * @example
 * ```ts
 * urlScheme("MAILTO:a@b.c?body=secret"); // "mailto"
 * ```
 */
export function urlScheme(url: string): string {
  try {
    return new URL(url).protocol.slice(0, -1).toLowerCase();
  } catch {
    return "unknown";
  }
}
