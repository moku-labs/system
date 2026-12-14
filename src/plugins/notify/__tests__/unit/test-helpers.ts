import type { ExpectChain, LogApi, LogEntry } from "@moku-labs/common";
import { vi } from "vitest";
import type { JsonValue, SystemResult } from "../../../runtime/result";
import type { NOTIFY_METHODS, NotifyProvider } from "../../providers/types";

/**
 * Minimal LogApi test double. Only `error` is exercised by the provider tests; the
 * remaining members are typed stubs so the mock structurally satisfies LogApi without
 * casts (R7/R9 — no `as any`, no lazy `unknown`).
 */
export function createMockLog(): LogApi {
  return {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    trace: (): readonly LogEntry[] => [],
    expect: (): ExpectChain => {
      throw new Error("ExpectChain is not mocked — these tests do not use log.expect()");
    },
    addSink: vi.fn(),
    reset: vi.fn(),
    clearSinks: vi.fn()
  };
}

/** The `localStorage` surface the notify id table reads — a structural fake, no DOM lib. */
export type FakeStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

/**
 * In-memory `localStorage` stand-in. `data` is exposed so tests can seed a value (also a
 * damaged one) and read back what the id table persisted.
 *
 * @param {Record<string, string>} [seed] - Initial key/value pairs.
 * @returns {{ storage: FakeStorage; data: Map<string, string> }} The fake and its backing map.
 */
export function createFakeStorage(seed: Record<string, string> = {}): {
  storage: FakeStorage;
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(seed));
  const storage: FakeStorage = {
    // eslint-disable-next-line unicorn/no-null -- the DOM Storage contract answers null for a missing key
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: key => {
      data.delete(key);
    }
  };
  return { storage, data };
}

/** The two values the tests put in `document.visibilityState`. */
export type TestVisibility = "visible" | "hidden";

/**
 * Fake `document`: only what the tap watch reads, plus test controls. Listeners live in a
 * Set, so adding the same listener twice keeps one, as the DOM does.
 */
export type FakeDocument = {
  visibilityState: TestVisibility;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  /** Set the state, then fire `visibilitychange`, as a webview does on the way to or from the background. */
  setVisibility: (state: TestVisibility) => void;
  /** How many `visibilitychange` listeners are attached right now. */
  listenerCount: () => number;
};

/**
 * Build a fake document in the given visibility state (default: visible).
 *
 * @param {TestVisibility} [initial] - The starting `visibilityState`.
 * @returns {FakeDocument} The fake and its controls.
 */
export function createFakeDocument(initial: TestVisibility = "visible"): FakeDocument {
  const listeners = new Set<() => void>();

  const fake: FakeDocument = {
    visibilityState: initial,
    addEventListener: vi.fn((type: string, listener: () => void) => {
      if (type === "visibilitychange") {
        listeners.add(listener);
      }
    }),
    removeEventListener: vi.fn((type: string, listener: () => void) => {
      if (type === "visibilitychange") {
        listeners.delete(listener);
      }
    }),
    setVisibility: (state: TestVisibility) => {
      fake.visibilityState = state;
      for (const listener of listeners) {
        listener();
      }
    },
    listenerCount: () => listeners.size
  };

  return fake;
}

/** A tap as native `take_tap` holds it (the shape of an `actionPerformed` event). */
export type HeldTap = {
  actionId: string;
  notification: { id: number; extra?: { mokuId?: string; data?: JsonValue } };
};

/**
 * Build the tap native holds after the player tapped a reminder.
 *
 * @param {number} n - The numeric notification id.
 * @param {HeldTap["notification"]["extra"]} [extra] - The `extra` the reminder was sent with.
 * @returns {HeldTap} The held tap.
 */
export function heldTap(n: number, extra?: HeldTap["notification"]["extra"]): HeldTap {
  return {
    actionId: "tap",
    notification: extra === undefined ? { id: n } : { id: n, extra }
  };
}

/** Let every pending promise chain run (a macrotask runs after the microtask queue drains). */
export async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Call any provider method by name with a minimal valid argument, so a loop over
 * NOTIFY_METHODS stays type-correct as methods that take arguments are added.
 *
 * @param {NotifyProvider} provider - The provider under test.
 * @param {(typeof NOTIFY_METHODS)[number]} method - The method name.
 * @returns {Promise<SystemResult<unknown>>} The method's result.
 */
export function invokeWithDefaults(
  provider: NotifyProvider,
  method: (typeof NOTIFY_METHODS)[number]
): Promise<SystemResult<unknown>> {
  switch (method) {
    case "show": {
      return provider.show({ title: "t" });
    }
    case "schedule": {
      return provider.schedule({ id: "a", title: "t", at: Date.now() + 60_000 });
    }
    case "cancel": {
      return provider.cancel();
    }
    default: {
      return provider[method]();
    }
  }
}
