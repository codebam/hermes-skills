---
name: cloudflare-workers-testing
description: Use when testing/deploying/verifying Cloudflare Workers.
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [cloudflare, workers, durable-objects, vitest, testing, verification]
    related_skills: [test-driven-development, parallel-agent-worktrees]
---

# Cloudflare Workers Testing

Unit tests that mock the platform prove almost nothing in a Workers app: the bugs live in
Durable Object SQL, storage migrations, and route wiring. Run the tests inside workerd with
`@cloudflare/vitest-pool-workers` so DO storage, R2 and the Hono/vite worker are real.

## When to Use

- Writing or fixing tests for a Worker app (routes, DO storage, migrations) in the
  `@cloudflare/vitest-pool-workers` suite.
- Deploying a Worker and proving what the live build actually serves — markers prove what is
  shipped, a driven browser flow proves what it does (`references/browser-e2e-verification.md`).
- Debugging live production behavior — a stuck request, a silent client hang — with `wrangler
  tail` request pairs and D1 write-ledger forensics (`references/live-request-forensics.md`).

## Setup

1. Install the pair — the pool pins the runner:
   `npm i -D vitest@^4 @cloudflare/vitest-pool-workers`
   (pool-workers 0.22+ peer-requires vitest ^4.1; installing vitest 3 first fails with an
   ERESOLVE conflict, so install both in one command and let npm resolve.)
2. `templates/vitest.config.ts` — in 0.22+ the pool is configured as a **Vite plugin**:
   `cloudflareTest({ wrangler: { configPath }, remoteBindings: false })`. The old
   `defineWorkersConfig()` helper from `@cloudflare/vitest-pool-workers/config` no longer
   exists; `@cloudflare/vitest-pool-workers/codemods/vitest-v3-to-v4` documents the new shape.
3. `templates/wrangler.test.jsonc` — a slim copy of the real Worker config: same
   compatibility date/flags, same DO bindings and migrations, but no custom routes and no
   outbound send binding, so a test run can never deliver mail or reach the network.
4. Add a `test` script (`vitest run`) plus one smoke test that boots a Durable Object and
   reads its schema back. The smoke test is what proves the harness before anyone writes
   real tests against it.

## Rules

- **`remoteBindings: false` is required for offline runs.** Otherwise the pool opens a remote
  proxy session and fails asking for `CLOUDFLARE_API_TOKEN`, even for purely local tests.
- **Read state with `cloudflare:test`, address the app with `cloudflare:workers`.**
  `runInDurableObject(stub, (instance, state) => ...)` runs code inside the DO (seed rows,
  inspect `state.storage.sql`); calling public methods on `env.<BINDING>.get(...)` stubs
  exercises the real RPC path the app uses.
- **Assert whether a Durable Object was touched at all, not only what is inside it.**
  `listDurableObjectIds(env.<BINDING>)` (from `cloudflare:test`) lists the instances that
  exist without instantiating one — the only way to prove a negative, e.g. that a setting kept
  the DO out of the request path entirely. Always pair it with a positive control in the same
  file (same delivery, one setting flipped) so a green test cannot come from the trigger being
  broken rather than gated. Background work scheduled through `ctx.waitUntil` needs
  `createExecutionContext()` to capture it and `await waitOnExecutionContext(ctx)` to settle it
  before the assertion, or the fetch has not landed yet.
- **DO alarms are testable — drive them, never sleep.** `runDurableObjectAlarm(stub)` runs the
  alarm handler on demand, and `runInDurableObject(stub, (_, state) => state.storage.getAlarm())`
  reads the armed time, so one test asserts both the schedule and the effect (an alarm set in
  the past fires by itself, no waiting). A fired alarm does not reschedule itself, so the handler
  must re-arm — assert the re-armed time, and run the handler twice to prove idempotence. That
  self-firing is also a determinism trap: a test that must prove nothing fired YET schedules in
  the future and forces the row due with raw SQL, because a row written with a due time of `now`
  can be drained by the runtime before the assertion runs — and when the code under test is what
  arms an immediate alarm (a retry that re-arms at `now`), poll the resulting state with
  `vi.waitFor` instead of asserting once.
- **An outbound fetch needs an injected implementation to be testable.** This pool ships no
  `fetchMock` (check `node_modules/@cloudflare/vitest-pool-workers` before reaching for one) and
  the suite must not touch the network, so the outbound call takes a `fetchImpl` parameter
  defaulting to the global `fetch`, and the test asserts method, headers and body against a stub.
  To cover the ROUTE rather than only the module, `vi.stubGlobal("fetch", …)` plus
  `vi.unstubAllGlobals()` in cleanup does capture the Worker's own outbound calls in this pool
  (same-isolate stubbing), so the end-to-end path — click handler's endpoint, guard, request
  shape — can be asserted instead of faked: use the injected implementation when the stub has
  to survive isolation, the global stub when you want the request the route really makes.
