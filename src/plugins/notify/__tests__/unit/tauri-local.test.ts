import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockIsPermissionGranted,
  mockRequestPermission,
  mockSendNotification,
  mockCancel,
  mockCancelAll,
  mockPending,
  mockScheduleAt
} = vi.hoisted(() => ({
  mockIsPermissionGranted: vi.fn(),
  mockRequestPermission: vi.fn(),
  mockSendNotification: vi.fn(),
  mockCancel: vi.fn(),
  mockCancelAll: vi.fn(),
  mockPending: vi.fn(),
  mockScheduleAt: vi.fn()
}));

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: mockIsPermissionGranted,
  requestPermission: mockRequestPermission,
  sendNotification: mockSendNotification,
  cancel: mockCancel,
  cancelAll: mockCancelAll,
  pending: mockPending,
  Schedule: { at: mockScheduleAt }
}));

import { numericId } from "../../providers/ids";
import { createTauriNotifyProvider } from "../../providers/tauri";
import type { NotifyProvider } from "../../providers/types";
import type { LocalNotice } from "../../types";
import { createFakeStorage, createMockLog } from "./test-helpers";

const NOW = 1_800_000_000_000;
const STORAGE_KEY = "moku-notify-ids";

const notice = (overrides: Partial<LocalNotice> = {}): LocalNotice => ({
  id: "energy.full",
  title: "Energy is full",
  at: NOW + 3_600_000,
  ...overrides
});

/** A mobile provider over a fresh log; the common starting point of most tests. */
const mobileProvider = (log = createMockLog()): Promise<NotifyProvider> =>
  createTauriNotifyProvider(log, "ios");

/** A plugin `PendingNotification` for the game's id; `schedule.at.date` is a Date or the ISO string IPC delivers. */
const pendingEntry = (id: string, date?: Date | string) => ({
  id: numericId(id),
  schedule: date === undefined ? {} : { at: { date } }
});

/** Every plugin function a scheduling call may touch. */
const pluginCalls = () => [
  mockIsPermissionGranted,
  mockRequestPermission,
  mockSendNotification,
  mockCancel,
  mockCancelAll,
  mockPending,
  mockScheduleAt
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mockIsPermissionGranted.mockReset().mockResolvedValue(true);
  mockRequestPermission.mockReset().mockResolvedValue("granted");
  mockSendNotification.mockReset();
  mockCancel.mockReset().mockResolvedValue(undefined);
  mockCancelAll.mockReset().mockResolvedValue(undefined);
  mockPending.mockReset().mockResolvedValue([]);
  mockScheduleAt
    .mockReset()
    .mockImplementation((date: Date, repeating: boolean, allowWhileIdle: boolean) => ({
      at: { date, repeating, allowWhileIdle }
    }));
  vi.stubGlobal("window", { Notification: class {} });
  vi.stubGlobal("localStorage", createFakeStorage().storage);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("tauri permission()", () => {
  it.each([
    [true, "granted"],
    [false, "denied"],
    // Mobile answers Option<bool>: None (Prompt) reaches JS as null — the reason the method exists.
    // eslint-disable-next-line unicorn/no-null -- the plugin's raw answer for "not asked yet"
    [null, "ask"],
    [undefined, "ask"]
  ] as const)("maps the plugin answer %s to %s and never prompts", async (answer, expected) => {
    mockIsPermissionGranted.mockResolvedValue(answer);
    const provider = await mobileProvider();

    const result = await provider.permission();

    expect(result).toEqual({ ok: true, value: expected, provider: "tauri" });
    expect(mockRequestPermission).not.toHaveBeenCalled();
  });

  it("a granted answer fills the cache, so a later show makes no IPC read", async () => {
    const provider = await mobileProvider();

    await provider.permission();
    await provider.show({ title: "t" });

    expect(mockIsPermissionGranted).toHaveBeenCalledTimes(1);
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
  });

  it("a non-granted answer clears a granted cache, so a revoked permission is not served stale", async () => {
    const provider = await mobileProvider();
    await provider.permission();
    mockIsPermissionGranted.mockResolvedValue(false);

    await provider.permission();
    const shown = await provider.show({ title: "t" });

    expect(shown.ok).toBe(false);
    expect(mockSendNotification).not.toHaveBeenCalled();
  });

  it("a plugin throw maps to 'error' and is logged, never 'denied'", async () => {
    mockIsPermissionGranted.mockRejectedValue(new Error("ipc unavailable"));
    const log = createMockLog();
    const provider = await mobileProvider(log);

    const result = await provider.permission();

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "error",
      message: "ipc unavailable"
    });
    expect(log.error).toHaveBeenCalledWith(
      "notify:tauri-permission-failed",
      undefined,
      expect.any(Error)
    );
  });
});

