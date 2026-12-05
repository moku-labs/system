/**
 * @file opener web provider — window.open. Feature-probed at factory time; no browser
 * globals at module scope (SSR-safe).
 */
import type { LogApi } from "@moku-labs/common";
import type { SystemResult } from "../../runtime/result";
import { err, mapThrownToResult, ok, unsupportedProvider } from "../../runtime/result";
import { urlScheme } from "./scheme";
import type { OpenerProvider } from "./types";
import { OPENER_METHODS } from "./types";

const PROVIDER = "web";

/** The only schemes handed to window.open (the Tauri default-urls scope); everything else is refused. */
const ALLOWED_SCHEMES: ReadonlySet<string> = new Set(["http", "https", "mailto", "tel"]);

/**
 * Structural shape of the `window` surface this provider uses. This isomorphic package's
 * toolchain compiles without the DOM lib, so the local type stands in for `Window`.
 */
type OpenerWindow = {
  open: (url: string, target?: string, features?: string) => unknown;
};

/**
 * Read `window` through the local structural type; undefined when `window` is absent (SSR)
 * or has no `open`.
 *
 * @returns {OpenerWindow | undefined} The window when it can open URLs, else undefined.
 * @example
 * ```ts
 * const win = readOpenerWindow();
 * ```
 */
function readOpenerWindow(): OpenerWindow | undefined {
  const win = (globalThis as unknown as { window?: Partial<OpenerWindow> }).window;
  return typeof win?.open === "function" ? (win as OpenerWindow) : undefined;
}

/**
 * Name a thrown value for the log: its error name, or "Error". Never the message — it can quote the URL.
 *
 * @param {unknown} thrown - Whatever was thrown or rejected.
 * @returns {string} The error name.
 * @example
 * ```ts
 * errorName(new SyntaxError("x")); // "SyntaxError"
 * ```
 */
function errorName(thrown: unknown): string {
  return thrown instanceof Error ? thrown.name : "Error";
}

/**
 * Create the web opener provider. A missing `window.open` yields the unsupported branch
 * (OPENER_METHODS via unsupportedProvider).
 *
 * `mailto:` opens in place (`_self`): a new tab for a mail client link leaves a blank tab
 * behind. Everything else opens in a new tab with `noopener,noreferrer`. The spec makes
 * `window.open` return null under `noopener` (and a `_self` open has no new window), so a
 * null return is still success — only a throw is a failure.
 *
 * @param {LogApi} log - ctx.log for error reporting (MC2).
 * @returns {Promise<OpenerProvider>} The window.open-backed provider.
 * @example
 * ```ts
 * const provider = await createWebOpenerProvider(log);
 * ```
 */
export async function createWebOpenerProvider(log: LogApi): Promise<OpenerProvider> {
  const win = readOpenerWindow();
  if (!win) {
    return unsupportedProvider(PROVIDER, OPENER_METHODS);
  }

  return {
    /**
     * Open a URL via window.open(); only http:, https:, mailto: and tel: are allowed; any other or unparseable URL is refused.
     *
     * @param {string} url - The URL to open.
     * @returns {Promise<SystemResult<void>>} ok unless the scheme is not allowed or window.open throws.
     * @example
     * ```ts
     * const r = await provider.open("https://example.com");
     * ```
     */
    open: (url: string): Promise<SystemResult<void>> => {
      const scheme = urlScheme(url);
      if (!ALLOWED_SCHEMES.has(scheme)) {
        // Only the scheme — never the URL.
        log.warn("opener:web-open-refused", { scheme });
        return Promise.resolve(err(PROVIDER, "error"));
      }
      try {
        if (scheme === "mailto") {
          win.open(url, "_self");
        } else {
          win.open(url, "_blank", "noopener,noreferrer");
        }
        return Promise.resolve(ok(undefined, PROVIDER));
      } catch (error) {
        // Only the scheme and error name — never the URL or the message (both can quote it).
        log.error("opener:web-open-failed", { scheme, name: errorName(error) });
        return Promise.resolve(mapThrownToResult(PROVIDER, error));
      }
    },

    /**
     * Teardown — no-op; there is no OS artifact to release for the web provider.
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