- **Mirror every binding and DO class into both configs — except one whose ABSENCE is the
  feature's off-switch.** A binding added only to the production config makes tests fail in a
  way that looks like a code bug. The inverse is a deliberate design choice worth keeping: a
  feature that must behave "not configured" when its binding is missing (a route answering 503,
  a settings card hidden) stays OUT of the test config on purpose — the pool then exercises
  that path for real, and declaring the binding turns those tests into live-call attempts. Say
  so in a comment inside the test config, because the next wave will otherwise "fix" the
  asymmetry in the name of this rule.
- **Keep the suite deterministic and local**: no network, no model calls, no mail. If a test
  needs a provisioned resource (vector index, queue consumer, live API), it does not belong
  in this suite — assert at the seam instead and say so.
- **Migrations are append-only.** Add a new entry per schema change; never edit an applied
  one. Durable Object SQL has no `BEGIN`/`COMMIT` — wrap multi-statement migrations in
  `state.storage.transactionSync(...)`.
- **Annotate rows from `state.storage.sql.exec`.** The result is untyped, so TypeScript infers
  a shape from the first call site and later property accesses fail to compile — declare the
  row interface beside the query and map into it.
- **Probe a runtime capability with a throwaway spec before designing around it.** Whether an
  SQL feature, a tokenizer or a binding shape exists in THIS runtime is not something a plan
  document or an older runtime answers: write one scratch spec under `tests/` (the pool's
  include glob collects it), exercise the feature through `runInDurableObject` (DDL, writes,
  reads), read the answers, then delete the file. Surface the results by THROWING an `Error`
  whose message carries `JSON.stringify(result)` — a failure message always reaches the log — or
  print them plainly with `--silent=false --disableConsoleIntercept` on the `vitest run` command:
  console output from inside the pool worker is hidden by default and those two flags are what
  surface it. Give each
  statement its own try/catch so one rejection (workerd's authorizer blocks some SQLite
  functions, e.g. `sqlite_version()`) does not hide the rest of the answers. Measured DO
  SQLite full-text capabilities and the exact FTS5 recipe: `references/do-sqlite-fts5.md`.
- **Prefix/substring search in DO SQL: use `substr(LOWER(col),1,length(?)) = ?`, not `LIKE`.**
  `LIKE` treats `%` and `_` in user input as wildcards and DO SQLite restricts pattern shapes;
  the `substr` form is exact, keeps operator input literal, and the same expression serves a
  matching `count(*)` beside the paged select (a bare `count(*)` with the select's own LIMIT
  removed gives a `totalCount` the page can trust).
- **A DO SQL `IN (…)` list is capped at 100 bound parameters.** A lookup built from an
  unbounded id list (attachments for a page of messages, rows for a batch) throws at bind time
  past that ceiling, so chunk the ids at 100 per query and merge the results — the chunk size
  is what keeps the query count bounded, and the same ceiling applies to any generated
  parameter list.
- **Gate order for a Workers change**: regenerate binding types (`wrangler types`) → `tsc -b`
  (or the repo's typecheck script) → `vitest run` → the app build. Run the build once on the
  integration branch, not inside every parallel editing session. A config-only commit gets the
  same gate, not just the typecheck: the test config and the pool derive from the app config,
  so a binding, var or route change can move which paths the suite takes — the run is what
  proves nothing shifted.
- **Decide whether the test tree is inside the typecheck project.** `tsc -b` only checks the
  files its project references include; when `tests/` is not listed, vitest transpiles without
  typechecking and test-side type errors surface only at runtime. Add the tree to a tsconfig or
  accept the gap deliberately.
- **The pool cannot read repository files — inline them as `?raw` imports.** `node:fs` inside
  workerd resolves paths but reads nothing (`no such file or directory, readAll`), so a test
  that inspects a shipped artifact (a manifest, a service worker, an HTML head) imports it:
  `import source from "../public/manifest.webmanifest?raw"` — vite inlines the text at
  transform time and the string is there inside the pool. Text only: a `?raw` import of a
  binary is UTF-8-decoded and lossy, so pin a binary artifact's CONTRACT (the sizes it
  declares, the paths it references) rather than its bytes, or verify the bytes outside the
  pool. And when `tests/` sits outside the typecheck project (previous bullet), `?raw` needs
  no type declaration — but a file-editing tool's ad-hoc lint of a test file is not
  authoritative either; only the vitest run proves it.