describe("tauri isPermissionGranted()", () => {
  it("a not-asked-yet null answer is ok(false), never a null leaking into the boolean result", async () => {
    // eslint-disable-next-line unicorn/no-null -- the plugin's raw answer for "not asked yet"
    mockIsPermissionGranted.mockResolvedValue(null);
    const provider = await mobileProvider();

    const result = await provider.isPermissionGranted();

    expect(result).toEqual({ ok: true, value: false, provider: "tauri" });
  });
});

describe("tauri desktop: scheduling is mobile-only", () => {
  it.each([
    "macos",
    "windows",
    "linux",
    "unknown"
  ] as const)("schedule, cancel and pending on %s answer 'unsupported' with zero plugin calls — desktop would show the reminder at once", async platform => {
    const provider = await createTauriNotifyProvider(createMockLog(), platform);
    const expected = {
      ok: false,
      provider: "tauri",
      reason: "unsupported",
      message: "scheduling is mobile-only"
    };

    expect(await provider.schedule(notice())).toEqual(expected);
    expect(await provider.cancel(["energy.full"])).toEqual(expected);
    expect(await provider.cancel()).toEqual(expected);
    expect(await provider.pending()).toEqual(expected);
    for (const call of pluginCalls()) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it("a provider built without a platform is treated as desktop", async () => {
    const provider = await createTauriNotifyProvider(createMockLog());

    const result = await provider.schedule(notice());

    expect(result.ok ? undefined : result.reason).toBe("unsupported");
  });
});

describe("tauri schedule()", () => {
  describe("validation", () => {
    it.each([
      ["an empty id", { id: "" }, "id"],
      ["an empty title", { title: "" }, "title"],
      ["a NaN at", { at: Number.NaN }, "at"],
      ["an infinite at", { at: Number.POSITIVE_INFINITY }, "at"],
      ["an at in the past", { at: NOW - 1000 }, "at"],
      ["an at equal to now", { at: NOW }, "at"]
    ] as const)("%s → error naming the field, no plugin call, nothing logged", async (_name, patch, field) => {
      const log = createMockLog();
      const provider = await mobileProvider(log);

      const result = await provider.schedule(notice(patch));

      expect(result.ok).toBe(false);
      expect(result.ok ? undefined : result.reason).toBe("error");
      expect(result.ok ? undefined : result.message).toContain(field);
      for (const call of pluginCalls()) {
        expect(call).not.toHaveBeenCalled();
      }
      expect(log.error).not.toHaveBeenCalled();
    });

    it("an at one millisecond in the future is accepted — the boundary is strict, not a margin", async () => {
      const provider = await mobileProvider();

      const result = await provider.schedule(notice({ at: NOW + 1 }));

      expect(result).toEqual({ ok: true, value: undefined, provider: "tauri" });
    });
  });

  it("without permission answers 'denied' and calls neither sendNotification nor requestPermission nor cancel", async () => {
    mockIsPermissionGranted.mockResolvedValue(false);
    const provider = await mobileProvider();

    const result = await provider.schedule(notice());

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "denied",
      message: "notification permission not granted"
    });
    expect(mockSendNotification).not.toHaveBeenCalled();
    expect(mockRequestPermission).not.toHaveBeenCalled();
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it("a not-asked-yet answer (null) is also 'denied' for schedule, never a prompt", async () => {
    // eslint-disable-next-line unicorn/no-null -- the plugin's raw answer for "not asked yet"
    mockIsPermissionGranted.mockResolvedValue(null);
    const provider = await mobileProvider();

    const result = await provider.schedule(notice());

    expect(result.ok ? undefined : result.reason).toBe("denied");
    expect(mockRequestPermission).not.toHaveBeenCalled();
  });

  it("cancels the numeric id first, then sends it with Schedule.at(date, false, true) and extra.mokuId", async () => {
    const at = NOW + 7_200_000;
    const provider = await mobileProvider();

    const result = await provider.schedule(
      notice({ at, body: "Come back", data: { screen: "map" } })
    );

    const n = numericId("energy.full");
    expect(result).toEqual({ ok: true, value: undefined, provider: "tauri" });
    expect(mockCancel).toHaveBeenCalledWith([n]);
    expect(mockScheduleAt).toHaveBeenCalledWith(new Date(at), false, true);
    expect(mockSendNotification).toHaveBeenCalledWith({
      id: n,
      title: "Energy is full",
      body: "Come back",
      schedule: { at: { date: new Date(at), repeating: false, allowWhileIdle: true } },
      extra: { mokuId: "energy.full", data: { screen: "map" } }
    });
    // Replace-by-id holds on iOS and Android only when the old one is cancelled before the new send.
    expect(mockCancel.mock.invocationCallOrder[0]).toBeLessThan(
      mockSendNotification.mock.invocationCallOrder[0] ?? 0
    );
  });

  it("leaves out body and data when the notice has none", async () => {
    const provider = await mobileProvider();

    await provider.schedule(notice());

    const sent = mockSendNotification.mock.calls[0]?.[0];
    expect(sent).not.toHaveProperty("body");
    expect(sent.extra).toEqual({ mokuId: "energy.full" });
  });

  it("a missing window.Notification answers 'unavailable' before the earlier reminder is cancelled", async () => {
    vi.stubGlobal("window", {});
    const provider = await mobileProvider();

    const result = await provider.schedule(notice());

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "unavailable",
      message: "window.Notification is unavailable in this webview"
    });
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockSendNotification).not.toHaveBeenCalled();
  });

  it("with the real plugin's permission read (it dereferences window.Notification), an absent constructor is 'unavailable', not 'error', and cancels nothing", async () => {
    vi.stubGlobal("window", {});
    mockIsPermissionGranted.mockImplementation(async () => {
      const scope = globalThis as unknown as { window: { Notification: { permission: string } } };
      return scope.window.Notification.permission === "granted";
    });
    const provider = await mobileProvider();

    const result = await provider.schedule(notice());

    expect(result.ok ? undefined : result.reason).toBe("unavailable");
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockSendNotification).not.toHaveBeenCalled();
  });

  it("a sendNotification throw maps to 'error', is logged, and leaves no id-table entry", async () => {
    mockSendNotification.mockImplementation(() => {
      throw new Error("send failed");
    });
    const log = createMockLog();
    const { storage, data } = createFakeStorage();
    vi.stubGlobal("localStorage", storage);
    const provider = await mobileProvider(log);

    const result = await provider.schedule(notice());

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "error",
      message: "send failed"
    });
    expect(log.error).toHaveBeenCalledWith(
      "notify:tauri-schedule-failed",
      expect.anything(),
      expect.any(Error)
    );
    expect(data.has(STORAGE_KEY)).toBe(false);
  });

  it("a cancel throw maps to 'error' and nothing is sent", async () => {
    mockCancel.mockRejectedValue(new Error("cancel failed"));
    const provider = await mobileProvider();

    const result = await provider.schedule(notice());

    expect(result.ok ? undefined : result.reason).toBe("error");
    expect(mockSendNotification).not.toHaveBeenCalled();
  });

  it("an invalid or denied call writes no id-table entry", async () => {
    const { storage, data } = createFakeStorage();
    vi.stubGlobal("localStorage", storage);
    const provider = await mobileProvider();

    await provider.schedule(notice({ title: "" }));
    mockIsPermissionGranted.mockResolvedValue(false);
    await provider.schedule(notice());

    expect(data.has(STORAGE_KEY)).toBe(false);
  });
});

