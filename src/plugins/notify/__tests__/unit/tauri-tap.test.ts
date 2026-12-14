import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// One handler and one unregister spy per source ("action" for the plugin's onAction, the
// event name for `listen`), so a test can fire a native moment and check the teardown.
const { mockInvoke, mockOnAction, mockListen, handlers, unregisters, onActionImpl, listenImpl } =
  vi.hoisted(() => {
    const handlers = new Map<string, () => void>();
    const unregisters = new Map<string, ReturnType<typeof vi.fn>>();
    const onActionImpl = async (
      handler: () => void
    ): Promise<{ unregister: () => Promise<void> }> => {
      handlers.set("action", handler);
      const unregister = vi.fn(async () => undefined);
      unregisters.set("action", unregister);
      return { unregister };
    };
    const listenImpl = async (event: string, handler: () => void): Promise<() => void> => {
      handlers.set(event, handler);
      const unlisten = vi.fn();
      unregisters.set(event, unlisten);
      return unlisten;
    };
    return {
      mockInvoke: vi.fn(),
      mockOnAction: vi.fn(onActionImpl),
      mockListen: vi.fn(listenImpl),
      handlers,
      unregisters,
      onActionImpl,
      listenImpl
    };
  });

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn(async () => true),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
  cancel: vi.fn(),
  cancelAll: vi.fn(),
  pending: vi.fn(),
  onAction: mockOnAction,
  Schedule: { at: vi.fn() }
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mockListen }));

import type { LogApi } from "@moku-labs/common";
import { numericId } from "../../providers/ids";
import { createTauriNotifyProvider } from "../../providers/tauri";
import type { NotifyProvider } from "../../providers/types";
import {
  createFakeDocument,
  createFakeStorage,
  createMockLog,
  flush,
  heldTap
} from "./test-helpers";

const TAKE_TAP = "plugin:notification|take_tap";
const RESUMED = "tauri://resumed";
const ENERGY = numericId("energy.full");

/** A mobile provider over a fresh log. */
const mobileProvider = (log: LogApi = createMockLog()): Promise<NotifyProvider> =>
  createTauriNotifyProvider(log, "ios");

/** Start a tap watch; the Tauri provider always has one. */
function watch(provider: NotifyProvider, wake: () => void): Promise<() => void> {
  if (provider.watchTaps === undefined) {
    throw new Error("the Tauri provider must watch taps");
  }
  return provider.watchTaps(wake);
}

/** Fire one native moment by its source name. */
function fire(source: string): void {
  handlers.get(source)?.();
}

/** An unlisten whose IPC call fails, as when the channel already closed. */
function rejectingUnlisten(): Promise<void> {
  return Promise.reject(new Error("ipc closed"));
}

