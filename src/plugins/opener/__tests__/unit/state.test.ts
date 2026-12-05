import { describe, expect, it } from "vitest";

import { createOpenerState } from "../../state";

describe("createOpenerState", () => {
  it("returns an empty resolution slot", () => {
    const state = createOpenerState();

    // eslint-disable-next-line unicorn/no-null -- asserting the seam contract's null sentinel
    expect(state).toEqual({ provider: null });
  });
});