describe("tauri cancel()", () => {
  it("maps the game's ids to numeric ids for the plugin cancel", async () => {
    const provider = await mobileProvider();

    const result = await provider.cancel(["energy.full", "energy.half"]);

    expect(result).toEqual({ ok: true, value: undefined, provider: "tauri" });
    expect(mockCancel).toHaveBeenCalledWith([numericId("energy.full"), numericId("energy.half")]);
    expect(mockCancelAll).not.toHaveBeenCalled();
  });

  it("with no ids cancels every pending reminder through cancelAll", async () => {
    const provider = await mobileProvider();

    const result = await provider.cancel();

    expect(result).toEqual({ ok: true, value: undefined, provider: "tauri" });
    expect(mockCancelAll).toHaveBeenCalledTimes(1);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it("with an empty array is ok and calls nothing — [] must not wipe every reminder", async () => {
    const provider = await mobileProvider();

    const result = await provider.cancel([]);

    expect(result).toEqual({ ok: true, value: undefined, provider: "tauri" });
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockCancelAll).not.toHaveBeenCalled();
  });

  it.each([
    ["ids", (provider: NotifyProvider) => provider.cancel(["energy.full"])],
    ["no ids", (provider: NotifyProvider) => provider.cancel()]
  ] as const)("a plugin throw with %s maps to 'error', is logged, and keeps the id table", async (_name, invoke) => {
    mockPending.mockResolvedValue([pendingEntry("energy.full")]);
    const log = createMockLog();
    const provider = await mobileProvider(log);
    await provider.schedule(notice());
    mockCancel.mockRejectedValue(new Error("cancel failed"));
    mockCancelAll.mockRejectedValue(new Error("cancel failed"));

    const result = await invoke(provider);
    const waiting = await provider.pending();

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "error",
      message: "cancel failed"
    });
    expect(log.error).toHaveBeenCalledWith(
      "notify:tauri-cancel-failed",
      undefined,
      expect.any(Error)
    );
    // Still pending in the OS, so the table must still name it.
    expect(waiting.ok && waiting.value.map(entry => entry.id)).toEqual(["energy.full"]);
  });
});

