import { describe, expect, it } from "vitest";
import { numericId } from "../../providers/ids";

describe("numericId", () => {
  it("is deterministic and keeps known FNV-1a values — a drifting id would orphan reminders scheduled by an earlier launch", () => {
    // 32-bit FNV-1a of "a" is 0xe40c292c; masked to 31 bits it is 0x640c292c.
    expect(numericId("a")).toBe(0x64_0c_29_2c);
    expect(numericId("energy.full")).toBe(numericId("energy.full"));
  });

  it("separates sibling keys — a collision would make one reminder replace the other", () => {
    expect(numericId("energy.full")).not.toBe(numericId("energy.half"));
  });

  it("stays inside 1..0x7fffffff for many inputs — a larger value overflows the Android Int", () => {
    for (let index = 0; index < 2000; index += 1) {
      const n = numericId(`reminder.${index}.ключ.🔔`);
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(0x7f_ff_ff_ff);
    }
  });

  it("hashes UTF-16 code units, so a non-ASCII id differs from its neighbours", () => {
    expect(numericId("é")).not.toBe(numericId("e"));
    expect(numericId("🔔")).not.toBe(numericId("🔕"));
  });
});