beforeEach(() => {
  handlers.clear();
  unregisters.clear();
  mockInvoke.mockReset();
  mockOnAction.mockReset().mockImplementation(onActionImpl);
  mockListen.mockReset().mockImplementation(listenImpl);
  vi.stubGlobal("localStorage", createFakeStorage().storage);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("tauri takeTap()", () => {
  it("a tap on a reminder sent with mokuId and data answers the game's id and data", async () => {
    mockInvoke.mockResolvedValueOnce(
      heldTap(ENERGY, { mokuId: "energy.full", data: { kind: "energy" } })
    );
    const provider = await mobileProvider();

    const result = await provider.takeTap();

    expect(result).toEqual({
      ok: true,
      value: { id: "energy.full", data: { kind: "energy" } },
      provider: "tauri"
    });
    expect(mockInvoke).toHaveBeenCalledWith(TAKE_TAP);
  });

  it("a reminder sent without data comes back with data undefined", async () => {
    mockInvoke.mockResolvedValueOnce(heldTap(ENERGY, { mokuId: "energy.full" }));
    const provider = await mobileProvider();

    const result = await provider.takeTap();

    expect(result).toEqual({
      ok: true,
      value: { id: "energy.full", data: undefined },
      provider: "tauri"
    });
  });

  it.each([
    // eslint-disable-next-line unicorn/no-null -- what native take_tap answers when no tap is held
    ["null", null],
    ["undefined", undefined]
  ])("native %s (no tap held) is ok(null)", async (_name, held) => {
    mockInvoke.mockResolvedValueOnce(held);
    const provider = await mobileProvider();

    const result = await provider.takeTap();

    // eslint-disable-next-line unicorn/no-null -- the public "no tap" value
    expect(result).toEqual({ ok: true, value: null, provider: "tauri" });
  });

  it.each([
    ["no extra", undefined],
    ["an extra without mokuId", { data: { kind: "energy" } }],
    ["an empty mokuId", { mokuId: "", data: { kind: "energy" } }]
  ])("a tap with %s takes the id from the id table", async (_name, extra) => {
    vi.stubGlobal(
      "localStorage",
      createFakeStorage({ "moku-notify-ids": JSON.stringify({ [String(ENERGY)]: "energy.full" }) })
        .storage
    );
    mockInvoke.mockResolvedValueOnce(heldTap(ENERGY, extra));
    const provider = await mobileProvider();

    const result = await provider.takeTap();

    expect(result).toEqual({
      ok: true,
      value: { id: "energy.full", data: extra?.data },
      provider: "tauri"
    });
  });

  it("a tap on a number the id table does not know is ok(null) and a warn", async () => {
    mockInvoke.mockResolvedValueOnce(heldTap(7, {}));
    const log = createMockLog();
    const provider = await mobileProvider(log);

    const result = await provider.takeTap();

    // eslint-disable-next-line unicorn/no-null -- the public "no tap" value
    expect(result).toEqual({ ok: true, value: null, provider: "tauri" });
    expect(log.warn).toHaveBeenCalledWith("notify:tauri-tap-unknown", { n: 7 });
  });

  it("on desktop answers 'unsupported' without an IPC call", async () => {
    const provider = await createTauriNotifyProvider(createMockLog(), "macos");

    const result = await provider.takeTap();

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "unsupported",
      message: "notification taps are mobile-only"
    });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("an invoke that rejects is 'error' with the message, logged, never 'denied'", async () => {
    mockInvoke.mockRejectedValueOnce(new Error("ipc closed"));
    const log = createMockLog();
    const provider = await mobileProvider(log);

    const result = await provider.takeTap();

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "error",
      message: "ipc closed"
    });
    expect(log.error).toHaveBeenCalledWith(
      "notify:tauri-take-tap-failed",
      undefined,
      expect.any(Error)
    );
  });
});

