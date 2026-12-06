import type { ExpectChain, LogApi, LogEntry } from "@moku-labs/common";
import { vi } from "vitest";
import type { SystemResult } from "../../../runtime/result";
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