- **Assert rejected requests through the route, not through the RPC rejection.** A Durable
  Object method that throws is reported by the pool a second time as an unhandled rejection,
  so `vitest run` exits non-zero even when every test passed (a synchronous throw does not
  reproduce it, and `runInDurableObject` reproduces it too, so it is not a call-style choice).
  Drive the request with `SELF` from `cloudflare:test` and assert the status and error message
  the route returns — that is the contract clients depend on. Do NOT reach for
  `dangerouslyIgnoreUnhandledErrors`: it hides genuine unhandled rejections for the rest of
  the suite. Details: `references/durable-object-rpc-contracts.md`.
- **An `email()` handler is testable without a mail platform.** Build the MIME string, hand the
  handler a stand-in `ForwardableEmailMessage` (`{ from, to, raw: new Response(raw).body,
  rawSize: raw.length }`, cast through `Parameters<typeof worker.email>[0]`), call
  `worker.email(event, env, ctx)` with `createExecutionContext()`, then
  `await waitOnExecutionContext(ctx)` so its `waitUntil` work settles before asserting. Both
  halves matter: a delivered message can look correct while a later read of it fails.
  `templates/inbound-mail.test.ts` is the shape. **Framing errors in the fixture read as app
  bugs**, so build it defensively: a part's headers end with a blank line (the trailing empty
  element in a `join("\r\n")` is what makes the second CRLF) and its body is followed by CRLF
  before the closing boundary — one CRLF short stores a 0-byte attachment, a glued delimiter
  leaks its bytes into the decoded content. Decode the same fixture with the parser directly (no
  worker) against a known-good encoding before believing a surprising size or a missing payload.
- **Pin BYTES, not size or type, when a payload crosses a decode or transcode step.** A corrupted
  payload keeps its content type, its magic bytes at the start and a length within a byte or two
  of the original, so a row-level assertion stays green while every consumer fails to decode it —
  exactly how a parser that drops one byte per line stayed invisible until the stored file was
  compared to the source. Assert byte identity for every input encoding the code accepts (base64,
  quoted-printable, 8bit/binary/absent) in one matrix test, and drive it through the real entry
  point rather than the helper.
- **Errors crossing the DO RPC boundary lose their class.** A thrown subclass arrives at the
  caller as a rebuilt `Error` whose `name` is generic and whose message carries the original
  class name as a prefix (`RuleValidationError: Unknown folder: ...`), so an
  `instanceof`/`name` guard falls through and the route answers 500 instead of the intended
  400. Match the message prefix as well, and validate at the edge with a helper shared with
  the DO so bad input never becomes an RPC round-trip.
- **Static hosting has two hard walls: 25 MiB per file, and no `Content-Encoding` you set yourself.**
  Pages and Workers static assets both reject any single file over 25 MiB, and the edge strips
  `Content-Encoding` set through `_headers` *or* through a Pages Function — so a pre-gzipped
  asset is delivered as gzip bytes under its declared type and dies at the consumer (a WASM
  build fails with `expected magic word 00 61 73 6d, found 1f 8b`). Anything that big belongs
  in R2 with the consumer pointed at it. A `curl` that sends `Accept-Encoding: gzip` shows the
  header present while the browser still fails, so verify compression through a real browser,
  never through curl. Worked example of the split (WASM on R2, shell on Pages): the
  `godot-mcp-project` skill's web-export-hosting note.
- **`wrangler r2 object put` writes to a LOCAL simulated bucket unless you pass `--remote`.** It
  prints "Upload complete" either way, so the omission looks like a successful upload and a 404
  on the public URL is the first evidence. `wrangler r2 bucket cors set` is the mirror image: it
  rejects `--remote` and prints its help text instead of erroring, which reads as a usage mistake
  rather than a flag conflict.
- **Deploying from the agent sandbox: strip the environment's Cloudflare credential variables first.**
  The host exports `CLOUDFLARE_*` credentials scoped for other work — observed sets include
  `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_API_KEY` and `CLOUDFLARE_API_TOKEN` +
  `CLOUDFLARE_ACCOUNT_ID` — and wrangler prefers them over the stored OAuth session, so the
  deploy fails any worker they do not cover (`No access to the specified service`, or
  `Failed to automatically retrieve account IDs` when nothing answers). A token scoped for
  Workers 403s on Pages and R2 as a bare `Authentication error`, which reads like the product
  being unavailable rather than a narrow credential — check `whoami` in both modes before
  concluding a service is not enabled. Enumerate what THIS
  session exports (`env | grep '^CLOUDFLARE_'`) and strip every credential var by name — do not
  copy the previous session's list, the set changes. Confirm with the stripped environment
  (`env -u … npx wrangler whoami` prints the OAuth identity and its scope, e.g. `workers`
  write), then deploy as `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_API_KEY npm run deploy` so
  the OAuth session is the one that runs. After the deploy: `wrangler deployments list` shows
  the new version at 100%, and for a tool surface the live `/mcp` handshake
  (`references/tool-surface-contracts.md`) proves which tools the build actually serves.
