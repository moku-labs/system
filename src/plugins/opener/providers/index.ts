/**
 * @file opener providers — resolver. Selection branches once on ctx.runtime.kind
 * inside the returned load closure (D-012); construction is delegated to ./tauri and
 * ./web. Only ./web is statically imported: ./tauri is reached through a dynamic
 * `import()`, so the `@tauri-apps/plugin-opener` specifier stays in a
 * code-split chunk a pure-web bundle never has to resolve.
 */
import { requirePeer } from "../../runtime/provider";
import type { OpenerContext } from "../types";
import type { OpenerProvider } from "./types";
import { createWebOpenerProvider } from "./web";

/**
 * Build the load closure passed to startResolution. kind "tauri" → Tauri opener
 * provider; otherwise → window.open provider.
 *
 * @param {OpenerContext} ctx - Opener domain context (runtime + log).
 * @returns {() => Promise<OpenerProvider>} The load closure for the selected provider.
 * @example
 * ```ts
 * startResolution(ctx.runtime.kind, ctx, loadOpenerProvider(ctx));
 * ```
 */
export function loadOpenerProvider(ctx: OpenerContext): () => Promise<OpenerProvider> {
  if (ctx.runtime.kind === "tauri") {
    return requirePeer("opener", "@tauri-apps/plugin-opener", async () => {
      const { createTauriOpenerProvider } = await import("./tauri");
      return createTauriOpenerProvider(ctx.log);
    });
  }
  return () => createWebOpenerProvider(ctx.log);
}
