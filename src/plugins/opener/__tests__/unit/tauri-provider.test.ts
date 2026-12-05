import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockOpenUrl } = vi.hoisted(() => ({ mockOpenUrl: vi.fn() }));

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mockOpenUrl }));

import { createTauriOpenerProvider } from "../../providers/tauri";
import { createMockLog } from "./test-helpers";

beforeEach(() => {
  mockOpenUrl.mockReset().mockResolvedValue(undefined);
});

describe("createTauriOpenerProvider", () => {
  it("open calls openUrl with the url and resolves ok", async () => {
    const provider = await createTauriOpenerProvider(createMockLog());

    const result = await provider.open("https://example.com/docs");

    expect(result).toEqual({ ok: true, value: undefined, provider: "tauri" });
    expect(mockOpenUrl).toHaveBeenCalledWith("https://example.com/docs");
    expect(mockOpenUrl.mock.calls[0]).toHaveLength(1);
  });

  it("maps a throw to an 'error' result and logs it once", async () => {
    mockOpenUrl.mockRejectedValue(new Error("opener:allow-open-url not allowed"));
    const log = createMockLog();
    const provider = await createTauriOpenerProvider(log);

    const result = await provider.open("https://example.com");

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "error",
      message: "opener:allow-open-url not allowed"
    });
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it("logs only the scheme on a failure, never the url (a mailto body is user data)", async () => {
    mockOpenUrl.mockRejectedValue(new Error("no handler"));
    const log = createMockLog();
    const provider = await createTauriOpenerProvider(log);

    await provider.open("mailto:me@example.com?subject=Hi&body=super-secret-body");

    expect(log.error).toHaveBeenCalledWith("opener:tauri-open-failed", {
      scheme: "mailto",
      name: "Error"
    });
    const loggedDetail = JSON.stringify(vi.mocked(log.error).mock.calls[0]?.[1]);
    expect(loggedDetail).not.toContain("super-secret-body");
    expect(loggedDetail).not.toContain("me@example.com");
  });

  it("never logs the url or the error message (the scope error quotes the url)", async () => {
    mockOpenUrl.mockRejectedValue(new Error("Not allowed to open url https://x.test/secret?id=42"));
    const log = createMockLog();
    const provider = await createTauriOpenerProvider(log);

    await provider.open("https://x.test/secret?id=42");

    const logged = JSON.stringify(vi.mocked(log.error).mock.calls);
    expect(logged).not.toContain("secret");
    expect(logged).not.toContain("x.test");
  });

  it("maps a non-Error rejection to a result and logs the name 'Error'", async () => {
    mockOpenUrl.mockRejectedValue("plain string rejection");
    const log = createMockLog();
    const provider = await createTauriOpenerProvider(log);

    const result = await provider.open("https://example.com");

    expect(result).toEqual({
      ok: false,
      provider: "tauri",
      reason: "error",
      message: "plain string rejection"
    });
    expect(log.error).toHaveBeenCalledWith("opener:tauri-open-failed", {
      scheme: "https",
      name: "Error"
    });
  });

  it("dispose is a no-op that resolves", async () => {
    const provider = await createTauriOpenerProvider(createMockLog());

    await expect(provider.dispose()).resolves.toBeUndefined();
  });
});
