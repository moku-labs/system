# notify

> Complex plugin — OS/browser notifications (Tauri plugin-notification / Web Notification API) behind the SystemResult contract.

The v1 core trio — `isPermissionGranted` / `requestPermission` / `show` — plus **local scheduled
notifications** for mobile games: `permission` / `schedule` / `cancel` / `pending`, and the player's
**tap** on a reminder handed back once: `takeTap` / `onTap`. Local only, no remote push; channels,
actions and the rest of the plugin's mobile surface are out of scope. Permission flow is **explicit by contract**: `show()` and `schedule()`
NEVER prompt. If permission is not currently granted it returns `err("denied")` immediately —
the app must call `requestPermission()` deliberately (typically from a user gesture). This prevents
the anti-pattern of a silent OS prompt firing from a render path.

- **Tauri provider** (`providers/tauri.ts`) — `@tauri-apps/plugin-notification` (and
  `@tauri-apps/api/core` for the native `take_tap` command), imported lazily inside the factory body. `show()` checks `isPermissionGranted()` itself (never
  `requestPermission()`), so it can never trigger the native prompt. Scheduling, cancelling and
  `pending()` work on **Tauri mobile only** (`ctx.runtime.platform` `ios` / `android`); the provider
  receives the platform when it is built.
- **Web provider** (`providers/web.ts`) — the Web `Notification` API, read through a local
  structural type (this project's tsconfig has no DOM lib). Feature-probed at resolution: when the
  `Notification` global is absent (SSR, insecure context, old browser) the factory returns the
  shared `unsupportedProvider()` stand-in. `show()` reads `Notification.permission` itself — never
  calls `Notification.requestPermission()` — so it can never trigger the browser prompt either.

Both providers satisfy the same structural `NotifyProvider` interface (`providers/types.ts`), so
island/consumer code calling `app.notify.*` behaves identically regardless of which shell it runs in.

## Usage

The plugin instance lives at the subpath export (D-011c):

```ts
import { createApp } from "@moku-labs/system";
import { notifyPlugin } from "@moku-labs/system/notify";

const system = createApp({ plugins: [notifyPlugin] });
await system.start();

// Explicit permission flow — show() will NOT prompt for you.
const granted = await system.notify.isPermissionGranted();
if (granted.ok && !granted.value) {
  const req = await system.notify.requestPermission(); // explicit, user-gesture-driven
  if (!req.ok || !req.value) return;
}

await system.notify.show({ title: "Sync complete", body: "42 items updated" });
```

Local reminders (mobile). `permission()` tells "not asked yet" from "refused", which the boolean
`isPermissionGranted()` cannot:

```ts
const state = await system.notify.permission(); // ok("ask") before the first prompt
if (state.ok && state.value === "ask") await system.notify.requestPermission(); // after your own explainer

const at = Date.now() + 3 * 3_600_000;
await system.notify.schedule({
  id: "energy.full",
  title: "Energy is full",
  at,
  data: { screen: "map" }
});
await system.notify.pending(); // ok([{ id: "energy.full", at }]) — the same `at` as scheduled
await system.notify.cancel(["energy.full"]); // one reminder
await system.notify.cancel(); // every pending reminder of the app
```

Taps (mobile). Subscribe once, early — before or right after `await system.start()` — and the tap
that launched the app arrives too (a plugin subscribes the same way from its `onStart` with
`ctx.require(notifyPlugin).onTap(...)`):

```ts
// Once, where the app is created: before or after `await system.start()`.
const off = system.notify.onTap(tap => {
  // tap: { id: "scents.charged", data: { kind: "scents" } }
  openScreenFor(tap.id);
});
// When taps should no longer open screens: off();

const first = await system.notify.takeTap();
// { ok: true, value: { id: "energy.full", data: { kind: "energy" } }, provider: "tauri" } or value: null
```

Islands branch on the typed absence/denial, never on the runtime:

```ts
const r = await system.notify.show({ title: "Done" });
if (!r.ok && r.reason === "denied") promptUserToEnableNotifications();
if (!r.ok && r.reason === "unsupported") hideNotifySettings(); // e.g. Notification API absent
```

Types come from the root (`Notify` namespace, `SystemResult`) or the subpath
(`import type { Notify } from "@moku-labs/system/notify"`).

## API

All methods are mounted at `app.notify` and return `Promise<SystemResult<...>>`.

| Method | Signature | Notes |
|--------|-----------|-------|
| `isPermissionGranted` | `() => Promise<SystemResult<boolean>>` | Reads the current permission state; never prompts. |
| `requestPermission` | `() => Promise<SystemResult<boolean>>` | The ONLY place a prompt may originate. `ok(true)` = granted, `ok(false)` = denied/dismissed (a returned signal, not an error). |
| `show` | `(options: NotifyOptions) => Promise<SystemResult<void>>` | Displays a notification. `err("denied")` when permission is not currently granted — **never prompts**. |
| `permission` | `() => Promise<SystemResult<NotifyPermission>>` | `"granted"` / `"denied"` / `"ask"` (ask = not asked yet). Reads state, **never prompts**. Real on Tauri and on web. |
| `schedule` | `(notice: LocalNotice) => Promise<SystemResult<void>>` | Schedules a local reminder (**Tauri mobile only**). `err("denied")` without permission — **never prompts**. The same `id` again replaces the earlier reminder. |
| `cancel` | `(ids?: readonly string[]) => Promise<SystemResult<void>>` | Takes back the given reminders, or **every** pending reminder of the app when `ids` is omitted. `[]` does nothing. Tauri mobile only. |
| `pending` | `() => Promise<SystemResult<readonly PendingNotice[]>>` | The reminders scheduled through this API that still wait, with your own ids. Tauri mobile only. |
| `takeTap` | `() => Promise<SystemResult<TappedNotice \| null>>` | The tap the player made on a reminder, **once**: a second call answers `ok(null)` unless the player tapped again. `ok(null)` also when nothing was tapped. Tauri mobile only. |
| `onTap` | `(fn: (tap: TappedNotice) => void) => () => void` | Calls `fn` with every tap, each tap once. Synchronous, never throws; returns an idempotent `off()`. May be called before `app.start()`. Inert on web and desktop. |

```ts
type NotifyOptions = {
  title: string;
  body?: string;
};

type NotifyPermission = "granted" | "denied" | "ask"; // ask = not asked yet

type LocalNotice = {
  id: string; // your key, "energy.full"; the same id again replaces the earlier one; non-empty
  title: string; // non-empty
  body?: string;
  at: number; // epoch ms, finite, later than Date.now(); delivery is inexact
  data?: JsonValue; // stored with the notification; handed back as TappedNotice.data on a tap
};

type TappedNotice = {
  id: string; // your id, as given to schedule()
  data: JsonValue | undefined; // the data given to schedule(); undefined when it had none
};

type PendingNotice = {
  id: string; // your id, as given to schedule()
  at: number | undefined; // due time in epoch ms; undefined when the plugin does not report it
};
```

`NotifyPermission`, `LocalNotice`, `PendingNotice` and `TappedNotice` are exported through the `Notify` namespace
(`Notify.LocalNotice`, …).

### SystemResult semantics

| Situation | Result |
|-----------|--------|
| Web: `Notification` global absent (SSR, insecure context, old browser) — every method | `err("web", "unsupported")` |
| Tauri: `window.Notification` absent inside the shell — `show()` only | `err("tauri", "unavailable", "window.Notification is unavailable in this webview")` |
| `show()` while permission is not granted (either provider) | `err(kind, "denied", "notification permission not granted")` — no prompt fires |
| `requestPermission()` prompt answered with denied/dismissed | `ok(false)` — a **returned** permission value, deliberately not an error |
| Provider resolution failed (`@tauri-apps/plugin-notification` import rejected) | `err(kind, "unavailable", message)` |
| API called before `app.start()` | `err(kind, "unavailable", "app not started — call app.start() first")` |
| App stopped while the provider was still resolving | `err(kind, "unavailable", "stopped during resolution")` |
| Method-time throw from either provider (incl. Tauri ACL throws — ambiguous, D-004) | `err(kind, "error", message)` |
| `schedule` / `cancel` / `pending` on web (every call, no validation) | `err("web", "unsupported", "scheduling is mobile-only")` (with the `Notification` global absent: `err("web", "unsupported")`, no message) |
| `schedule` / `cancel` / `pending` on Tauri **desktop** (platform not `ios` / `android`), checked first, no plugin call | `err("tauri", "unsupported", "scheduling is mobile-only")` |
| `schedule` with an empty `id` or `title`, a non-finite `at`, or `at <= Date.now()` (Tauri) | `err("tauri", "error", "<field> …")` — a caller error: nothing sent, nothing logged |
| `schedule` without permission (Tauri) | `err("tauri", "denied", "notification permission not granted")` — no prompt |
| `schedule` while `window.Notification` is absent (Tauri) | `err("tauri", "unavailable", …)` — checked **before** the earlier reminder is cancelled |
| `cancel()` with no ids / `cancel([])` (Tauri mobile) | cancels every pending reminder / `ok`, nothing called |
| `takeTap()` with no tap held, or a tap on a reminder not scheduled through this API (Tauri mobile) | `ok(null)` (the second case also warns `notify:tauri-tap-unknown`) |
| `takeTap()` on Tauri **desktop**, no IPC | `err("tauri", "unsupported", "notification taps are mobile-only")` |
| `takeTap()` on web (with or without the `Notification` global) | `err("web", "unsupported")`, no message |
| `take_tap` command throws (Tauri) | `err("tauri", "error", message)`, logged `notify:tauri-take-tap-failed` — never `"denied"` |

`"denied"` is produced only from the providers' own **returned** permission signals
(`Notification.permission` / Tauri `isPermissionGranted()`), never guessed from a throw. Every
caught error is also logged via `ctx.log.error` with a `notify:{web|tauri}-{method}-failed` key.

**Permission caching (Tauri).** Each `isPermissionGranted()` plugin call is an IPC round-trip, so
`show()` would pay one per notification. The Tauri provider caches **only a granted state**:
permission is granted once and stays granted for the session, while a *not-granted* state is
exactly what the user flips in OS settings while the app runs. So a `false` answer is never
cached — the next `show()` reads through again and starts working the moment the user grants
permission, with no restart and no explicit `isPermissionGranted()` call. `requestPermission()`
replaces the cache with the prompt's answer (a non-granted answer clears it),
`isPermissionGranted()` asks the plugin on every call and refreshes it (the plugin itself answers from
`window.Notification.permission` when that is not `"default"`, so a change made in OS settings may not
show until the page reloads), and a thrown read is never cached.
The web provider needs no cache — `Notification.permission` is a synchronous property.

### Local notifications: what to know

- **Local only.** No remote push. A tap on a reminder comes back through `takeTap()` / `onTap()`
  (below).
- **`ok` means handed to the OS, not delivered.** The plugin's `sendNotification` returns `void`, so a
  failure inside the native side is not observable here.
- **Timing is inexact.** `schedule` asks for an inexact alarm that still fires in Doze
  (`allowWhileIdle`); it needs no exact-alarm permission (`SCHEDULE_EXACT_ALARM` is denied by default on
  Android 14+, `USE_EXACT_ALARM` is Play-restricted). The OS may deliver minutes late.
- **iOS needs `at` at least one minute ahead** to be reliable — a nearer time may be dropped or shown late.
- **iOS timezone issue.** The plugin passes the date through with a known timezone bug on iOS
  (tauri-apps/plugins-workspace #3256); check a reminder across a timezone change on a device before
  you rely on its exact wall-clock time.
- **iOS `pending()` date is unverified.** How iOS returns `schedule.at.date` from `pending()` (an ISO
  string or seconds since 2001) has not been checked on a device; `at` may be `undefined` or wrong there
  until it is.
- **Numeric id and collisions.** The plugin wants a 32-bit integer id (Android keeps an `Int`), so your
  string `id` is mapped with FNV-1a 32-bit over its UTF-16 code units, masked to 31 bits (`0` becomes
  `1`) — deterministic across launches and platforms (`numericId` in `providers/ids.ts`, not exported
  from the package root). Two different ids can collide (about 1 in 2 billion per pair); that is
  documented, not handled — a collision makes the later reminder replace the earlier one.
- **Replace by id = cancel, then send.** Scheduling the same `id` again first cancels that numeric id,
  then sends the new reminder, so replacing holds on iOS and Android alike. If `sendNotification` throws
  after that cancel, the earlier reminder is already gone and the result is `err("tauri", "error", …)`.
- **The pending id table.** The plugin's `pending()` reports numeric ids only (no `extra`), so the
  provider keeps a table `numeric id → your id` in the webview `localStorage` under `moku-notify-ids`
  (a JSON object). A successful `schedule` writes it, `cancel(ids)` prunes it (after the plugin
  confirmed), `cancel()` clears it. Absent, damaged or throwing storage falls back to an in-memory
  table for the session — never an exception. `pending()` skips entries that are not in the table
  (not scheduled through this API). A reminder the OS already showed drops out of `pending()` by
  itself; its table entry stays until the next `cancel`, which is harmless.

### Taps: what to know

- **Native holds the tap, we take it.** When the player taps a reminder, native (`@moku-labs/native`
  0.3.31, `tauri-plugin-notification`) holds that tap until the `plugin:notification|take_tap` command
  takes it; the command answers it and clears it atomically, so one tap is taken once. A tap that cold
  started the app is held the same way until it is taken. Desktop never holds one.
- **The id comes back from `extra`.** `schedule()` sends your id as `extra.mokuId` and your `data` as
  `extra.data`; a tap reads both back. A tap without a usable `mokuId` is named through the id table
  (`moku-notify-ids`); a number the table does not know is not ours: `ok(null)` and a warn.
- **`onTap` takes the tap at three moments** — on subscribe (the cold-start tap), on the plugin's
  `actionPerformed` event (a tap while the app runs), and when the app comes back from the background
  (`visibilitychange` to a page that shows, and `tauri://resumed`). The event payload is never read:
  every moment calls `take_tap`, so a tap that fires on the event *and* on resume is still delivered
  once (D-TAP-1). Do not "optimise" this by reading the payload. One more take follows as soon as the
  watch has registered, so a tap whose event fired while the watch was still registering is not missed.
- **One shared watch.** The native/document registrations start with the first listener of a running
  app and stop with the last `off()`. Listeners live in notify state and survive `app.stop()`: notify's
  `onStart` restarts the watch and takes once when listeners exist, so a listener subscribed before
  `app.start()` (or in another plugin's `onStart`) still gets the cold-start tap (D-TAP-2).
- **Every listener gets the tap.** A tap goes to every listener subscribed at that moment; one that
  throws is logged (`notify:tap-listener-failed`) and does not stop the others.
- **A tap taken with no listener left is kept.** Native forgets a tap the moment it is taken, so a take
  that lands after the last `off()` (the listener left while the take was in flight, or
  `const off = onTap(fn); off();`) keeps the tap in notify state. The next listener gets it, or the
  next `takeTap()` answers it without asking native: once either way. Like native, notify keeps only
  the latest tap: if two different taps land in one listener gap, the older one is replaced.
- **A take in flight at `app.stop()` still lands.** Its tap goes to the listeners still subscribed
  (they survive stop), or is kept as above. `onTap` starts no new take while the app is stopped.
- **`takeTap()` and `onTap()` race fairly.** Whichever take reaches native first gets the tap; the other
  gets `null`. Use one or the other for the same screen.
- **A registration that fails** (no `onAction` permission, an `onAction` that throws at once,
  `@tauri-apps/api/event` missing) is a warn
  (`notify:tauri-tap-watch-unavailable`); the other moments keep working.

## Configuration

None — no field has a real cross-provider meaning in v1 (title/body are per-call). `notify`
declares no `config`, so it is excluded from `pluginConfigs` entirely.

## Events

None — `notify` emits no framework events. It is request/response (`isPermissionGranted`/
`requestPermission`/`show`/`permission`/`schedule`/`cancel`/`pending`/`takeTap` via `app.notify.*`),
plus the `onTap(fn)` callback for taps on local reminders.

## Provider behavior differences

| Aspect | Tauri | Web |
|--------|-------|-----|
| Backing API | `@tauri-apps/plugin-notification` (lazy import) | global `Notification` constructor |
| Availability probe | none (import failure → `"unavailable"`); `schedule()` and `show()` probe `window.Notification` | factory-time feature probe; absent global → all methods `"unsupported"` |
| Permission read | `isPermissionGranted()` plugin call; only a **granted** answer is cached | `Notification.permission === "granted"` (a synchronous property read) |
| Prompt | `requestPermission()` plugin call (returned value mapped to `ok(boolean)`, and it refreshes the cache) | `Notification.requestPermission()` (returned value mapped to `ok(boolean)`) |
| `show()` guard | a `window.Notification` presence probe first (the plugin's permission read dereferences it), then the cached granted state (re-read while not granted), then `sendNotification(options)` | reads `Notification.permission` before `new Notification(title, { body })` |
| `permission()` | plugin `isPermissionGranted()` read as `boolean \| null \| undefined`: `true` → `"granted"`, `false` → `"denied"`, `null` (mobile "not asked yet") → `"ask"` | `Notification.permission`: `granted` / `denied` / `default` → `"ask"` |
| `schedule()` / `cancel()` / `pending()` / `takeTap()` | mobile only (`ios` / `android`); `unsupported` on desktop | always `unsupported` |
| `watchTaps()` (behind `onTap`) | mobile only: plugin `onAction`, `tauri://resumed`, `visibilitychange`; desktop registers nothing | absent — `onTap` is inert |
| `dispose()` | stops every open tap watch and awaits the unregisters (a failed one warns `notify:tauri-tap-unwatch-failed`); idempotent | no-op |

## Integration notes

- **Dependencies:** none declared. `ctx.runtime` (provider selection) and `ctx.log` (error
  reporting) are core-plugin APIs, always injected — never a `depends` edge.
- **Native permissions:** ACL `notification:default`; Rust side `tauri-plugin-notification` with
  `init()`. `@moku-labs/native` codegens both from the `config.system` entry named `notification`.
- **Packages:** `@tauri-apps/plugin-notification` is an *optional* peerDependency, reached only
  via a lazy dynamic import inside the Tauri provider factory — pure-web bundles never include it.
  Taps also reach `@tauri-apps/api` (`/core` for `invoke`, `/event` for `tauri://resumed`) the same
  lazy way; it is an optional peer that the notification plugin package itself depends on.
- **Call `requestPermission()` from a user gesture:** browsers increasingly ignore or auto-deny
  permission prompts not driven by user activation; the explicit flow exists so the prompt can be
  placed correctly.
- **Testing:** stub the web path with `vi.stubGlobal("Notification", fake)` +
  `forceKind: "web"`; the Tauri path requires `vi.mock("@tauri-apps/plugin-notification")` with
  `forceKind: "tauri"` (force-testing rule — see the runtime README). Scheduling needs
  `forcePlatform: "ios"` (or `"android"`) as well, otherwise `schedule` / `cancel` / `pending` answer
  `unsupported`; give the mock `Schedule.at`, `cancel`, `cancelAll`, `pending`, and stub `localStorage`
  (or leave it absent for the in-memory table). Taps need `onAction` on the plugin mock,
  `vi.mock("@tauri-apps/api/core")` with an `invoke` that answers `plugin:notification|take_tap` once,
  and `vi.mock("@tauri-apps/api/event")` with `listen`.
