import { afterEach, describe, expect, it, vi } from "vitest";
import { createIdTable } from "../../providers/id-table";
import { createFakeStorage } from "./test-helpers";

const KEY = "moku-notify-ids";

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, "localStorage");
});

describe("createIdTable", () => {
  it("persists entries as a JSON object keyed by the number, under moku-notify-ids", () => {
    const { storage, data } = createFakeStorage();
    vi.stubGlobal("localStorage", storage);

    createIdTable().remember(42, "energy.full");

    expect(JSON.parse(data.get(KEY) ?? "")).toEqual({ "42": "energy.full" });
  });

  it.each([
    ["an array", "[1,2]"],
    ["a null", "null"],
    ["a non-string value", '{"1":5}'],
    ["not JSON", "{oops"]
  ])("ignores a stored value that is %s instead of crashing or trusting it", (_name, stored) => {
    const { storage } = createFakeStorage({ [KEY]: stored });
    vi.stubGlobal("localStorage", storage);
    const table = createIdTable();

    expect(table.lookup(1)).toBeUndefined();
    table.remember(7, "a");

    expect(table.lookup(7)).toBe("a");
    expect(table.lookup(1)).toBeUndefined();
  });

  it("falls back to memory when getItem and setItem throw (private mode, quota)", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      }
    });
    const table = createIdTable();

    table.remember(7, "a");
    table.remember(8, "b");
    table.forget([7]);

    expect(table.lookup(7)).toBeUndefined();
    expect(table.lookup(8)).toBe("b");
  });

  it("falls back to memory when merely reading the localStorage global throws (SecurityError)", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("SecurityError");
      }
    });
    const table = createIdTable();

    table.remember(7, "a");

    expect(table.lookup(7)).toBe("a");
  });

  it("clear empties the table, in storage too", () => {
    const { storage } = createFakeStorage();
    vi.stubGlobal("localStorage", storage);
    const table = createIdTable();
    table.remember(7, "a");

    table.clear();

    expect(createIdTable().lookup(7)).toBeUndefined();
  });
});
