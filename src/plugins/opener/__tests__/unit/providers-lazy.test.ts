import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

// The web path must never pull the Tauri provider module into the graph: this factory
// throws the moment ./tauri is evaluated, so a static import turns the file red.
vi.mock("../../providers/tauri", () => {
  throw new Error("opener providers/tauri was evaluated on the web path");
});

import { loadOpenerProvider } from "../../providers/index";
import type { OpenerContext } from "../../types";
import { createMockLog } from "./test-helpers";

const resolverSource = readFileSync(new URL("../../providers/index.ts", import.meta.url), "utf8");

const createWebCtx = (): OpenerContext => ({
  config: {},
  // eslint-disable-next-line unicorn/no-null -- OpenerState.provider is typed `Promise<...> | null` (seam contract)
  state: { provider: null },
  emit: vi.fn(),
  global: {},
  runtime: { kind: "web", platform: "unknown" },
  log: createMockLog()
});

describe("loadOpenerProvider — lazy Tauri boundary", () => {
  it("reaches ./tauri only through a dynamic import so bundlers can code-split it", () => {
    expect(resolverSource).not.toContain('from "./tauri"');
    expect(resolverSource).toContain('await import("./tauri")');
  });

  it("resolves the web provider without evaluating the tauri module", async () => {
    vi.stubGlobal("window", {});
    const provider = await loadOpenerProvider(createWebCtx())();
    vi.unstubAllGlobals();

    const result = await provider.open("https://example.com");

    expect(result.provider).toBe("web");
  });
});
