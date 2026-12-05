/**
 * @file opener plugin — state factory. The resolution slot starts empty; onStart
 * populates it synchronously via startResolution (spec/05 §State).
 */
import type { OpenerState } from "./types";

/**
 * Creates the initial opener state: an empty resolution slot (provider: null) that
 * onStart populates via startResolution.
 *
 * @returns {OpenerState} The initial state with no resolved provider yet.
 * @example
 * ```ts
 * const state = createOpenerState(); // { provider: null }
 * ```
 */
export function createOpenerState(): OpenerState {
  // eslint-disable-next-line unicorn/no-null -- ResolutionState.provider is null until onStart (seam contract)
  return { provider: null };
}
