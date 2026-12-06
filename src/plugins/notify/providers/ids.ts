/**
 * @file notify providers — the numeric notification id. The OS plugin wants a 32-bit
 * integer (Android keeps it in an `Int`), the game wants a readable string key.
 */

const FNV_OFFSET_BASIS = 0x81_1c_9d_c5;
const FNV_PRIME = 0x01_00_01_93;
const MAX_ID = 0x7f_ff_ff_ff;

/**
 * Map the game's string id to the plugin's numeric id: FNV-1a 32-bit over the UTF-16 code
 * units, masked to 31 bits (a positive Android `Int`); a result of `0` becomes `1`.
 * Deterministic across launches and platforms, so a reminder scheduled in an earlier launch
 * is found again by the same id. Two different ids can collide (about 1 in 2 billion per
 * pair); that is documented in the README, not handled.
 *
 * @param {string} id - The game's notification key, e.g. "energy.full".
 * @returns {number} An integer in `1..0x7fffffff`.
 * @example
 * ```ts
 * numericId("energy.full") === numericId("energy.full"); // true, in every launch
 * numericId("energy.full") === numericId("energy.half"); // false
 * ```
 */
export function numericId(id: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < id.length; index += 1) {
    // eslint-disable-next-line unicorn/prefer-code-point -- the id is hashed over UTF-16 code units on purpose (stable spec'd value)
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return Math.max(1, hash & MAX_ID);
}
