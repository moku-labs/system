import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockOpenUrl } = vi.hoisted(() => ({ mockOpenUrl: vi.fn() }));

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mockOpenUrl }));

import type { RuntimeKind } from "../../../runtime/result";
import { createTauriOpenerProvider } from "../../providers/tauri";
import type { OpenerProvider } from "../../providers/types";
import { OPENER_METHODS } from "../../providers/types";
import { createWebOpenerProvider } from "../../providers/web";
import { createMockLog } from "./test-helpers";

beforeEach(() => {
  mockOpenUrl.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each<{ kind: RuntimeKind; createProvider: () => Promise<OpenerProvider> }>([
  {
    kind: "web",
    createProvider: () => {
      vi.stubGlobal("window", { open: vi.fn(() => undefined) });
      return createWebOpenerProvider(createMockLog());
    }
  },
  {
    kind: "tauri",
    createProvider: () => createTauriOpenerProvider(createMockLog())
  }
])("provider parity: $kind", ({ kind, createProvider }) => {
  it("exposes every OPENER_METHODS entry plus dispose()", async () => {
    const provider = await createProvider();

    for (const method of OPENER_METHODS) {
      expect(typeof provider[method]).toBe("function");
    }
    expect(typeof provider.dispose).toBe("function");
  });

  it("produces the same SystemResult shape for the same open call", async () => {
    const provider = await createProvider();

    const result = await provider.open("https://example.com");

    expect(result).toEqual({ ok: true, value: undefined, provider: kind });
  });

  it("dispose() resolves without throwing", async () => {
    const provider = await createProvider();

    await expect(provider.dispose()).resolves.toBeUndefined();
  });
});
