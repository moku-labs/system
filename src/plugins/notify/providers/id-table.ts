/**
 * @file notify providers — the id table `numeric id → the game's string id`. The plugin's
 * pending() reports numeric ids only, so the string id has to be remembered at schedule
 * time. It lives in the webview's `localStorage` (survives restarts); when that is absent,
 * damaged or throwing, an in-memory copy serves this session — never an exception.
 */

const STORAGE_KEY = "moku-notify-ids";

/** The slice of `localStorage` this module uses (no DOM lib in this project's tsconfig). */
type StorageLike = {
  getItem(key: string): string | null | undefined;
  setItem(key: string, value: string): void;
};

/** The id table: numeric id → string id. */
export type IdTable = {
  /** Record that numeric id `n` belongs to the game's `id` (after a successful hand-off). */
  remember(n: number, id: string): void;
  /** Drop the entries of the given numeric ids. */
  forget(numbers: readonly number[]): void;
  /** Drop every entry. */
  clear(): void;
  /** The game's id for a numeric id, or undefined when this API never scheduled it. */
  lookup(n: number): string | undefined;
};

/**
 * Read `localStorage` without letting a SecurityError (sandboxed webview) escape.
 *
 * @returns {StorageLike | undefined} The storage, or undefined when absent or unreadable.
 * @example
 * ```ts
 * const storage = readStorage(); // undefined in SSR or a locked-down webview
 * ```
 */
function readStorage(): StorageLike | undefined {
  try {
    const scope = globalThis as { localStorage?: StorageLike };
    return scope.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Parse the stored JSON into a table; anything but an object of strings is rejected.
 *
 * @param {string} raw - The stored JSON text.
 * @returns {Map<string, string> | undefined} The table, or undefined when the text is damaged.
 * @example
 * ```ts
 * parseTable('{"42":"energy.full"}'); // Map { "42" => "energy.full" }
 * parseTable("{oops"); // undefined
 * ```
 */
function parseTable(raw: string): Map<string, string> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    const table = new Map<string, string>();
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== "string") {
        return undefined;
      }
      table.set(key, value);
    }
    return table;
  } catch {
    return undefined;
  }
}

/**
 * Create the id table over `localStorage` key `moku-notify-ids`. Every read goes to the
 * storage (so a second provider instance sees what the first wrote); the in-memory copy
 * is the fallback and always mirrors the last write.
 *
 * @returns {IdTable} The table.
 * @example
 * ```ts
 * const table = createIdTable();
 * table.remember(numericId("energy.full"), "energy.full");
 * table.lookup(numericId("energy.full")); // "energy.full"
 * ```
 */
export function createIdTable(): IdTable {
  let memory = new Map<string, string>();

  /**
   * Current table: the stored one when readable, otherwise the in-memory copy.
   *
   * @returns {Map<string, string>} A fresh copy the caller may mutate.
   * @example
   * ```ts
   * const table = load();
   * ```
   */
  function load(): Map<string, string> {
    try {
      const raw = readStorage()?.getItem(STORAGE_KEY);
      const stored = typeof raw === "string" ? parseTable(raw) : undefined;
      return new Map(stored ?? memory);
    } catch {
      return new Map(memory);
    }
  }

  /**
   * Keep the new table in memory and try to persist it.
   *
   * @param {Map<string, string>} table - The table after the change.
   * @example
   * ```ts
   * save(table);
   * ```
   */
  function save(table: Map<string, string>): void {
    memory = table;
    try {
      readStorage()?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(table)));
    } catch {
      // Quota or private mode: the in-memory copy still serves this session.
    }
  }

  return {
    /**
     * Record that numeric id `n` belongs to the game's `id`.
     *
     * @param {number} n - The numeric id handed to the plugin.
     * @param {string} id - The game's string id.
     * @example
     * ```ts
     * table.remember(numericId("energy.full"), "energy.full");
     * ```
     */
    remember: (n, id) => {
      const table = load();
      table.set(String(n), id);
      save(table);
    },
    /**
     * Drop the entries of the given numeric ids.
     *
     * @param {readonly number[]} numbers - The numeric ids to forget.
     * @example
     * ```ts
     * table.forget([numericId("energy.full")]);
     * ```
     */
    forget: numbers => {
      const table = load();
      for (const n of numbers) {
        table.delete(String(n));
      }
      save(table);
    },
    /**
     * Drop every entry.
     *
     * @example
     * ```ts
     * table.clear();
     * ```
     */
    clear: () => {
      save(new Map());
    },
    /**
     * The game's id for a numeric id.
     *
     * @param {number} n - The numeric id the plugin reported.
     * @returns {string | undefined} The string id, or undefined when unknown.
     * @example
     * ```ts
     * table.lookup(numericId("energy.full")); // "energy.full"
     * ```
     */
    lookup: n => load().get(String(n))
  };
}
