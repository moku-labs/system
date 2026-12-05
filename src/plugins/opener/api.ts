/**
 * @file opener plugin — API factory. The method awaits the resolution slot and
 * returns SystemResult.
 */
import { awaitProvider } from "../runtime/provider";
import type { SystemResult } from "../runtime/result";
import type { OpenerApi, OpenerContext } from "./types";

/**
 * Creates the opener API surface mounted at app.opener.
 *
 * @param {OpenerContext} ctx - Opener domain context (state + runtime + log).
 * @returns {OpenerApi} The opener API surface.
 * @example
 * ```ts
 * const api = createOpenerApi(ctx);
 * ```
 */
export function createOpenerApi(ctx: OpenerContext): OpenerApi {
  return {
    /**
     * Open a URL in the system handler.
     *
     * @param {string} url - The URL to open (https, mailto, …).
     * @returns {Promise<SystemResult<void>>} ok when the open call went through.
     * @example
     * ```ts
     * const r = await api.open("https://example.com");
     * ```
     */
    open: async (url: string): Promise<SystemResult<void>> => {
      const resolved = await awaitProvider(ctx.state, ctx.runtime.kind);
      if (!resolved.ok) {
        return resolved.failure;
      }
      return resolved.provider.open(url);
    }
  };
}
