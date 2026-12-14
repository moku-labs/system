import { describe, expect, it } from "vitest";

import { createNotifyState } from "../../state";

describe("createNotifyState", () => {
  it("returns a resolution slot with no provider yet and an empty tap hub", () => {
    const state = createNotifyState();

    expect(state.provider).toBeNull();
    expect(state.taps.listeners.size).toBe(0);
    expect(state.taps.stop).toBeUndefined();
  });

  it("gives every app its own tap hub, so one app's listeners never hear another's taps", () => {
    const first = createNotifyState();
    const second = createNotifyState();

    first.taps.listeners.add(() => undefined);

    expect(second.taps.listeners.size).toBe(0);
  });
});
