import { describe, expect, it, vi } from "vitest";

import { err, ok } from "../../../runtime/result";
import { createNotifyApi } from "../../api";
import type { NotifyProvider } from "../../providers/types";
import { createNotifyState } from "../../state";
import type { LocalNotice, NotifyContext, NotifyState } from "../../types";
import { createMockLog } from "./test-helpers";

const NOTICE: LocalNotice = { id: "energy.full", title: "Energy is full", at: 1 };

const createFakeProvider = (overrides?: Partial<NotifyProvider>): NotifyProvider => ({
  isPermissionGranted: vi.fn(async () => ok(true, "tauri")),
  requestPermission: vi.fn(async () => ok(true, "tauri")),
  show: vi.fn(async () => ok(undefined, "tauri")),
  permission: vi.fn(async () => ok("ask" as const, "tauri")),
  schedule: vi.fn(async () => ok(undefined, "tauri")),
  cancel: vi.fn(async () => ok(undefined, "tauri")),
  pending: vi.fn(async () => ok([], "tauri")),
  // eslint-disable-next-line unicorn/no-null -- the public "no tap" value
  takeTap: vi.fn(async () => ok(null, "tauri")),
  dispose: vi.fn(async () => undefined),
  ...overrides
});

const createMockCtx = (state: NotifyState): NotifyContext => ({
  config: {},
  state,
  emit: vi.fn(),
  global: {},
  runtime: { kind: "tauri", platform: "ios" },
  log: createMockLog()
});

const resolved = (provider: NotifyProvider): NotifyState => ({
  ...createNotifyState(),
  provider: Promise.resolve({ ok: true, provider })
});

describe("createNotifyApi: local notifications", () => {
  it("before app.start() every new method answers 'unavailable' instead of throwing", async () => {
    const api = createNotifyApi(createMockCtx(createNotifyState()));
    const unavailable = {
      ok: false,
      provider: "tauri",
      reason: "unavailable",
      message: "app not started — call app.start() first"
    };

    expect(await api.permission()).toEqual(unavailable);
    expect(await api.schedule(NOTICE)).toEqual(unavailable);
    expect(await api.cancel(["a"])).toEqual(unavailable);
    expect(await api.pending()).toEqual(unavailable);
  });

  it("a failed resolution is returned as is by every new method", async () => {
    const failure = err("tauri", "unavailable", "boom");
    const api = createNotifyApi(
      createMockCtx({ ...createNotifyState(), provider: Promise.resolve({ ok: false, failure }) })
    );

    expect(await api.permission()).toEqual(failure);
    expect(await api.schedule(NOTICE)).toEqual(failure);
    expect(await api.cancel()).toEqual(failure);
    expect(await api.pending()).toEqual(failure);
  });

  it("forwards each call and its arguments to the resolved provider", async () => {
    const provider = createFakeProvider();
    const api = createNotifyApi(createMockCtx(resolved(provider)));

    await api.permission();
    await api.schedule(NOTICE);
    await api.cancel(["energy.full"]);
    await api.cancel();
    await api.pending();

    expect(provider.permission).toHaveBeenCalledWith();
    expect(provider.schedule).toHaveBeenCalledWith(NOTICE);
    expect(provider.cancel).toHaveBeenNthCalledWith(1, ["energy.full"]);
    expect(provider.cancel).toHaveBeenNthCalledWith(2, undefined);
    expect(provider.pending).toHaveBeenCalledWith();
  });

  it("returns the provider's answer unchanged", async () => {
    const provider = createFakeProvider({
      permission: vi.fn(async () => ok("denied" as const, "tauri")),
      pending: vi.fn(async () => ok([{ id: "a", at: 5 }], "tauri"))
    });
    const api = createNotifyApi(createMockCtx(resolved(provider)));

    expect(await api.permission()).toEqual({ ok: true, value: "denied", provider: "tauri" });
    expect(await api.pending()).toEqual({
      ok: true,
      value: [{ id: "a", at: 5 }],
      provider: "tauri"
    });
  });
});
