import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebNotifyProvider } from "../../providers/web";
import type { LocalNotice } from "../../types";
import { createMockLog } from "./test-helpers";

const NOTICE: LocalNotice = { id: "energy.full", title: "Energy is full", at: Date.now() + 60_000 };
const UNSUPPORTED = { ok: false, provider: "web", reason: "unsupported" };

/** A `Notification` stand-in whose static `permission` is the given browser value. */
function createFakeNotificationCtor(permission: "default" | "denied" | "granted") {
  return Object.assign(vi.fn(), {
    permission,
    requestPermission: vi.fn(async () => permission)
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("web provider: local notifications", () => {
  it.each([
    ["granted", "granted"],
    ["denied", "denied"],
    ["default", "ask"]
  ] as const)("permission maps Notification.permission '%s' to '%s' — 'default' is 'not asked yet', not a refusal", async (browser, expected) => {
    vi.stubGlobal("Notification", createFakeNotificationCtor(browser));
    const provider = await createWebNotifyProvider(createMockLog());

    const result = await provider.permission();

    expect(result).toEqual({ ok: true, value: expected, provider: "web" });
  });

  it("permission never prompts", async () => {
    const ctor = createFakeNotificationCtor("default");
    vi.stubGlobal("Notification", ctor);
    const provider = await createWebNotifyProvider(createMockLog());

    await provider.permission();

    expect(ctor.requestPermission).not.toHaveBeenCalled();
  });

  it("schedule, cancel and pending are 'unsupported' — a game branches on that, not on field errors", async () => {
    vi.stubGlobal("Notification", createFakeNotificationCtor("granted"));
    const provider = await createWebNotifyProvider(createMockLog());

    const explained = { ...UNSUPPORTED, message: "scheduling is mobile-only" };

    expect(await provider.schedule(NOTICE)).toEqual(explained);
    expect(await provider.schedule({ ...NOTICE, id: "" })).toEqual(explained);
    expect(await provider.cancel(["energy.full"])).toEqual(explained);
    expect(await provider.cancel()).toEqual(explained);
    expect(await provider.pending()).toEqual(explained);
  });

  it("without a Notification global the stand-in answers 'unsupported' for the new methods too", async () => {
    vi.stubGlobal("Notification", undefined);
    const provider = await createWebNotifyProvider(createMockLog());

    expect(await provider.permission()).toEqual(UNSUPPORTED);
    expect(await provider.schedule(NOTICE)).toEqual(UNSUPPORTED);
    expect(await provider.cancel()).toEqual(UNSUPPORTED);
    expect(await provider.pending()).toEqual(UNSUPPORTED);
  });
});