describe("tauri watchTaps()", () => {
  it("the plugin's action event and tauri://resumed each wake", async () => {
    const wake = vi.fn();
    const provider = await mobileProvider();
    await watch(provider, wake);

    fire("action");
    fire(RESUMED);

    expect(mockListen).toHaveBeenCalledWith(RESUMED, expect.any(Function));
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it("a page that turns visible wakes, a page that turns hidden does not", async () => {
    const doc = createFakeDocument("visible");
    vi.stubGlobal("document", doc);
    const wake = vi.fn();
    const provider = await mobileProvider();
    await watch(provider, wake);

    doc.setVisibility("hidden");
    expect(wake).not.toHaveBeenCalled();
    doc.setVisibility("visible");
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it("stop unregisters the action event, tauri://resumed and the visibility listener", async () => {
    const doc = createFakeDocument();
    vi.stubGlobal("document", doc);
    const wake = vi.fn();
    const provider = await mobileProvider();
    const stop = await watch(provider, wake);

    stop();
    await flush();
    fire("action");

    expect(unregisters.get("action")).toHaveBeenCalledTimes(1);
    expect(unregisters.get(RESUMED)).toHaveBeenCalledTimes(1);
    expect(doc.listenerCount()).toBe(0);
    expect(wake).not.toHaveBeenCalled();
  });

  it("dispose unregisters every open watch, waits for it, and does it once", async () => {
    const doc = createFakeDocument();
    vi.stubGlobal("document", doc);
    const gate = Promise.withResolvers<undefined>();
    mockOnAction.mockImplementation(async (handler: () => void) => {
      handlers.set("action", handler);
      const unregister = vi.fn(() => gate.promise);
      unregisters.set("action", unregister);
      return { unregister };
    });
    const provider = await mobileProvider();
    await watch(provider, vi.fn());

    let disposed = false;
    const disposing = provider.dispose().then(() => {
      disposed = true;
    });
    await flush();
    expect(disposed).toBe(false);
    gate.resolve(undefined);
    await disposing;
    await provider.dispose();

    expect(unregisters.get("action")).toHaveBeenCalledTimes(1);
    expect(unregisters.get(RESUMED)).toHaveBeenCalledTimes(1);
    expect(doc.listenerCount()).toBe(0);
  });

  it("one registration that fails is a warn, and the others still wake", async () => {
    const doc = createFakeDocument();
    vi.stubGlobal("document", doc);
    mockOnAction.mockRejectedValueOnce(new Error("not allowed"));
    const log = createMockLog();
    const wake = vi.fn();
    const provider = await mobileProvider(log);
    await watch(provider, wake);

    fire(RESUMED);
    doc.setVisibility("visible");

    expect(wake).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith("notify:tauri-tap-watch-unavailable", {
      message: "not allowed"
    });
  });

  it("an onAction that throws synchronously is one failed registration; resumed and visibility still wake", async () => {
    const doc = createFakeDocument();
    vi.stubGlobal("document", doc);
    mockOnAction.mockImplementation(() => {
      throw new Error("no notification plugin");
    });
    const log = createMockLog();
    const wake = vi.fn();
    const provider = await mobileProvider(log);

    const stop = await watch(provider, wake);
    fire(RESUMED);
    doc.setVisibility("visible");
    stop();

    expect(wake).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith("notify:tauri-tap-watch-unavailable", {
      message: "no notification plugin"
    });
  });

  it("an unregister that rejects is a warn; stop and dispose never reject", async () => {
    mockListen.mockImplementation(async (event: string, handler: () => void) => {
      handlers.set(event, handler);
      return rejectingUnlisten;
    });
    const log = createMockLog();
    const provider = await mobileProvider(log);
    await watch(provider, vi.fn());

    await expect(provider.dispose()).resolves.toBeUndefined();

    expect(log.warn).toHaveBeenCalledWith("notify:tauri-tap-unwatch-failed", {
      message: "ipc closed"
    });
  });

  it("with no document global still registers the action event and tauri://resumed", async () => {
    const wake = vi.fn();
    const provider = await mobileProvider();

    const stop = await watch(provider, wake);
    fire("action");
    stop();

    expect(mockOnAction).toHaveBeenCalledTimes(1);
    expect(mockListen).toHaveBeenCalledWith(RESUMED, expect.any(Function));
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it("a registration that lands after dispose is unregistered at once and never wakes", async () => {
    const late = Promise.withResolvers<{ unregister: () => Promise<void> }>();
    const lateUnregister = vi.fn(async () => undefined);
    mockOnAction.mockImplementation((handler: () => void) => {
      handlers.set("action", handler);
      return late.promise;
    });
    const wake = vi.fn();
    const provider = await mobileProvider();

    const watching = watch(provider, wake);
    await flush();
    await provider.dispose();
    late.resolve({ unregister: lateUnregister });
    await watching;
    await flush();
    fire("action");

    expect(lateUnregister).toHaveBeenCalledTimes(1);
    expect(wake).not.toHaveBeenCalled();
  });

  it("a watch started after dispose registers nothing", async () => {
    const provider = await mobileProvider();
    await provider.dispose();

    const stop = await watch(provider, vi.fn());
    stop();

    expect(mockOnAction).not.toHaveBeenCalled();
    expect(mockListen).not.toHaveBeenCalled();
  });

  it("on desktop registers nothing", async () => {
    const provider = await createTauriNotifyProvider(createMockLog(), "macos");

    const stop = await watch(provider, vi.fn());
    stop();

    expect(mockOnAction).not.toHaveBeenCalled();
    expect(mockListen).not.toHaveBeenCalled();
  });
});
