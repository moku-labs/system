/**
 * @file opener providers — structural provider interface. Both providers satisfy
 * this shape; no `@tauri-apps` types appear here.
 */
import type { SystemResult } from "../../runtime/result";

/** Method names consumed by unsupportedProvider() for absence branches. */
export const OPENER_METHODS = ["open"] as const;

/**
 * Structural opener provider contract (satisfies CapabilityProvider via dispose).
 *
 * Method-shorthand syntax (not arrow-property syntax) is deliberate: TypeScript
 * checks method-shorthand members bivariantly, which is what lets the shared
 * `unsupportedProvider("web", OPENER_METHODS)` stand-in (typed
 * `Record<M, (...args: never[]) => Promise<SystemErr>>`) satisfy this interface —
 * arrow-property members are checked contravariantly and would reject it.
 *
 * @example
 * ```ts
 * const provider: OpenerProvider = await createWebOpenerProvider(log);
 * ```
 */
export type OpenerProvider = {
  /** Open a URL in the system handler. */
  open(url: string): Promise<SystemResult<void>>;
  /** Teardown (no-op for opener; required by CapabilityProvider — F3). */
  dispose(): Promise<void>;
};