describe("tauri pending() and the id table", () => {
  it("answers the game's string ids and at (ms) for the plugin's numeric ids, in the plugin's order", async () => {
    const provider = await mobileProvider();
    await provider.schedule(notice({ id: "energy.full" }));
    await provider.schedule(notice({ id: "daily.bonus" }));
    mockPending.mockResolvedValue([
      pendingEntry("daily.bonus", new Date(NOW + 5000)),
      pendingEntry("energy.full", new Date(NOW + 9000).toISOString())
    ]);

    const result = await provider.pending();

    expect(result).toEqual({
      ok: true,
      value: [
        { id: "daily.bonus", at: NOW + 5000 },
        { id: "energy.full", at: NOW + 9000 }
      ],
      provider: "tauri"
    });
  });

  it("reports at as undefined when the plugin gives no date or an unparsable one", async () => {
    const provider = await mobileProvider();
    await provider.schedule(notice({ id: "a" }));
    await provider.schedule(notice({ id: "b" }));
    mockPending.mockResolvedValue([pendingEntry("a"), pendingEntry("b", "not a date")]);

    const result = await provider.pending();

    expect(result.ok && result.value).toEqual([
      { id: "a", at: undefined },
      { id: "b", at: undefined }
    ]);
  });

  it("skips a pending entry that is not in the table — not scheduled through this API", async () => {
    const provider = await mobileProvider();
    await provider.schedule(notice({ id: "energy.full" }));
    mockPending.mockResolvedValue([
      pendingEntry("someone.elses", new Date(NOW + 1)),
      pendingEntry("energy.full", new Date(NOW + 2))
    ]);

    const result = await provider.pending();

    expect(result.ok && result.value.map(entry => entry.id)).toEqual(["energy.full"]);
  });

  it("after schedule({ id }) the mocked plugin pending() surfaces that id", async () => {
    const at = NOW + 60_000;
    const provider = await mobileProvider();
    await provider.schedule(notice({ id: "energy.full", at }));
    mockPending.mockResolvedValue([pendingEntry("energy.full", new Date(at))]);

    const result = await provider.pending();

    expect(result).toEqual({
      ok: true,
      value: [{ id: "energy.full", at }],
      provider: "tauri"
    });
  });

  it("a new provider over the same localStorage still names the id — the table survives a restart", async () => {
    const first = await mobileProvider();
    await first.schedule(notice({ id: "energy.full" }));
    mockPending.mockResolvedValue([pendingEntry("energy.full", new Date(NOW + 1))]);

    const second = await mobileProvider();
    const result = await second.pending();

    expect(result.ok && result.value.map(entry => entry.id)).toEqual(["energy.full"]);
  });

  it("cancel(ids) removes only those entries; cancel() clears the table", async () => {
    const provider = await mobileProvider();
    await provider.schedule(notice({ id: "a" }));
    await provider.schedule(notice({ id: "b" }));
    mockPending.mockResolvedValue([
      pendingEntry("a", new Date(NOW + 1)),
      pendingEntry("b", new Date(NOW + 1))
    ]);

    await provider.cancel(["a"]);
    const afterOne = await provider.pending();
    await provider.cancel();
    const afterAll = await provider.pending();

    expect(afterOne.ok && afterOne.value.map(entry => entry.id)).toEqual(["b"]);
    expect(afterAll.ok && afterAll.value).toEqual([]);
  });

  it("a plugin throw maps to 'error' and is logged", async () => {
    mockPending.mockRejectedValue(new Error("pending failed"));
    const log = createMockLog();
    const provider = await mobileProvider(log);

    const result = await provider.pending();

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "error",
      message: "pending failed"
    });
    expect(log.error).toHaveBeenCalledWith(
      "notify:tauri-pending-failed",
      undefined,
      expect.any(Error)
    );
  });

  it("with no localStorage global the table lives in memory — schedule and pending work, nothing throws", async () => {
    vi.stubGlobal("localStorage", undefined);
    const provider = await mobileProvider();
    mockPending.mockResolvedValue([pendingEntry("energy.full", new Date(NOW + 1))]);

    const scheduled = await provider.schedule(notice({ id: "energy.full" }));
    const result = await provider.pending();

    expect(scheduled.ok).toBe(true);
    expect(result.ok && result.value.map(entry => entry.id)).toEqual(["energy.full"]);
  });

  it("reads the stored table once per pending() call, however many reminders wait", async () => {
    const { storage } = createFakeStorage();
    const getItem = vi.spyOn(storage, "getItem");
    vi.stubGlobal("localStorage", storage);
    const provider = await mobileProvider();
    const ids = ["a", "b", "c", "d"];
    for (const id of ids) {
      await provider.schedule(notice({ id }));
    }
    mockPending.mockResolvedValue(ids.map(id => pendingEntry(id, new Date(NOW + 1))));
    getItem.mockClear();

    const result = await provider.pending();

    expect(result.ok && result.value.map(entry => entry.id)).toEqual(ids);
    expect(getItem).toHaveBeenCalledTimes(1);
  });

  it("after a failed storage write pending() still names the id just scheduled, not the stale stored table", async () => {
    const stale = JSON.stringify({ [String(numericId("old.one"))]: "old.one" });
    vi.stubGlobal("localStorage", {
      getItem: () => stale,
      setItem: () => {
        throw new Error("quota");
      }
    });
    const provider = await mobileProvider();
    await provider.schedule(notice({ id: "energy.full" }));
    mockPending.mockResolvedValue([
      pendingEntry("old.one", new Date(NOW + 1)),
      pendingEntry("energy.full", new Date(NOW + 2))
    ]);

    const result = await provider.pending();

    expect(result.ok && result.value.map(entry => entry.id)).toEqual(["old.one", "energy.full"]);
  });

  it("a damaged stored value never throws and is replaced by the next write", async () => {
    const { storage, data } = createFakeStorage({ [STORAGE_KEY]: "{oops" });
    vi.stubGlobal("localStorage", storage);
    mockPending.mockResolvedValue([pendingEntry("energy.full", new Date(NOW + 1))]);
    const provider = await mobileProvider();

    const empty = await provider.pending();
    const scheduled = await provider.schedule(notice({ id: "energy.full" }));
    const result = await provider.pending();

    expect(empty.ok && empty.value).toEqual([]);
    expect(scheduled.ok).toBe(true);
    expect(result.ok && result.value.map(entry => entry.id)).toEqual(["energy.full"]);
    expect(JSON.parse(data.get(STORAGE_KEY) ?? "")).toEqual({
      [String(numericId("energy.full"))]: "energy.full"
    });
  });
});
