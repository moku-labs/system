import { describe, expect, it, vi } from "vitest";

import { err, ok } from "../../../runtime/result";
import { createOpenerApi } from "../../api";
import type { OpenerProvider } from "../../providers/types";
import type { OpenerContext, OpenerState } from "../../types";
import { createMockLog } from "./test-helpers";

const createFakeProvider = (overrides?: Partial<OpenerProvider>): OpenerProvider => ({
  open: vi.fn(async () => ok(undefined, "web")),
  dispose: vi.fn(async () => undefined),
  ...overrides
});

const createMockCtx = (overrides?: Partial<OpenerContext>): OpenerContext => ({
  config: { ...overrides?.config },
  // eslint-disable-next-line unicorn/no-null -- OpenerState.provider is typed `Promise<...> | null` (seam contract)
  state: overrides?.state ?? { provider: null },
  emit: overrides?.emit ?? vi.fn(),
  global: overrides?.global ?? {},
  runtime: overrides?.runtime ?? { kind: "web", platform: "unknown" },
  log: overrides?.log ?? createMockLog()
});

describe("createOpenerApi", () => {
  it("open returns 'unavailable' before app.start() (state.provider === null)", async () => {
    const api = createOpenerApi(createMockCtx());

    const result = await api.open("https://example.com");

    expect(result).toEqual({
      ok: false,
      provider: "web",
      reason: "unavailable",
      message: "app not started — call app.start() first"
    });
  });

  it("open delegates to the resolved provider with the url and passes the result through", async () => {
    const provider = createFakeProvider();
    const state: OpenerState = { provider: Promise.resolve({ ok: true, provider }) };
    const api = createOpenerApi(createMockCtx({ state }));

    const result = await api.open("https://example.com/docs");

    expect(result).toEqual({ ok: true, value: undefined, provider: "web" });
    expect(provider.open).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("open passes through a provider failure unchanged", async () => {
    const provider = createFakeProvider({
      open: vi.fn(async () => err("web", "error", "popup blocked"))
    });
    const state: OpenerState = { provider: Promise.resolve({ ok: true, provider }) };
    const api = createOpenerApi(createMockCtx({ state }));

    const result = await api.open("https://example.com");

    expect(result).toEqual({
      ok: false,
      provider: "web",
      reason: "error",
      message: "popup blocked"
    });
  });

  it("open returns the stored failure of a failed resolution", async () => {
    const failure = err("web", "unavailable", "boom");
    const state: OpenerState = { provider: Promise.resolve({ ok: false, failure }) };
    const api = createOpenerApi(createMockCtx({ state }));

    const result = await api.open("https://example.com");

    expect(result).toEqual(failure);
  });
});
