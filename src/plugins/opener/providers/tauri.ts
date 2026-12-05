/**
 * @file opener Tauri provider — `@tauri-apps/plugin-opener` glue. The package is
 * reached ONLY via `await import("@tauri-apps/plugin-opener")` inside the factory body
 * (stays a live lazy import in dist).
 */
import type { LogApi } from "@moku-labs/common";
import type { SystemResult } from "../../runtime/result";
import { mapThrownToResult, ok } from "../../runtime/result";
import { urlScheme } from "./scheme";
import type { OpenerProvider } from "./types";

const PROVIDER = "tauri";

/**
 * Convert a thrown/rejected value into an Error for ctx.log.error's typed `error` param.
 *
 * @param {unknown} thrown - Whatever was thrown or rejected.
 * @returns {Error} The thrown value as an Error, wrapping non-Error throws.
 * @example
 * ```ts
 * catch (error) { log.error("opener:tauri-open-failed", { scheme: "https" }, toError(error)); }
 * ```
 */
function toError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

/**
 * Create the Tauri opener provider. Factory-time throws propagate (folded to
 * "unavailable" by startResolution); method-time throws map to "error".
 *
 * @param {LogApi} log - ctx.log for error reporting (MC2).
 * @returns {Promise<OpenerProvider>} The Tauri-backed opener provider.
 * @example
 * ```ts
 * const provider = await createTauriOpenerProvider(log);
 * ```
 */
export async function createTauriOpenerProvider(log: LogApi): Promise<OpenerProvider> {
  const { openUrl } = await import("@tauri-apps/plugin-opener");

  return {
    /**
     * Open a URL via the native opener plugin.
     *
     * @param {string} url - The URL to open.
     * @returns {Promise<SystemResult<void>>} ok when opened, else the mapped failure.
     * @example
     * ```ts
     * const r = await provider.open("https://example.com");
     * ```
     */
    open: async (url: string): Promise<SystemResult<void>> => {
      try {
        await openUrl(url);
        return ok(undefined, PROVIDER);
      } catch (error) {
        // Only the scheme — a mailto body or a query string is user data and never
        // belongs in a log sink.
        log.error("opener:tauri-open-failed", { scheme: urlScheme(url) }, toError(error));
        return mapThrownToResult(PROVIDER, error);
      }
    },

    /**
     * Teardown — no-op; there is no OS artifact to release for the opener provider.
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
