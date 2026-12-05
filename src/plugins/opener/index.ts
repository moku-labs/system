/**
 * Complex tier — opener: open a URL in the system handler (Tauri opener plugin / `window.open`
 * on the web). Provider-resolved; a throw becomes a typed result, never an escape.
 *
 * @see README.md
 */
import { createPlugin } from "../../config";
import { startResolution, stopResolution } from "../runtime/provider";
import { createOpenerApi } from "./api";
import { loadOpenerProvider } from "./providers/index";
import { createOpenerState } from "./state";

const PLUGIN_NAME = "opener";

/**
 * Opener capability plugin — open a URL (https, mailto, …) behind the Tauri/web provider seam.
 * Imported from `@moku-labs/system/opener` and composed via `createApp({ plugins })`.
 *
 * @see README.md
 */
export const openerPlugin = createPlugin(PLUGIN_NAME, {
  createState: createOpenerState,
  api: createOpenerApi,
  /**
   * Start provider resolution — fire-and-forget, so a slow or failing `@tauri-apps/*`
   * load never blocks `app.start()`; the failure folds into the next call's result.
   *
   * @param {object} ctx - Plugin context; carries the detected runtime and the state slot.
   * @example
   * ```ts
   * await app.start(); // opener provider resolution begins here
   * ```
   */
  onStart: ctx => {
    startResolution(ctx.runtime.kind, ctx, loadOpenerProvider(ctx));
  },
  /**
   * Await the in-flight resolution, then dispose the provider — the resource `onStart` opened.
   *
   * @param {object} ctx - Plugin context carrying the resolution slot.
   * @returns {Promise<void>} Resolves once the provider is disposed.
   * @example
   * ```ts
   * await app.stop(); // resolution awaited, provider disposed
   * ```
   */
  onStop: ctx => stopResolution(PLUGIN_NAME, ctx)
});
