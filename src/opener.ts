/**
 * @file Subpath entry `@moku-labs/system/opener` — open-a-URL capability.
 * Import the plugin from here (not the root) so unused capabilities never enter
 * your bundle (D-011b).
 * @example
 * ```ts
 * import { createApp } from "@moku-labs/system";
 * import { openerPlugin } from "@moku-labs/system/opener";
 * const system = createApp({ plugins: [openerPlugin] });
 * ```
 */
/**
 * Opener plugin instance (Tauri opener plugin; window.open on the web) — compose it via `createApp({ plugins: [openerPlugin] })`.
 */
export { openerPlugin } from "./plugins/opener";
export type * as Opener from "./plugins/opener/types";
