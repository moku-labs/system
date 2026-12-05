import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

// force-testing rule (runtime README): forcing kind "tauri" MUST be paired with
// vi.mock of the real Tauri modules so provider construction never reaches a real
// IPC call.
const { mockOpenUrl } = vi.hoisted(() => ({ mockOpenUrl: vi.fn() }));

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mockOpenUrl }));

import { coreConfig } from "../../../../config";
import type { SystemResult } from "../../../../index";
import type { RuntimeConfig } from "../../../runtime/types";
import { openerPlugin } from "../../index";

/**
 * Framework-internal integration bootstrap (house style: framework `__tests__` may
 * import/reuse `coreConfig` directly). Registers `openerPlugin` as the sole regular
 * plugin, forcing `ctx.runtime` via the `createCore`-level `pluginConfigs`.
 */
function buildOpenerApp(overrides: { runtime?: Partial<RuntimeConfig> }) {
  const framework = coreConfig.createCore(coreConfig, {
    plugins: [openerPlugin],
    pluginConfigs: overrides
  });
  return framework.createApp();
}

beforeEach(() => {
  mockOpenUrl.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("complex tier: opener plugin (integration)", () => {
  it("forceKind 'web': start → open https → stop", async () => {
    const open = vi.fn(() => undefined);
    vi.stubGlobal("window", { open });
    const app = buildOpenerApp({ runtime: { forceKind: "web" } });
    await app.start();

    const result = await app.opener.open("https://example.com/docs");

    expect(result).toEqual({ ok: true, value: undefined, provider: "web" });
    expect(open).toHaveBeenCalledWith("https://example.com/docs", "_blank", "noopener,noreferrer");

    await app.stop();
    expect(mockOpenUrl).not.toHaveBeenCalled();
  });

  it("forceKind 'web' without window.open: open resolves 'unsupported'", async () => {
    vi.stubGlobal("window", {});
    const app = buildOpenerApp({ runtime: { forceKind: "web" } });
    await app.start();

    expect(await app.opener.open("https://example.com")).toEqual({
      ok: false,
      provider: "web",
      reason: "unsupported"
    });

    await app.stop();
  });

  it("calls before app.start() resolve to 'unavailable'", async () => {
    const app = buildOpenerApp({ runtime: { forceKind: "web" } });

    expect(await app.opener.open("https://example.com")).toEqual({
      ok: false,
      provider: "web",
      reason: "unavailable",
      message: "app not started — call app.start() first"
    });
  });

  it("forceKind 'tauri': real provider wired through the full lifecycle", async () => {
    const app = buildOpenerApp({ runtime: { forceKind: "tauri" } });
    await app.start();

    const result = await app.opener.open("mailto:me@example.com");

    expect(result).toEqual({ ok: true, value: undefined, provider: "tauri" });
    expect(mockOpenUrl).toHaveBeenCalledWith("mailto:me@example.com");

    await app.stop();
  });

  it("types: open takes a string and resolves SystemResult<void>", async () => {
    const app = buildOpenerApp({ runtime: { forceKind: "web" } });

    expectTypeOf(app.opener.open("https://example.com")).resolves.toEqualTypeOf<
      SystemResult<void>
    >();
    // @ts-expect-error -- open requires a string
    await app.opener.open(123);
  });
});
