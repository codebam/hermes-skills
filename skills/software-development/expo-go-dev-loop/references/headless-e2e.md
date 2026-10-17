# Headless E2E for a locally served web build

Hermes's browser tool refuses loopback/private targets by design, so local app
E2E runs as a host-shell script instead: puppeteer-core + the system Chromium.
This recipe works for an Expo web export and any other locally served SPA.

## Setup

- Chromium is on PATH as `chromium` (`/etc/profiles/per-user/codebam/bin/chromium`).
- `npm i -D puppeteer-core` in the app repo — no browser download; point
  `executablePath` at the system binary.
- Launch flags that work headless in this sandbox:
  `args: ['--no-sandbox', '--disable-dev-shm-usage', '--user-data-dir=/tmp/<profile>']`.

## Recipe

1. Export + serve: `CI=1 npx expo export --platform web --output-dir dist-web`,
   drop any fixture data the app will fetch into the served directory, then
   `(cd dist-web && python3 -m http.server <port> --bind 127.0.0.1 &)`.
   Confirm with a bounded readiness loop (`curl -sf .../status` retry) — never a
   bare sleep.
2. Capture `page.on('pageerror')` and console errors from the start; report them
   at the end (unexpected ones = test failure).
3. Boot the app and assert the first screen with
   `page.waitForFunction(() => document.body.innerText.includes('...'))` — RN-web
   renders async; fixed sleeps flake.
4. **Install network stubs before triggering the flow that syncs.** Screens that
   auto-fetch on mount fire immediately on navigation/identity change, so a stub
   added later races the real request. Override `window.fetch` (keep `orig` for
   everything else) and synthesize a `new Response(JSON.stringify(payload))`
   shaped like the real API; have the stub read fixture data from the same
   origin (a file served next to the bundle).
5. Clicking RN-web Pressables: match on exact trimmed text, then dispatch a full
   burst — `pointerdown, mousedown, pointerup, mouseup, click` with
   `{bubbles: true, cancelable: true, composed: true, view: window}` — a lone
   `.click()` is not reliable.
6. Element shapes: multiline RN `TextInput` renders as `<textarea>`; plain
   inputs as `<input>`. Type with `page.type(selector, text)`.
7. Screenshot key screens (`page.screenshot({ path: '/tmp/...' })`) — instant
   evidence for the user and a fast layout check.
8. Keep the whole journey in ONE script run: reloads wipe page-session state
   (in-memory storage fallbacks, patched `fetch`), so early setup must survive
   to the last assertion.
9. End with a distinctive success line (`SMOKE OK`) and throw on failure so the
   run is CI-shaped (`node scripts/<name>.mjs` in npm scripts).
