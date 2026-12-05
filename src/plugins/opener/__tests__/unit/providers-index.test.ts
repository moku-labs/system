import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockOpenUrl } = vi.hoisted(() => ({ mockOpenUrl: vi.fn() }));

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mockOpenUrl }));

import { loadOpenerProvider } from "../../providers/index";
import type { OpenerContext } from "../../types";
import { createMockLog } from "./test-helpers";

const createCtx = (runtime: OpenerContext["runtime"]): OpenerContext => ({
  config: {},
  // eslint-disable-next-line unicorn/no-null -- OpenerState.provider is typed `Promise<...> | null` (seam contract)
  state: { provider: null },
  emit: vi.fn(),
  global: {},
  runtime,
  log: createMockLog()
});

beforeEach(() => {
  mockOpenUrl.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadOpenerProvider — two-way selection", () => {
  it("kind 'tauri' selects the Tauri opener provider", async () => {
    const ctx = createCtx({ kind: "tauri", platform: "macos" });

    const provider = await loadOpenerProvider(ctx)();
    const result = await provider.open("https://example.com");

    expect(result).toEqual({ ok: true, value: undefined, provider: "tauri" });
    expect(mockOpenUrl).toHaveBeenCalledWith("https://example.com");
  });

  it("kind 'web' selects the web opener provider", async () => {
    const open = vi.fn(() => undefined);
    vi.stubGlobal("window", { open });
    const ctx = createCtx({ kind: "web", platform: "unknown" });

    const provider = await loadOpenerProvider(ctx)();
    const result = await provider.open("https://example.com");

    expect(result).toEqual({ ok: true, value: undefined, provider: "web" });
    expect(open).toHaveBeenCalledTimes(1);
    expect(mockOpenUrl).not.toHaveBeenCalled();
  });
});