- **Health-check a local `wrangler dev` by CONTENT, not by status code.** Another app on the
  machine can already own the default port, so a curl loop that stops on HTTP 200 happily
  'confirms' whatever answered — start on an explicit free port and grep the served page for an
  app marker before trusting it.

## Pitfalls

- **Pool fails to start: check the bundled runtime before your config.** The pool drives the
  `workerd` binary shipped with wrangler; if install scripts were skipped during `npm install`
  the binary is unusable and every test dies at startup. Verify with
  `node_modules/@cloudflare/workerd-linux-64/bin/workerd --version`, then re-run the install
  scripts (`npm rebuild`) instead of debugging your config.
- Resolving `@cloudflare/vitest-pool-workers/config` throws "Missing './config' specifier"
  on 0.22+ — that means you are on the plugin API, not that the install is broken.
- `Sourcemap for ... points to missing source files` lines during a run are noise; the
  pass/fail summary is what matters. Same for `Binding AI needs to be run remotely` uncaught
  exceptions when the test config carries a model binding and some code path reaches it — keep
  model calls out of tests by turning the feature off through settings data, and read the
  summary rather than the log.
- **`fetch()` inside the pool is an OUTBOUND request, not your app.** Only `SELF.fetch` (from
  `cloudflare:test`) reaches the Worker under test; a bare `fetch(url)` leaves the worker and can
  return a REAL internet response — a 404 HTML page from the probe URL's actual domain reads
exactly like your route 404ing, and one such probe nearly became a bug report. When a probe shows
  a failure, confirm it addressed the app (`SELF`) before believing the result.
- Tests asserting on SSR/HTML output are brittle in this pool; assert on the API response
  and the storage row instead.
- A DO test that mutates storage in one test can leak into the next — use a fresh mailbox
  name / instance id per test rather than resetting shared state.
- **A user-facing hang with no error is a request that never completed — localize it before
  theorizing.** Clients usually have no request timeout, so one stalled response leaves the UI
  waiting forever, silently; `await stub.fetch(...)` calls into a Durable Object with no timeout
  are the first suspect in the handler. `wrangler tail` request-pair evidence (an arrival line
  with no completion line) places the stall on a specific request, and the app's change-log
  tables show exactly which write never happened. Recipe: `references/live-request-forensics.md`.

## Support files

- `templates/vitest.config.ts` — known-good pool config (plugin API, offline-safe).
- `templates/wrangler.test.jsonc` — slim test-only Worker config (no routes, no send binding).
- `templates/inbound-mail.test.ts` — deliver a MIME message through a Worker's `email()` handler
  and assert what it stored plus what a later read serves.
- `references/durable-object-rpc-contracts.md` — how DO RPC reports rejections, what error
  identity survives the boundary, how to assert route contracts from tests, and the
  `agents`-framework `destroy()` quirk.
- `references/tool-surface-contracts.md` — pinning an app's agent and MCP tool lists as tests
  (live `/mcp` handshake, exported tool factory).
- `references/do-sqlite-fts5.md` — what DO SQLite's FTS5 actually supports (external-content
  tables, `rebuild`, column-scoped sync triggers, trigram tokenizer), its measured matching
  behaviour for quoted terms and short terms, the escaping rules operator input needs, and the
  throwaway-spec probe recipe for feature-detecting the runtime.
- `references/deploy-and-migrations.md` — what has to run after `wrangler deploy` (usually
  nothing), the two migration layers, what a live URL can and cannot prove, and how to prove
  which features a live build actually contains (deployments timeline + live-bundle fetch).
- `scripts/live-worker-markers.py` — fetch a deployed worker's live bundle through the
  Cloudflare API and count feature markers; the evidence step before reporting a build as live.
- `references/live-request-forensics.md` — localizing a stuck request in production: `wrangler
  tail` request-pair analysis, no-timeout DO awaits as first suspects, D1 write-ledger
  reconstruction, and the browser evidence worth asking for.
- `references/browser-e2e-verification.md` — driving a headless browser (agent-browser) through
  a file-upload/UI flow against local and live origins: hidden file inputs, eval assertions,
  byte-identity round-trips, and evidence capture.
