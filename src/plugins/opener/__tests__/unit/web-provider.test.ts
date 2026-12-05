import { afterEach, describe, expect, it, vi } from "vitest";

import { createWebOpenerProvider } from "../../providers/web";
import { createMockLog } from "./test-helpers";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createWebOpenerProvider", () => {
  describe("no window.open (SSR / non-browser)", () => {
    it.each([
      ["window absent", undefined],
      ["window without open", {}]
    ])("open resolves 'unsupported' when %s", async (_name, stub) => {
      vi.stubGlobal("window", stub);
      const provider = await createWebOpenerProvider(createMockLog());

      expect(await provider.open("https://example.com")).toEqual({
        ok: false,
        provider: "web",
        reason: "unsupported"
      });
      await expect(provider.dispose()).resolves.toBeUndefined();
    });
  });

  describe("window.open present", () => {
    it("opens an https url in a new tab with noopener,noreferrer", async () => {
      const open = vi.fn(() => undefined);
      vi.stubGlobal("window", { open });
      const provider = await createWebOpenerProvider(createMockLog());

      const result = await provider.open("https://example.com/docs");

      expect(result).toEqual({ ok: true, value: undefined, provider: "web" });
      expect(open).toHaveBeenCalledWith(
        "https://example.com/docs",
        "_blank",
        "noopener,noreferrer"
      );
    });

    it("opens mailto in place (_self), case-insensitively on the scheme", async () => {
      const open = vi.fn(() => undefined);
      vi.stubGlobal("window", { open });
      const provider = await createWebOpenerProvider(createMockLog());

      const result = await provider.open("MAILTO:me@example.com?subject=Hi");

      expect(result).toEqual({ ok: true, value: undefined, provider: "web" });
      expect(open).toHaveBeenCalledWith("MAILTO:me@example.com?subject=Hi", "_self");
    });

    it("a null return (noopener returns null by spec) is still ok", async () => {
      // eslint-disable-next-line unicorn/no-null -- window.open returns null under noopener
      const open = vi.fn(() => null);
      vi.stubGlobal("window", { open });
      const provider = await createWebOpenerProvider(createMockLog());

      expect(await provider.open("https://example.com")).toEqual({
        ok: true,
        value: undefined,
        provider: "web"
      });
    });

    it("calls open as a method of window (keeps `this`)", async () => {
      const fakeWindow = {
        seen: undefined as unknown,
        open(this: { seen: unknown }) {
          this.seen = this;
          return undefined;
        }
      };
      vi.stubGlobal("window", fakeWindow);
      const provider = await createWebOpenerProvider(createMockLog());

      await provider.open("https://example.com");

      expect(fakeWindow.seen).toBe(fakeWindow);
    });

    it("maps a throw to an 'error' result and logs the scheme, never the url", async () => {
      const open = vi.fn(() => {
        throw new Error("blocked");
      });
      vi.stubGlobal("window", { open });
      const log = createMockLog();
      const provider = await createWebOpenerProvider(log);

      const result = await provider.open("mailto:me@example.com?body=super-secret-body");

      expect(result).toEqual({ ok: false, provider: "web", reason: "error", message: "blocked" });
      expect(log.error).toHaveBeenCalledWith("opener:web-open-failed", {
        scheme: "mailto",
        name: "Error"
      });
      expect(JSON.stringify(vi.mocked(log.error).mock.calls[0]?.[1])).not.toContain("secret");
    });

    it.each([
      ["javascript:alert(1)", "javascript"],
      ["data:text/html,x", "data"],
      ["VBScript:msgbox(1)", "vbscript"],
      [" javascript:alert(1)", "javascript"],
      ["\tjavascript:x", "javascript"],
      ["java\nscript:x", "javascript"],
      ["\u0001javascript:x", "javascript"],
      // eslint-disable-next-line sonarjs/no-clear-text-protocols -- the refused scheme under test
      ["ftp://x", "ftp"],
      ["not a url", "unknown"]
    ])("refuses %j without calling window.open", async (url, scheme) => {
      const open = vi.fn(() => undefined);
      vi.stubGlobal("window", { open });
      const log = createMockLog();
      const provider = await createWebOpenerProvider(log);

      const result = await provider.open(url);

      expect(result).toEqual({ ok: false, provider: "web", reason: "error" });
      expect(open).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledWith("opener:web-open-refused", { scheme });
    });

    it.each([
      ["http://example.com", "_blank"],
      ["tel:+15551234", "_blank"]
    ])("opens %s", async (url, target) => {
      const open = vi.fn(() => undefined);
      vi.stubGlobal("window", { open });
      const provider = await createWebOpenerProvider(createMockLog());

      const result = await provider.open(url);

      expect(result.ok).toBe(true);
      expect(open).toHaveBeenCalledWith(url, target, "noopener,noreferrer");
    });

    it("never logs the url or the error message when window.open throws", async () => {
      const open = vi.fn(() => {
        throw new SyntaxError(
          "Failed to execute 'open' on 'Window': Unable to open 'mailto:a@b?body=secret'"
        );
      });
      vi.stubGlobal("window", { open });
      const log = createMockLog();
      const provider = await createWebOpenerProvider(log);

      await provider.open("mailto:a@b?body=secret");

      const logged = JSON.stringify(vi.mocked(log.error).mock.calls);
      expect(logged).not.toContain("secret");
      expect(logged).not.toContain("a@b");
      expect(log.error).toHaveBeenCalledWith("opener:web-open-failed", {
        scheme: "mailto",
        name: "SyntaxError"
      });
    });

    it("maps a non-Error throw to a result and logs the name 'Error'", async () => {
      const open = vi.fn(() => {
        throw "plain string";
      });
      vi.stubGlobal("window", { open });
      const log = createMockLog();
      const provider = await createWebOpenerProvider(log);

      const result = await provider.open("https://example.com");

      expect(result).toMatchObject({ ok: false, reason: "error", message: "plain string" });
      expect(log.error).toHaveBeenCalledWith("opener:web-open-failed", {
        scheme: "https",
        name: "Error"
      });
    });
  });
});
