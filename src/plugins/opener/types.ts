/**
 * @file opener plugin — type definitions. Provider interface types are STRUCTURAL and
 * local (never re-export `@tauri-apps/*` types — .d.mts leakage guard).
 */

import type { LogApi } from "@moku-labs/common";
import type { PluginCtx } from "@moku-labs/core";
import type { Config } from "../../config";
import type { ResolutionState } from "../runtime/provider";
import type { SystemResult } from "../runtime/result";
import type { RuntimeApi } from "../runtime/types";
import type { OpenerProvider } from "./providers/types";

/**
 * Internal opener state — the resolution slot.
 *
 * @example
 * ```ts
 * { provider: null }
 * ```
 */
export type OpenerState = ResolutionState<OpenerProvider>;

/**
 * Internal domain context — global/runtime/log extensions (spec/15 §6; not part of the public contract).
 */
export type OpenerContext = PluginCtx<Record<string, never>, OpenerState> & {
  readonly global: Readonly<Config>;
  readonly runtime: RuntimeApi;
  readonly log: LogApi;
};

/**
 * Opener API. A throw from the platform never escapes — it arrives as `ok: false`. The log
 * names the URL scheme, never the URL (a mailto body carries user data).
 *
 * @example
 * ```ts
 * const r = await app.opener.open("https://example.com/docs");
 * if (!r.ok) showCopyLinkFallback();
 * ```
 */
export type OpenerApi = {
  /**
   * Open a URL in the system handler: the default browser or mail client on Tauri, a new tab
   * (`noopener,noreferrer`) or, for `mailto:`, the current window on the web.
   *
   * @param {string} url - The URL to open.
   * @returns {Promise<SystemResult<void>>} ok when the open call went through.
   */
  open: (url: string) => Promise<SystemResult<void>>;
};
