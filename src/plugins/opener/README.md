# opener

> Complex plugin — open a URL in the system handler (`@tauri-apps/plugin-opener` / `window.open`) behind the SystemResult contract.

Selection is **two-way**, branching once on `ctx.runtime.kind`:

- **kind `"tauri"`** — `providers/tauri.ts`, backed by a lazy `import("@tauri-apps/plugin-opener")` and
  its `openUrl(url)`. The URL goes to the default browser, mail client or phone app. Every thrown
  error maps to `"error"`.
- **kind `"web"`** — `providers/web.ts`, backed by `window.open`. **Feature-probed** at factory time:
  `window` absent (SSR) or without `open` → the shared `unsupportedProvider()` stand-in, so `open`
  resolves `err("web", "unsupported")`.
  - `mailto:` → `window.open(url, "_self")` — a mail link opens in place, no blank tab is left behind.
  - anything else → `window.open(url, "_blank", "noopener,noreferrer")` — a new tab that cannot reach
    back to the opener page.
  - The HTML spec makes `window.open` return `null` under `noopener`, and a `_self` open has no new
    window, so a `null` return is still `ok`. Only a **throw** is a failure.

Both providers satisfy the same structural `OpenerProvider` interface (`providers/types.ts`), so
island/consumer code calling `app.opener.open` behaves identically regardless of which shell it runs in.

## Usage

The plugin instance lives at the subpath export (D-011c):

```ts
import { createApp } from "@moku-labs/system";
import { openerPlugin } from "@moku-labs/system/opener";

const system = createApp({ plugins: [openerPlugin] });
await system.start();

const result = await system.opener.open("https://example.com/docs");
if (!result.ok && result.reason === "unsupported") {
  showCopyLinkFallback(); // no window.open here (SSR)
}
```

Types come from the root (`Opener` namespace, `SystemResult`) or the subpath
(`import type { Opener } from "@moku-labs/system/opener"`).

## API

Mounted at `app.opener`; returns `Promise<SystemResult<void>>`.

| Method | Signature | Notes |
|--------|-----------|-------|
| `open` | `(url: string) => Promise<SystemResult<void>>` | Opens the URL in the system handler. Resolves `ok` once the open call went through — not when the target page loaded. |

### SystemResult semantics

| Situation | Result |
|-----------|--------|
| Web: `window` / `window.open` absent (SSR) | `err("web", "unsupported")` |
| Web: `window.open` returns `null` (noopener, `_self`, or a blocked popup) | `ok` — a `null` return carries no signal |
| Web: `window.open` throws | `err("web", "error", message)` |
| Tauri: `openUrl` throws (no handler, URL outside the ACL scope) | `err("tauri", "error", message)` |
| Provider resolution failed (`@tauri-apps/plugin-opener` import rejected) | `err(kind, "unavailable", message)` |
| API called before `app.start()` | `err(kind, "unavailable", "app not started — call app.start() first")` |
| App stopped while the provider was still resolving | `err(kind, "unavailable", "stopped during resolution")` |

Failures are also logged via `ctx.log.error` with an `opener:{web|tauri}-open-failed` key.

**Log hygiene:** a URL is user data — a `mailto:` body, a query string with a token — so it is never
written to a log sink. A failure logs `{ scheme }` only (`"https"`, `"mailto"`, or `"unknown"`).

## Configuration

None — no field has a cross-provider meaning. The plugin declares no `config` and is excluded from
`pluginConfigs`.

## Events

None — `opener` is pure request/response.

## Provider behavior differences

| Aspect | Tauri | Web |
|--------|-------|-----|
| Backing API | `@tauri-apps/plugin-opener` (lazy import) | `window.open` |
| Availability probe | none (import failure → `"unavailable"`) | factory-time `window.open` presence check |
| `mailto:` | default mail client | in place (`_self`) |
| Other URLs | default browser / handler | new tab, `noopener,noreferrer` |
| `dispose()` | no-op | no-op |

## Integration notes

- **Dependencies:** none declared. `ctx.runtime` (provider selection) and `ctx.log` (error
  reporting) are core-plugin APIs, always injected — never a `depends` edge.
- **Packages:** `@tauri-apps/plugin-opener` is an *optional* peerDependency, reached only via a lazy
  dynamic import inside the Tauri provider factory — pure-web bundles never include it.
- **Native permissions:** ACL `opener:default` covers `http`, `https`, `mailto` and `tel`; any other
  scheme needs `opener:allow-open-url` with a `url` scope. The smallest grant is
  `opener:allow-open-url` plus `opener:allow-default-urls` (what the `@moku-labs/native` registry row
  grants); `opener:default` also grants `reveal-item-in-dir`. Rust side `tauri-plugin-opener` with
  `init()`. `@moku-labs/native` codegens both from the `config.system` entry named `opener`.
- **Allowlisted schemes on web:** the web provider opens only `http:`, `https:`, `mailto:` and `tel:` URLs (read with the URL parser); anything else, or unparseable text, is refused
  (`err("web", "error")`, logged as `opener:web-open-refused` with `{ scheme }`); `window.open` is not called.
- **Call from a user gesture on web:** browsers block `window.open` outside one — the call still
  resolves `ok` (a blocked popup returns `null`), so open from a click handler.
- **Testing:** stub the web path with `vi.stubGlobal("window", { open: vi.fn() })` + `forceKind: "web"`;
  the Tauri path requires `vi.mock("@tauri-apps/plugin-opener")` with `forceKind: "tauri"`
  (force-testing rule — see the runtime README).
