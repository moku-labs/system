import { describe, expect, it } from "vitest";

import { urlScheme } from "../../providers/scheme";

describe("urlScheme", () => {
  it.each([
    ["https://example.com/a?b=c", "https"],
    ["MAILTO:a@b.c?body=secret", "mailto"],
    ["myapp+v2://open", "myapp+v2"],
    [" \tjavascript:x", "javascript"],
    ["java\nscript:x", "javascript"]
  ])("reads the lowercased scheme of %s", (url, scheme) => {
    expect(urlScheme(url)).toBe(scheme);
  });

  it.each([
    "",
    "not a url",
    "//example.com",
    "1http://x"
  ])("returns 'unknown' for %j (no scheme to name)", url => {
    expect(urlScheme(url)).toBe("unknown");
  });
});
