---
name: agentic-inbox
description: Use when working on the agentic-inbox email app.
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux, macos]
metadata:
  hermes:
    tags: [agentic-inbox, cloudflare-workers, durable-objects, email, project]
    related_skills: [cloudflare-workers-testing, parallel-agent-worktrees, feature-gap-analysis]
---

# agentic-inbox

A self-hosted email inbox on Cloudflare Workers: Hono API, React Router 7 UI, one Durable
Object with SQLite per mailbox, R2 for attachments, Workers AI for classification and drafting.
Repo `/home/codebam/Documents/git/agentic-inbox` on this machine — confirm paths with grep,
they move. Subsystem index: `references/architecture-map.md`. The companion Expo phone client
lives in `agentic-inbox-codebam-mobile` (public repo) and drives the same deployment through
the scoped surface with `ain1_`/`ain2_` keys (scopes read/draft/send/manage) — a change to the
scoped surface's tool map or wire shapes is a change to that client's contract, so after a
surface deploy re-run its live E2E (`scripts/e2e-live.mjs`) as the cross-repo check (the All
Accounts view rides its own 10k leg there, global keys only).

## When to Use

Any work on the agentic-inbox app: a feature or fix, a wave of parallel features (pair with
`parallel-agent-worktrees`), verification and deploy handover, or roadmap/planning questions.

## Guardrails (never break these)

- **The MCP surface carries the send and reply tools, and they are operator-authorized only.**
  `send_email` and `send_reply` are registered on `workers/mcp/index.ts` ALONE — the per-mailbox
  agent surface (`workers/agent/index.ts`) carries no send tool, and the agent list in
  `tests/tool-parity.test.ts` is the authority on what it does carry. A grep that finds send
  tooling is expected, not a guardrail breach; "send parity" work means the MCP schema plus
  `toolSendEmail` in `workers/lib/tools.ts`, never adding a send tool to the agent surface. What the design
  forbids is an AUTONOMOUS send: never call one on your own initiative, and never wire a rule or
  automation to one. Drafting is unrestricted, and `verifyDraft` still guards every send path.
  When adding rule actions that send (forward, auto-reply), keep them out of the agent/MCP rule
  tools entirely — those actions exist for automations the operator authored, and they live in
  `workers/lib/rule-outbound.ts`.
  The scoped access-token surface (`workers/lib/scoped-surface.ts`) likewise carries
  `send_email`/`send_reply`, reachable only with an operator-minted per-mailbox token — minting
  a token IS the operator's authorization, so a grep finding send tooling there is expected; the
  forbidden thing never changes: nothing autonomous may call those tools. Sending through the
  scoped surface keeps `verifyDraft` fail-closed like every other path.
- **`verifyDraft` stays on every outbound path** (draft, reply, forward, MCP), and its real
  contract is narrower than its doc comment: it returns `""` when the AI call throws (the
  comment promises the original body — read the `catch`, not the comment) and returns the
  body untouched when the reply text is under 20 characters. A caller must read an empty
  result for content that had some as "the verifier could not run", never as a content
  refusal, and a guard refuses only on the part it actually sends — verify the html when
  present, else the text. Refusing on `html === "" || text === ""` fails an image-only or
  blank body (whose derived plain-text alternative is legitimately empty — `ensureMessageBody`
  ships `text: ""` for it) and reports an AI outage as unverified content; that pair of
  defects is what made every queued send refuse. The guard is deliberately FAIL-CLOSED — an
  outage blocks the send, as on the agent/MCP paths — so keep the row's reason truthful and
  point at Settings; do not flip it to fail-open without the operator's say-so. Every AI call
  on a send path passes the mailbox's resolved model (`resolveMailboxModels(env, mailboxId)`),
  never the bare default, or Settings overrides are silently ignored. A body over 20
  characters of reply text reproduces the live AI failure in the pool — its `env.AI` cannot
  run remotely, so `verifyDraft` throws and returns `""` exactly as live — while shorter
  bodies never reach the AI at all.
- **Spam stays undraftable**, and a blocked sender's mail is still stored in Spam — never
  silently dropped. The Clef-flash reply gate (`categorization.expectsReply`) gates AUTO-draft only:
  a draft the operator asks for (chat, MCP, composer) goes through the same paths, never
  around this setting's reach.
- **Trash semantics**: `delete` is trash-aware (already in Trash → purge, otherwise → Trash);
  permanent purge only from Trash or via an explicit `permanent` flag.
- **Sender-controlled URLs get one guard, and stay click-only.** Any Worker-initiated fetch to a
  URL taken from message content — one-click unsubscribe (no body read) and the remote-image
  proxy (image mode, capped) — goes through the single shared module
  `workers/lib/ssrf-guard.ts`: https only, no credentials in the URL, no IP-literal or
  `localhost`/`.local`/`.internal` host, port 443/8443 only, redirects refused, a timeout. The
  action fires on an explicit operator click and never on render — and it is deliberately NOT
  exposed as an agent or MCP tool, so no model can fire a sender-controlled request. The
  scoped surface is the deliberate exception: minting a token IS the operator's authorization
  and no model rides along, so sender-fetching tools live THERE and only there — `get_image`
  (the image relay a token client uses to inline message images, read scope) and
  `unsubscribe_email` sit in `SCOPED_SURFACE_ONLY_TOOL_SCOPES`, a separate map the /mcp gate
  never merges; ordinary mailbox tools go in the mirrored `SCOPED_TOOL_SCOPES`. Both maps are
  pinned by tests, so a new scoped tool updates its map plus those pins.
- **Remote images never load from the sender's servers.** After opt-in the body is rewritten to
  the same-origin route `/api/v1/mailboxes/<id>/image-proxy?url=` and the iframe CSP is
  `data: cid: <appOrigin>` in BOTH modes — `https:` is never allowed again, so a proxy-refused
  image (http-only, over 5 MiB, outside the type allowlist, never SVG) renders broken instead of
  loading directly. Bytes cache in R2 under `image-proxy/` (key: sha256 of the URL) with a
  30-day cron sweep. A new remote-media path extends `ssrf-guard`'s image mode and the rewrite
  helper in `shared/remote-images.ts` — it never grows a second fetch.
- **A sandboxed iframe's subresource requests carry NO cookies, so the PAGE fetches a body's
  app-origin images itself.** `EmailIframe` is `srcdoc` + `sandbox="allow-scripts"` (no
  `allow-same-origin`), so its document has an opaque origin and Chromium sends everything it
  requests as `Sec-Fetch-Site: cross-site` with the cookie jar ignored — probed for
  SameSite=Lax/None/Strict, while unsandboxed and `allow-same-origin` controls sent them fine.
  Behind Access that made the image-proxy route AND the inline-attachment route answer the
  302-to-login, and the CSP refused the login page as an image: remote and inline images were
  broken in production while dev (Access skipped) looked fine. The shape to keep: the page
  fetches those routes first-party (`app/lib/body-images.ts` → `loadBodyImages`: same-origin
  credentials, `image/*` only, 5 MiB/image, 12 MiB/message, 6 wide, deduped, abortable) and
  renders the body with the bytes inlined as `data:` URLs (`inlineBodyImages`, always with
  `fallback: BLOCKED_IMAGE_DATA_URI` so a reference with no bytes never reaches the iframe) —
  which is why the CSP stays `data: cid: <appOrigin>`. Any new body subresource that needs the
  session takes this path, never an iframe-initiated request. Open follow-up: unrelayable remote
  refs (http-only) are still left to the CSP, so they log one console line each.

## Verify, then deploy

- Gate every change (in the worktree AND again on `main` after merging):
  `npm run typecheck` → 0 · `npx vitest run` → 0 with all files · `npm run lint` → 0 ·
  `npm run build` → 0. Read each gate's REAL exit code: piping one through `tail`
  (`npm run typecheck | tail -3`) returns the pipe's last status, so a failed gate reports
  green — capture `$?` from the command itself (`set -o pipefail`, or write to a log then
  `echo $?`), and put that in child briefs too.
- ESLint (`eslint.config.js`, flat) is type-aware for `app/`, `workers/`, `shared/` and the
  root config files; `tests/` and `scripts/` belong to no tsconfig, so they get syntax-level
  rules only (making the test suite type-checked is a separate ~150-error job). In a parallel
  wave the lint gate is repo-wide, so scope each child's check to its own paths:
  `npx eslint <paths> --max-warnings 0`.
  `.worktrees/**` must stay in that config's `ignores`: a worktree is a full copy of the
  codebase, and linting the repo root with a few present makes ESLint build a program per
  tsconfig project and abort with an out-of-memory core dump (760 vs 133 TS files). `eslint .`
  and `eslint <dir>` can also disagree on the same file — `projectService` builds different
  programs — so verify a slice with the repo-wide command before calling it clean.
- `npm run deploy` is `npm run build && wrangler deploy`. Nothing else to run afterwards: DO
  SQL migrations apply inside the `MailboxDO` constructor on each mailbox's next request, cron
  triggers and wrangler-level DO migration tags ride the deploy. There is no D1 in this app, so
  `wrangler d1 migrations apply` is never part of the procedure. **Deploy is normally his step,
  but he can delegate it in the dispatch order — then it is yours to run**: gate the tree being
  deployed (`main`; a mid-wave order deploys the feature branch's checkout, so gate the branch —
  and state which tree is live, because unmerged siblings are not, and the merge-train redeploy
  supersedes it), `npm run deploy` from the host shell — with the host's `CLOUDFLARE_*`
  credential vars stripped so the wrangler OAuth session answers (`cloudflare-workers-testing`)
  — then the marker probe against the new live bundle (for a tool surface, the live `/mcp`
  handshake lists the shipped tools) and the wave log's deploy line with the observation time. A delegated deploy ships
  the working tree, not GitHub history — no push is implied, so report the push state as its
  own open item.
- Production fails closed without the `POLICY_AUD` and `TEAM_DOMAIN` secrets (Cloudflare
  Access): a 403 "Access must be configured" means they are missing, the Access redirect means
  they are fine. The access middleware gates every path it is not explicitly exempted from, so a
  route that must answer people OUTSIDE Access (a recipient-facing download link, a public
  unsubscribe page) needs TWO changes: an exemption for its exact path prefix where the
  middleware keeps them (grep the `/mcp` branch for the precedent) and an operator-side Access
  bypass policy for that prefix — Access challenges at the edge first, so without the policy the
  Worker never sees the request. Put the policy in the deploy handover. Neither identifies the
  live build: `wrangler deployments list` carries the
  deploy timeline (oldest first — the newest deploy is the last entry), and the live-bundle
  fetch below says which features the build actually contains — deploys here carry no commit
  metadata.
- **The stdio bridge prefers `MCP_AUTH_TOKEN` over its `wrangler auth token` fallback, and once
  either env var is set the env path is exclusive** — no wrangler call happens, so a bad env
  token fails loudly instead of quietly falling back. On this host the NixOS launcher
  (`home/email-mcp.nix` in `/persistent/etc/nixos`) exports the `email-api-key` sops secret as
  that variable for BOTH harnesses (`/mcp` accepts both credential kinds: a Cloudflare API token, and a Settings-minted
  scoped token (`ain1_…`) — the sops secret is the scoped kind, and the session it opens is
  bound to that token's mailbox with its read/draft/send scopes);
  the NixOS-side wiring is `declarative-hermes-config` territory. Verify a provisioned key's
  VALUE before blaming the code: run a zones lookup and `GET /user/tokens/verify` against CF
  from the host with the file's own contents — a revoked or malformed value answers 400 code
  6003 "Invalid request headers" exactly like garbage, a good one 200 — and check its shape
  (legacy: 40-char alphanumeric; scannable: `cfk_`/`cfut_`/`cfat_` + 40 chars + checksum). When a key has been provisioned, the remaining question is the EDGE, not the
  bridge: `POST /mcp` with a bearer answers **302 to `<team>.cloudflareaccess.com`** while the
  prefix still sits behind Access — the Bypass policy is missing or not matching the path
  (setup calls for both `/mcp` and `/mcp/*`) — and the Worker's own **401** (bare JSON error,
  `WWW-Authenticate: Bearer`) once the request gets through. `GET
  /.well-known/cloudflare-access-protected-resource/<path>` is the edge's public discovery
  doc; it names the auth methods offered to a machine client, so only interactive `cloudflared
  access curl` means a headless bridge cannot connect until a Bypass exists. Access policy
  edits are a dashboard step — the credentials this environment holds (Workers-scoped sops
  key, account-read wrangler OAuth) cannot manage Access — so put the policy in the handover
  rather than probing Access APIs.
- **A scoped session sees exactly one mailbox — cross-mailbox reads take the operator bridge.**
  With the sops `email-api-key` (`ain1_…`) exported as `MCP_AUTH_TOKEN`, `/mcp` binds the session
  to that token's mailbox: `list_mailboxes` answers only the bound mailbox and any call naming
  another mailbox answers an isError refusal (the same tool-name gate covers the all-mailboxes
  tools) — by design, not a bug. To read a DIFFERENT mailbox (his `codebam@codebam.ca` when the
  token binds another), drive `scripts/mcp-bridge.mjs` directly with `MCP_AUTH_TOKEN` UNSET so it
  falls back to the `wrangler auth token` operator credential, and speak MCP JSON-RPC over its
  stdio (initialize → `notifications/initialized` → `tools/call`); read-only unless the operator
  authorized a send. Ready-made CLI: `scripts/bridge-call.py` (saves the raw response, parses it
  offline). Payload pitfalls: the tool result's `content[0].text` is a JSON *string* needing a
  second parse, and `get_thread` returns a `messages` array — `.get("emails", [])` silently
  yields zero messages from a perfectly good response. Folder ids: the drafts folder is
  `draft` (singular); `list_emails` with `drafts` answers an empty array, not an error, so a
  "missing" draft is usually that. `draft_reply` auto-appends the quoted original under the
  html you pass, while `update_draft` writes exactly the html it is given (the quote is NOT
  re-added) and ROTATES the draft id: `newDraftId`/`oldDraftId` come back in the response and
  the retired id then answers `Email not found`. List `draft` before creating one: a reply
  draft the operator wrote in his own client can already be sitting there, and his wording
  (offered times, length) outranks a freshly invented draft. Draft body formatting: the MCP
  draft tools ALWAYS run `verifyDraft` (update_draft has no off switch); it strips the html to
  FLAT text (every tag becomes a space, whitespace collapses) before the model cleans it, and
  rebuilds via `textToHtml` (one pre-wrap div, newlines to `<br>`) whenever the model's output
  differs from that stripped text, which is what flattens paragraph spacing in a draft. A
  `<div>`/`<br>` layout and html entities (`&#39;`, `&#8212;`) do not survive that rebuild. To
  keep the layout, compose in the composer's canonical shape: a single
  `<div style="white-space:pre-wrap">` with `<br><br>` between paragraphs and LITERAL
  characters (no entities); the model's output then matches the stripped text, verifyDraft
  keeps the original body verbatim, and the spacing survives (verified by read-back).
- **A live bridge caches its resolved credential for its whole lifetime and re-resolves only on
  a Worker 401.** Rotate the credential a running bridge already read (or let wrangler rewrite
  its config) and it keeps presenting the old one; the Worker answers **403**, which never
  triggers the refresh, so it stays broken while a fresh CLI run with the same credentials
  succeeds — "CLI 200, app-session 403" is the signature, and it means a stale PROCESS, not
  config. Fix: kill the stale bridge; `hermes serve` and the gateway spawn a fresh one on the
  next call.
- **Workerd brand-checks its Web API built-ins — never invoke a stored native `fetch` as a
  method of another object.** `ctx.fetcher(url)` where `fetcher` is the global `fetch`
  throws `TypeError: Illegal invocation` synchronously, so a module that parks
  `globalThis.fetch` on a context object and method-calls it fails on EVERY live request
  while the pool stays green (a plain-function test fake skips the check). It made every
  live `/mcp` token verification answer 502 "Failed to reach the Cloudflare API while
  verifying the token" from day one. Call an injected fetcher unbound (pull it into a local
  first), and pin it with a test fake that enforces the same brand check —
  `tests/mcp-auth.test.ts` is that example; `ssrf-guard`/`webpush` already call their
  fetchers unbound.
- **A feature gated on an operator-provisioned resource ships DORMANT, and its binding is not
  declared until the resource exists.** A `wrangler.jsonc` binding for an index or bucket that
  has not been created fails `wrangler deploy` outright, so the wave must not add it: read the
  binding through a guarded optional lookup (a typed cast plus a runtime check, not the
  generated `Env` type), answer a clear "not configured" result at every use site, and put the
  provisioning step — create the index, generate the keypair, set the var and the secret — in
  the deploy handover as an operator step. The same shape covers a feature whose delivery
  cannot be exercised in the pool: build the seam injectable so tests pass fakes, require a
  round-trip test of whatever CAN be proven locally (encrypt and then decrypt with a
  test-generated keypair; a token verified against its own public key), and state the live gap
  plainly instead of faking an end-to-end test.
- **"Is it live?" is answerable from evidence.** Fetch the running script through the
  Cloudflare API (`/workers/scripts/<name>/content/v2`; the OAuth token is already at
  `~/.config/.wrangler/config/default.toml`) and count markers only the new code carries
  (table names, tool names, header strings). Recipe + script:
  `cloudflare-workers-testing` → `scripts/live-worker-markers.py`. A tool surface has a second,
  end-to-end check that needs no bundle fetch: the live `/mcp` handshake with the wrangler OAuth
  token as bearer lists exactly the tool names the deployed build serves
  (`cloudflare-workers-testing` → `references/tool-surface-contracts.md`). Read-only wrangler/API
  access — and, when delegated, the deploy — needs the wrangler config's stored OAuth
  (`~/.config/.wrangler/config/default.toml`); settle availability with ONE probe
  (`env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_API_KEY npx wrangler whoami` answering with the
  account; the exported env token alone fails with "Failed to automatically retrieve account
  IDs", so unset it for every wrangler call), never from how the session launched. The deploy
  itself stays the operator's step unless he delegated it (see above) — the proven invocation
  is `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_API_KEY npm run deploy`, and the same `env -u`
  prefix before `npx wrangler auth token` mints the live-probe bearer. When the probe cannot run
  at all (no readable wrangler config), record the deploy in the wave log as
  operator-confirmed, mark the marker re-probe pending for a session that can run it, and do not
  phrase it as verified — this operator audits present-tense claims.
- Mechanics live elsewhere: `cloudflare-workers-testing` for the pool and deploy details,
  `parallel-agent-worktrees` for multi-feature waves.

## Working conventions

- Features go through worktrees: `git worktree add .worktrees/<name> -b feat/<name>`, then
  symlink `node_modules` from the repo root (never `npm install` inside a worktree) and copy
  the gitignored helpers in — `.hermes/tools/fsedit.mjs` (edit through it, or a quoted heredoc,
  and verify the byte count, since a write that reports success can land empty here) and
  `.hermes/tools/ts-error-sources.mjs` (error triage). None of these are tracked, so a fresh
  worktree has none until you copy them. Also copy the other gitignored artifacts a worktree
  lacks — `worker-configuration.d.ts` and the `*.tsbuildinfo` files — so a
  child's first scoped lint/typecheck sees real generated types (`npm run typecheck`
  regenerates them, but a child's first `npx eslint` does not). Leave `.react-router/` out of
  the copy list — a copied one goes stale and gets removed anyway; the tooling regenerates
 what it needs.
 - **Mobile release builds (the APK handover)**: the release version lives in TWO files —
 `app.json` (`version` / `android.versionCode`, what a future prebuild regenerates from) and
 the generated `android/app/build.gradle` (`versionCode` / `versionName`, what the build
 actually reads); bump BOTH when building without a fresh prebuild. Verify beyond badging
 (`~/Android/Sdk/build-tools/37.0.0/aapt2 dump badging <apk>`): dump the embedded bundle
 (`unzip -p android/app/build/outputs/apk/release/app-release.apk assets/index.android.bundle`)
 and grep it for strings only the new code carries — Hermes bytecode stores any string
 containing a NON-ASCII character ("…", emoji, accents) as UTF-16LE, so a plain ASCII grep
 reports a present string as ABSENT; search a pure-ASCII fragment or the UTF-16LE byte
 pattern (`grep -aoP 'L\x00o\x00a\x00d\x00i\x00n\x00g'`).
- **A wave's children can end `completed` with nothing committed.** A child that exhausts its
  context can stop with a clean-looking report while its worktree still holds the whole change
  uncommitted (and its gates unrun). Before the merge train, verify EVERY branch yourself —
  `git -C .worktrees/<n> log --oneline -3` plus `status --short`, and read the change surface:
  `git diff <base>..<branch> -- tests/ | grep '^-'` lists every removed test line, where only an
  import or an updated assertion is acceptable, so a weakened pin cannot ride a green gate into
  the merge. Finish the missing gates and commit as the parent when needed, and brief children
  to commit each coherent step as they go.
  A commit in the sandbox fails with `gpg failed to sign the data ... Timeout` (the global git
  config sets `commit.gpgsign=true` and pinentry gets no TTY) — commit with
  `git -c commit.gpgsign=false commit ...`; existing history here is unsigned too, merges
  included — a merge commit needs the same `git -c commit.gpgsign=false merge --no-ff <branch>`
  wrapper.
- **WebCrypto under this repo's TS 5.8 wants `Uint8Array<ArrayBuffer>`, not a generic `Uint8Array`.** `crypto.subtle.digest`/`encrypt`/`importKey`/`verify` reject `ArrayBufferLike`-backed views, so a helper handing a `Uint8Array` to WebCrypto must return `Uint8Array<ArrayBuffer>` (a fresh `new Uint8Array(...)`, `getRandomValues` or `.slice()` result satisfies it; an annotated `Uint8Array` parameter does not) — a VAPID/aes128gcm module hits this on nearly every signature.
- **In this pool (vitest-pool-workers 0.22.0) there is no `fetchMock`; capture outbound calls by swapping `globalThis.fetch` and inject extra vars by spreading the imported `env`.** Clone the request at capture time and read the body off the clone (`text()` or, for binary, `arrayBuffer()`), restore the original in `afterEach`; for a handler whose env needs a var the test config does not carry, `{ ...env, VAPID_PUBLIC_KEY: ... }` keeps every binding intact — the DO calls land on the same instance the test seeds through (probe-verified). Use the same swap to pin a CLIENT↔SERVER contract, not just an outbound call: capture the body the client module (`app/services/api.ts`) actually puts on the wire, run it through the server's own validator, and feed it to the real route — a route test that hand-builds the request body stays green while the client drifts, which is how the push subscribe 400 rode through a whole wave.
- Trust the compiler over the file viewer: `read_file`'s line numbers DRIFT from the real file
  (seen up to ~4 lines off), so locate code by content anchor, never by a line number read
  elsewhere. `node .hermes/tools/ts-error-sources.mjs <flag>` runs tsc with a strictness flag
  forced on and prints every error joined to its REAL source line — use it for error triage.
- `write_file`/`patch` frequently report "Post-write verification failed ... The patch did not
  persist" while the write DID land. Confirm with a raw read (`node -e` regex test on the file)
  before re-sending, or edit through `.hermes/tools/fsedit.mjs`, which is anchor-checked and
  fails loudly instead of corrupting. The display can lie the other way too: a
  credential-like string in the content (a bearer-header example in a doc) echoes back as
  `***` in tool output while the file's bytes are intact — grep the file or read the diff
  before "repairing" text that was never broken. Verify with BOOLEAN probes on the file bytes,
  because even the probe's echoed output is redacted: a `node -e` `includes()` whose needle is
  assembled from fragments (`'Bearer <' + 'consumer token>'`) answers true on a healthy file
  while a search for the mangled form finds 0 — a "mangled" line that grep cannot find is
  proof nothing was ever wrong. The tool also hard-REFUSES some writes outright
  (`stale_write_blocked`, or "last read with offset/limit pagination") when it has not seen the
  file's full current content at that exact path — a refusal means nothing was written, so do
  not answer it with another read/retry loop: pipe the content in from a quoted heredoc with
  `node .hermes/tools/fsedit.mjs write <path>` and check the byte count it reports. The
  auto-lint a write triggers is a repo-wide `tsc` without the generated worker types, so it
  answers with hundreds of unrelated errors — scan that dump only for errors naming the files you
  just touched (a missing import reads as `Cannot find name '<symbol>'`, and it is the one line
  that matters); when that noise is not wanted, create or rewrite
  a `.ts` file through a `node` script (`fs.writeFileSync`) or a `/tmp` snippet plus fsedit
  instead of `write_file`.
- **Multi-file edits: one script, asserted anchors.** Hold every edit in a single `node` script
  as an `{file, old, new}` triple, count occurrences of `old` for EVERY edit first and write
  nothing until all anchors are validated — applying as you go leaves the earlier edits in place
  when a later anchor misses, and the remaining set then has to be re-derived against the
  now-changed file; a missed anchor names the edit instead of silently doing nothing. Apply every edit for one
  file to a SINGLE in-memory copy and write once: re-reading the file per edit and writing after
  each one makes the last edit win and silently drops the earlier ones for that file. A miss
  means the anchor text differs from what you read: dump the real bytes (a `node` slice printed
  with `JSON.stringify`, or `cat -A`) and count the shared substring's occurrences before
  rewriting it — two lookups of the same shape in one expression are easy to attribute to the
  wrong line. Write that script to a file
  (`write_file` under `/tmp`) and run `node /tmp/<name>.mjs`: never inline it through the
  shell's `node -e`, because an apostrophe anywhere in the payload closes the single-quoted
  argument and bash dies with a syntax error before any edit applies. When the exact indentation is
  uncertain, do not embed tabs in the anchor: find the line by a distinctive substring and
  insert relative to it (or to the first closing line after it). Tab depth counted from a
  `read_file` view is wrong often enough that anchors silently miss, and every miss costs a
  round-trip. When a wrapper edit's anchor starts mid-line, extend it to include that line's
  leading indentation — otherwise the existing tabs stay in front of the new wrapper line (it
  doubles) while the wrapped block's first line loses its indent.
- Untracked scratch directories (e.g. a local `.tsprobe/`) do not survive here — keep throwaway
  configs and outputs under `/tmp`, or expect to recreate them.
- Migrations are append-only: add a new numbered entry at the END of `mailboxMigrations`
  (`<n>_<what>`) and mirror it in `workers/db/schema.ts`; never renumber. In a parallel wave,
  assign each branch its own number and name. Two branches that both append at the tail conflict
  keep-both, and each entry needs its OWN `),` closer plus `},` — the conflict shows one shared
  closer, so a marker-only resolution that keeps both sides verbatim leaves the first entry
  unterminated; after resolving, `git diff --check` and the typecheck are the proof. A wholesale purge (`deleteAll()` on the mailbox
  DO) must re-apply the migrations in the same call — the constructor does not re-run on a live
  instance — and the purge order is data first, listing marker last, so a failure part-way
  leaves the mailbox listed and the delete retryable.
- **Wave-8 additions (2026-09-27): labels, mbox/EML import, MCP send parity.** Labels are migration
  34 (`labels` + `email_labels`), DO CRUD + six routes (`/labels`, `/labels/:labelId`, and
  `/emails/:emailId/labels/:labelId` attach/detach answering `{ labels }`), `list_labels` /
  `add_label` / `remove_label` on both surfaces (the mutators runAudited at the surface), and an
  exact-NOCASE `?label=` filter on the PER-MAILBOX search, matched by label NAME; the all-mailboxes
  route ignores it by design. Every email-delete path drops its join rows through Drizzle —
  `delete(schema.emailLabels)` — so a raw-SQL grep for the table name MISSES them: verify a cleanup
  claim by grepping the schema object or reading the path, never by a SQL-string grep alone. The UI
  mirrors worker types with `import type { X } from workers/lib/<module>` (Template / Label /
  ImportJobRow), never a local duplicate. Import (migration 35) stages the upload in R2
  (`imports/<mailboxId>/<jobId>.mbox`, 50 MiB cap) and drains through the SAME alarm path in bounded
  slices (8 MiB, grown to 32 MiB only for one oversized message; 100 messages/tick; 20k per job) —
  storage only: no AI, no push/webhook fan-out, no rules; dedupe rides `createEmail`'s duplicate
  flag (counted skipped) and the export's mboxrd `>From ` escaping is inverted exactly so a round
  trip is byte-identical. MCP `send_email` now takes cc/bcc/attachments (5 files / 5 MiB of DECODED
  bytes, malformed base64 refused, over-cap refuses before anything is written or sent) through the
  sender seam `setToolSendEmailSenderFactory`; the agent surface still carries no send tool.
- **Wave-9 additions (2026-09-27): thread summaries + attachment text search.** Summaries are
  on-demand only (never stored, cached or sent): `GET /threads/:threadId/summary` beside the thread
  read route, budgets of 20 messages / 24k input chars / 4k output in the pure
  `workers/lib/thread-summary.ts` (DOM-free `htmlToPlainText`, suffix transcript, exact `truncated`
  semantics), a `summarizer` model key (default the fast 8b) resolved with the 2-arg
  `resolveMailboxModels`, the seam `setThreadSummaryAiRunnerFactory`, 404 for an empty thread, 502
  "Thread summarization is unavailable right now." on any AI failure, and `ThreadSummaryCard` in
  EmailPanel rendering the answer as TEXT only (the thread is untrusted input — the system prompt
  says so). Attachment search is migration 36: `attachment_text` + external-content FTS5
  `attachment_text_fts` (trigram, ai/ad/au triggers + rebuild — migration 23's shape) with a
  free-text term matching `emails_fts` OR the attachment index through ONE bound phrase shared by
  both subqueries (the 1-2 char LIKE path stays message-only). Extraction
  (`workers/lib/attachment-text.ts`): local decode for text-ish types (100k char cap, 5 MiB input
  cap, NULs stripped — workerd binds SQL params as C strings, where a NUL truncates), PDF/HTML via
  `env.AI.toMarkdown` (free for most formats) on the INBOUND path only; import is local-only
  (storage-only rule) and sent copies are skipped in v1. **DO SQLite caps a statement at 100 bound
  parameters** — a 50-row by 6-column upsert hit "too many SQL variables", so batch stores upsert
  per row (like `recordContacts`).
- **Wave-10 additions (2026-09-27): saved searches, thread mute, optional AI/MCP.** Saved
  searches: migration 37 (`saved_searches` id/name/query/created_at + created_at index) + DO CRUD
  (name 1..120, query 1..1000, cap 50 REFUSES — never prunes) + routes inserted after the
  label-detach DELETE route (POST answers the row with 201, GET `{ searches }`, DELETE
  `{ ok: true }`; the route pre-checks the bounds so a 400 names the field, which the DO's
  null-for-both cannot) + a sidebar section (rendered only when non-empty; links to the mailbox
  search route with `q`) + a save dialog on the search page. Thread mute: migration 38
  (`muted_threads(thread_id, created_at)`) + `muteThread`/`unmuteThread`/`isThreadMuted` +
  `GET/POST/DELETE .../threads/:threadId/mute` answering `{ muted }`; muting an id with no
  messages is allowed. Suppression lives INSIDE `notifyPushSubscriptions` and `notifyNewEmail` —
  their payloads gained `threadId`, the mute lookup FAILS OPEN (a lookup failure logs and still
  sends: a notification is not a guardrail), and both functions stay never-rejecting; the skip
  logs one line in the existing style, the words `Push skipped for` / `Webhook skipped for` +
  mailbox id + `: thread muted`. AI/MCP switches: `shared/agent-flags.ts` (OPT-OUT — only
  trimmed, lowercased `"false"` or `"0"` disables), gated INSIDE the `/mcp` and `/agents/*`
  handlers of `workers/app.ts` (404 with exact strings, before any auth work), `/api/v1/config`
  gains `agentEnabled`/`mcpEnabled`, the auto-draft `if` gains the flag, and the UI hides what
  it cannot use (shown while config loads). A helper both bundles import (`shared/…` read from
  `workers/` and `app/`) keeps a structural parameter, never a generated Env type.
 - **Wave-11 additions (2026-09-28): scoped access tokens (#66 shape, migration 39).**
 Per-mailbox bearer credentials for automation outside Access: `shared/access-tokens.ts`
 (prefix `ain1`; scopes read/draft/send; `AccessTokenRecord`; `normalizeAccessTokenScopes`;
 `formatAccessToken`/`parseAccessToken` — wire format
 `ain1_<hex of the mailbox id UTF-8 bytes>_<43-char b64url secret>`; hex because b64url
 contains `_` and the separator would be ambiguous; decode with a fatal `TextDecoder` and one
 anchored regex whose hex group must be `((?:[0-9a-f]{2})+)` — a bare `([0-9a-f]{2})+`
 captures only the LAST pair). Hashing/generation in `workers/lib/access-tokens.ts`
 (`generateAccessTokenSecret` = 32 random bytes → 43-char b64url; `hashAccessToken` = SHA-256
 hex of the FULL token). Storage: `access_tokens` (id/name/token_hash/scopes JSON/created_at/
 last_used_at, hash UNIQUE), DO `createAccessToken`/`listAccessTokens`/`revokeAccessToken`/
 `verifyAccessToken` (last_used_at bumped only when ≥60 s stale; list never selects the hash),
 cap 20 refuse-never-prune, plaintext shown once at mint. Admin routes
 `GET/POST/DELETE /api/v1/mailboxes/:mailboxId/access-tokens` (POST 201 `{token, record}`;
 pass `decodeURIComponent(param)` so the token embeds the canonical mailbox id), UI card in
 Settings → Access tokens (local type repointed at `shared/access-tokens` after the merge,
 the wave-8 Label pattern). The surface: `workers/lib/scoped-surface.ts` +
 `POST /api/v1/scoped/<tool>` — Bearer auth with ONE no-oracle 401 ("Invalid or revoked
 access token") for every failure incl. revoked; tool→scope map of 11 tools; a body carrying
 `mailboxId` answers 400 (the token fixes the mailbox); returned tool-error → 400, throw →
 500; six mutators `runAudited` with the new source "scoped" (the MCP surface audits none of
 these eleven tools — that wrapper is scoped-only by design); `WWW-Authenticate: Bearer` on
 401; Access-middleware exemption `isScopedPath` beside `isMcpPath` plus the operator Bypass
 policy in the handover (the `/mcp` two-step). `AgentActionSource` is
 `"agent" | "mcp" | "scoped"` and `AgentActionInput.source` in the DO imports it — one union,
 no bridge casts.
- **Post-wave-11 fix (2026-09-28): images behind Access.** Remote and inline images never loaded
  in production (the operator's console named the `cdn-cgi/access/login` URL for an
  `image-proxy` request). Root cause and the first-party fetch + `data:` inlining shape are in
  the guardrails above; `RemoteImagesNotice` now also renders "Loading images…" / "N images
  couldn't be loaded." from the per-message `imageStates` store, and the shared srcset scanner
  gained single-slash-relative candidates (blocking/proxying decline them, so only the inliner
  sees a difference). Verified with an Access-emulating proxy in front of the dev server driven
  by headless Chromium over CDP — the iframe's own DOM showed the image decoded
  (`naturalWidth: 100` from a `data:image/png;base64,…` src) and the screenshot showed it
  rendered.
- **Wave-12 (2026-09-28): the Jev reply gate holds auto-draft back for one-way mail.**
  Inbound classification asks a second `noul` question, `expects_reply`, between `is_spam`
  and `category` (true: a person asking/requesting/awaiting an answer; false: confirmations,
  receipts, alerts, verification codes, newsletters, marketing). Settings key
  `categorization.expectsReply` `{enabled, threshold}` — OPT-OUT (default on at 0.5, clamped
  0.05..0.95, `DEFAULT_EXPECTS_REPLY_THRESHOLD`), so every existing mailbox stops getting
  drafts for mail Jev reads as one-way; a NESTED setting rides the existing POST+PUT
  normalization lines, so it is two edits (shared/categories.ts + the AiCategorizationCard
  block), not the three-edit top-level dance. Consumers: the auto-draft trigger's guard
  (`classification?.expectsReply !== false`, with an else-branch log `Auto-draft skipped for
  <mailboxId>: Clef-flash says no reply is expected (p=…)`) plus a re-check in `onNewEmail` through
  `storedExpectsReply(email?.classification)` (`shared/auto-draft.ts`, reads `expects_reply`
  off the serialized audit) mirroring the spam re-check, so a direct `/onNewEmail` cannot
  draft for a one-way email. A null verdict (question disabled, categorization off, AI
  failure) keeps drafting: fail-open, matching the classifier's best-effort contract, and
  operator-requested drafting (chat/MCP/composer) is never gated. Stored classification
  gains `expects_reply` + `expects_reply_probability`. Receive-path tests drive the REAL
  `receiveEmail` with `{...env, AI: fake}` where the fake answers classifier-shaped `{model,
  answers}` when the call carries `questions` and `{response: "[]"}` otherwise (the items
  extractor asks with `messages`) — reuse that double whenever a test needs the classifier to
  run offline. Landed on local `main` (46f31f2), full gate green; deployed 2026-09-28 23:33 UTC
  as version `ece520f0` (operator-delegated) with all reply-gate markers present in the
  live-bundle probe. Push state at landing: local `main` only — the operator pushes between sessions; re-check
  `git log --oneline origin/main..HEAD` before repeating a push claim.
- **Wave-13 (2026-09-29): app-level (all-mailbox) access tokens — the operator's "key for all
  mailbox access in the Global Settings".** A second token kind beside `ain1`: wire format
  `ain2_<43-char b64url secret>` with NO mailbox segment (`APP_ACCESS_TOKEN_PREFIX`,
  `MAX_APP_ACCESS_TOKENS` = 20 refuse-never-prune, `formatAppAccessToken`, `parseAppAccessToken`
  in `shared/access-tokens.ts`) — the two parsers are deliberately disjoint, so each kind
  refuses the other's tokens. Store: `config/app-tokens.json` via `workers/lib/app-tokens.ts`
  (list/create/revoke/verify; SHA-256 of the FULL token, never returned by a read;
  `last_used_at` bumps only when ≥60 s stale and best-effort — a failed bump must not fail
  verification; the cap counts valid rows, and malformed rows drop on the next write). Admin
  routes `GET/POST /api/v1/app-tokens` + `DELETE .../:tokenId` (POST 201 `{token, record}`,
  plaintext once; the route pre-checks bounds so a 400 names the field). UI:
  `GlobalAccessTokensCard` on the Global Settings page, deliberately independent of that page's
  shared Save (mint/revoke are immediate actions), local type repointed at `shared/access-tokens`
  after the merge. Round 2 landed the acceptance: `/mcp` accepts `ain2_` through the
  session binding becoming a discriminated union (`{kind:"mailbox",mailboxId,…}` |
  `{kind:"app",scopes,tokenId}`; an app session may call the SCOPED_TOOL_SCOPES tools on ANY
  mailbox plus unfiltered `list_mailboxes` / `search_all_mailboxes`), and scoped-surface app
  auth where `mailboxId` is REQUIRED per call (the exact 400 reads "This token reaches every
  mailbox; pass mailboxId to name the one this call acts on.") and `list_mailboxes` /
  `search_all_mailboxes` join as app-only names at read scope (a mailbox token still 404s them).
  Invariants: app-token auth is never cached (revocation immediate) and keeps the identical
  no-oracle 401s; mailbox-token behavior byte-identical; no new MCP tool names (`tool-parity`
  untouched); nothing autonomous may send. Status at handover: all four branches merged to
  local `main` plus a README docs commit, full gate green on the tip (typecheck 0 · 64 files /
  958 tests · eslint 0 · build 0, with two consecutive clean full runs after a single
  unreproduced flake — see the vitest bullet), worktrees swept, the plan doc's outcome appended
  and the memory graph written back; NOT pushed, NOT deployed (normally his step: `npm run
  deploy`, no new bindings or Access policies; smoke = mint → scoped call with and without
  `mailboxId` → `/mcp list_mailboxes` answers every mailbox → revoke → one 401). Driver: the
  sops bridge token binds one mailbox, and an `ain2_` credential is the all-mailbox shape for
  that role once minted — minting IS the authorization, exactly like the per-mailbox tokens;
  the bridge swap is mint (read/draft/send) → replace the sops `email-api-key` → `nh os
  switch` → restart.
- **Wave-18 (2026-10-04): `list_all_emails` — the All Accounts listing on every surface.** The
  web `/all` page's fan-out moved into `workers/lib/all-emails.ts` (counts first, per-mailbox
  top-K past the DO's 100-row cap, merged by date desc, every row tagged `mailboxId`) and is now
  shared by `GET /api/v1/all-emails` and a `list_all_emails` tool on all three surfaces: MCP
  (app sessions only), the agent's all-mailbox chat, and the scoped surface as an app-only name
  at read scope. `APP_ONLY_SCOPED_TOOL_SCOPES` carries THREE names now — `list_mailboxes`,
  `search_all_mailboxes`, `list_all_emails` (a mailbox token still 404s all three). Semantics: a
  folder applies to EVERY mailbox (conversation rows); "all"/absent merges every folder (message
  rows); the page clamps to `ceil(totalCount/limit)` and `totalCount` is exact. Pins: tool-parity
  73 MCP / 67 agent. **Both all-mailbox reads answer `{emails, totalCount}`, never a bare
  array** — the phone client had typed the search response as `EmailSummary[]`, so a global
  search handed an object to its list; `searchAllMailboxes`/`listAllEmails` now unwrap through
  one `EmailsResult`. Deployed 2026-10-04 as version `0bac4910-e5a6-4a9f-b069-7fb0fa9d8738`
  (live MCP probe: 73 tools) — that redeploy also carried the wave-17 B tools (69 → 72) that
  P6b had left to the operator. The phone client grew the `/all` screen (folder chips mirroring
  the web tabs, rows labelled "folder · account", infinite paging off `totalCount`); mobile
  v1.2.0 / versionCode 3, APK `dist/android/agentic-inbox-codebam-v1.2.0.apk`.
- **Wave-19 (2026-10-04): ntfy push notifications — BUILT, THEN REVERTED the same day; nothing
  was ever deployed and no push channel exists.** The operator first picked ntfy/UnifiedPush over
  FCM, then reversed course before any deploy and declined the FCM/Google-push follow-up too;
  both mains were reset (server to b99bde8, mobile to 7636b71) and the work is kept on refs
  `feat/ntfy-push` (server) and `ntfy-archive` (mobile). The rest of this bullet is the reference
  implementation should push ever be revisited. `workers/lib/ntfy.ts`: one
  R2 object `config/ntfy-topics.json` (`{id, url, name, mailbox_ids: "all" | string[],
  created_at, last_ok_at}`, cap 20 refuse-never-prune, upsert by URL unioning mailbox_ids), a
  fan-out beside the webpush block in `receiveEmail` (non-spam only, mute-aware and fail-open,
  ssrf-guarded `guardedFetch`, never rejects, a clean no-op when nothing matches), and the wire
  shape: `POST <topic url>` with `Title: <sender, sanitized ByteString-safe — chars outside
  U+0020..U+00FF become "?">`, `Click: agenticinbox://m/<encoded mailboxId>/e/<emailId>`,
  `Tags: email`, body = subject clamped to `PUSH_SUBJECT_MAX_LENGTH` (imported from webpush.ts).
  `last_ok_at` bumps on 2xx, best-effort, ≥60s stale. The stored URL is any https
  ntfy-compatible endpoint the Worker can reach (ntfy.sh or self-hosted; no auth-token support
  in v1). Four scoped tools, all `manage`, in `SCOPED_SURFACE_ONLY_TOOL_SCOPES` only:
  `register_push_topic` / `list_push_topics` / `unregister_push_topic` / `test_push_topic` —
  the surface's first NOT-mailbox-scoped group (`ACCOUNT_SCOPED_TOOL_NAMES`): a mailbox token
  acts for its own mailbox (registers `mailbox_ids: [bound]`, sees/removes/tests only rows
  that are exactly its own), an app token for every mailbox (`"all"`, any row), and `mailboxId`
  in the body is a 400 for both kinds. The /mcp gate never merges these (tool-parity stays
  73/67); pins: `tests/scoped-manage.test.ts` (map placement) and `tests/dedupe.test.ts` (the
  receive path now schedules three best-effort waitUntils: auto-draft, items, ntfy). The
  scoped surface's success envelope is `{ok: true, result: <tool answer>}` — the phone client
  unwraps `result` (register answers `{topic}`, list `{topics}`, unregister `{ok}`, test
  `{ok, status}`; a failed test is a 400). Phone side: Settings → Notifications
  (`src/components/push-topics.tsx`) with register/list/test/remove, v1.3.0 (code 4);
  `android/` is gitignored, so versionCode/versionName bumps there are on-disk only while
  `app.json` + `package.json` carry the committed version. Status: built and fully gated (80
  files / 1111 tests) but REVERTED before any deploy (see the top of this bullet); the refs keep
  the implementation.
- **The classifier default is Cloudflare Clef-flash (`@cf/cloudflare/clef-flash`), and Clef requires a body-level selector.** `classifyIncomingEmail` adds `model: "clef" | "clef-flash"` derived from the resolved model id (`clefModelSelector` in `workers/lib/categorize.ts`) and sends it ONLY to the Clef family — a classifier schema that forbids extra fields must never receive it. The rest of the pipeline is unchanged: same `{state, questions}` body, same `expects_reply` reply gate, same stored audit. `tests/categorize.test.ts` pins the request shaping (selector for both Clef ids, omitted otherwise) and `tests/auto-draft.test.ts` asserts the selector on the receive path. Landed on local `main` (e71b265), full gate green (typecheck 0 · 67 files / 978 tests · eslint 0 · build 0); not pushed, not deployed.
 - **A producer/consumer wave runs in two dispatch rounds: the consumer branches off the
 producer's BRANCH, not `main`.** The scoped surface imports `shared/access-tokens` and calls
 the DO's `verifyAccessToken`, so it cannot typecheck off `main` while its producer is still a
 parallel sibling: dispatch the independent pair first (storage + UI), merge, then
 `git worktree add .worktrees/<n> -b feat/<n> feat/<producer>` and dispatch the consumer — the
 child sees the real module and the real DO method, and the merge into `main` stays clean
 because the producer's commits are already its parent. When a child bridges a stale narrower
 type with a cast (it widened `runAudited` while the DO still named two sources), widen the
 owning type and drop the cast as a parent follow-up — one commit, gates green.
 - **The mailbox settings route SSR-renders no cards at all** — Storage, Notifications, Export
 and Access tokens are all absent from the server HTML — so a settings-card UI is verified by
 typecheck/lint/build plus markers in the production client bundle
 (`grep -lF '<marker>' build/client/assets/*.js`), never by an SSR grep; page-level SSR probes
 still work for search/home/all-accounts. The dev-server smoke of a new HTTP surface (mint →
 call → scope refusal → revoke) runs fine against `npm run dev` because Access is skipped in
 DEV.
- **A keep-both migration merge must re-add each side's OPENING brace, not just the closer.**
  Both branches append `{\n` at the same spot, so the diff3 window shows that `{` as common
  context OUTSIDE the markers; extracting both sides and inserting one closer between them then
  leaves the second entry without its `{` while it still grows its own `},` — the file looks
  plausible and fails only under the compiler. Insert closer + `\t{` between the sides; slice
  the file at the marker lines in a node script (find `<<<<<<<` / `=======` / `>>>>>>>`, splice
  head + between + branch) rather than retyping the long comment blocks; the typecheck plus
  `git diff --check` is the proof. Same shape for the drizzle tables in `workers/db/schema.ts`.
- **Full-suite vitest in this sandbox: two DO tests can time out on the stock 5s per-test limit
  under parallel import load (~200s import).** `tests/needs-reply.test.ts` and
  `tests/agent-actions.test.ts` flake that way and pass in isolation; run the repo-wide gate
  with `npx vitest run --testTimeout=15000` for the clean signal and do not chase them as merge
  defects. When a full run does report failures, identify the files and re-run just those before
  drawing any conclusion; a failure that is green in isolation AND in two further full runs is a
  flake — claim green only after consecutive clean runs, and record the unreproduced failure in
  the wave log with its mechanism candidate rather than leaving it in a transcript.
- **Web push (PWA) is four pieces**: `public/manifest.webmanifest` + `public/sw.js` (push, notificationclick, and a pass-through fetch handler — Chromium on
  Android will not mint a WebAPK without one, and an empty listener does not count; no caches) linked from `app/root.tsx`; migration 30's `push_subscriptions` table (endpoint/p256dh/auth/created_at/last_ok_at, upsert by endpoint, cap 10 newest-first) with its `MailboxDO` methods; `workers/lib/webpush.ts` (VAPID ES256 + RFC 8291 aes128gcm, WebCrypto only, sends through `guardedFetch`, injectable fetch, 404/410 prunes); routes `GET /api/v1/push/config` and per-mailbox subscribe/unsubscribe, fed from `receiveEmail`'s non-spam fan-out (sender + 120-char subject + mailbox url, never a body). `VAPID_PUBLIC_KEY`/`VAPID_SUBJECT` are empty vars; the private key is a wrangler secret. **The subscribe wire body is the browser's `toJSON()` shape — `{ endpoint, keys: { p256dh, auth } }` — never the flat storage shape `PushSubscriptionInput` carries**, and `api.subscribePush` maps one to the other: posting the flat shape answers 400 "Subscription keys are required", no row is stored, and the card still reads "on" (its On/Off reflects the browser's own subscription), so the UI looks enabled with nothing deliverable. The route tests pass the nested shape by hand, which is why the drift survived the wave-7 gate; `tests/push.test.ts` now captures the body the client actually posts and feeds it to the real route. The fan-out logs one summary line per non-spam arrival — `Push fan-out for <mailboxId>: N subscription(s), delivered D, pruned P, failed F` — and a spam skip logs `Push skipped for <mailboxId>: message is spam`, so "no notification" is readable off the tail: 0 subscriptions means no row was ever stored (the card's On/Off is the browser's subscription and is NOT evidence of a row), delivered ≥1 means the push service accepted it and the device is the suspect. `PushNotificationsCard` in the settings route. The manifest carries ONE `theme_color` —
  Chromium paints the standalone window's title bar with it — so the installed app's bar stays
  white in dark mode unless the head carries a media-scoped `<meta name="theme-color">` pair
  whose `content` AND `media` `SYSTEM_THEME_SCRIPT` re-points, matching the header's
  `bg-kumo-base` (`#ffffff` light, `#0f0f0f` dark = Kumo's `oklch(17% 0 0)`); chrome wiring in
  `references/theme-adaptive-assets.md`.
- **A new mailbox setting is three edits**: the key in `defaultMailboxSettings`
  (`workers/lib/mailbox.ts`), its normalizer in `shared/<feature>.ts` (an opt-in key defaults
  off unless explicitly `true`; an opt-out key defaults on unless explicitly `false`), and the
  POST+PUT normalization lines in `workers/index.ts` — plus a round-trip test. Those lines sit
  adjacent in one object literal, so in a parallel wave land every branch's slots on `main`
  together before branching. There are deliberately no mailbox-level `forwarding`/`autoReply`
  settings: forward and auto-reply are RULE actions (`workers/lib/rule-outbound.ts`), and the
  dead settings fields were deleted — do not re-add them.
- **An app-level (deployment-wide) setting is an R2 object under `config/`, never a mailbox table
  and never a new Durable Object.** The global models/categorization/email-view modules and
  `workers/lib/app-tokens.ts` (`config/models.json`, `config/app-tokens.json`) all share the
  shape: a small worker module with a guarded read that answers a default for an absent or
  corrupt object (admin state must not be able to take the app down), a normalizing put, and
  app-level `/api/v1/...` admin routes behind Access, surfaced on the Global Settings page. A
  single read-modify-write JSON object is fine for single-operator admin state — document
  last-write-wins instead of building a lock. R2 write-then-read is strongly consistent, which
  is what lets a "revocation is immediate" claim hold for a credential stored there.
- **Due-work features ride the Durable Object alarm, not a new timer.** A DO alarm is
  single-valued, so a second feature calling `storage.setAlarm()` silently cancels the first
  one's schedule: a new due-work feature extends the existing arm/drain path — add its table to
  the earliest-due computation (`#nextDueAtMs`), its drain to `alarm()`, and its work to the
  daily cron sweep that backstops them. Arming only ever moves the alarm EARLIER, and the handler
  re-arms after draining. Snooze/reminder state
  machine: pending = `remind_at` set, fired = `reminded_at` set; a snoozed message sits in the
  `snoozed` system folder and wakes back into the folder it came from — new mail in that thread
  wakes it early, and a reply cancels the thread's reminder.
- Hot files (`workers/index.ts`, `workers/durableObject/index.ts`, `workers/lib/schemas.ts`,
  `app/services/api.ts`, the settings/list/panel components): call into a new module from one
  line, put new UI in new component files.
- README's `## Features` and "What's different in this fork" lists are the operator-visible
  inventory: refresh them in the same wave that lands the features. Nothing in the gate checks
  them, so they drift silently for as long as nobody looks.
- **Header-driven features must parse at ingest — inbound mail stores no `raw_headers`.** Only
  the outbound paths persist them, so a header the app should act on later (List-Unsubscribe
  today; calendar invites, DSNs) is extracted in `receiveEmail` from the parsed message, carried
  through `EmailData` and stored in its own column. Check `grep -n raw_headers workers/index.ts`
  before assuming a header is queryable.
- **Bounce/DSN state lands on the Sent copy, matched by `message_id` among Sent rows only.**
  Measured postal-mime shape for `multipart/report` (probe: a raw DSN through
  `new PostalMime().parse`): the top-level `content-type` header is lowercased and reads
  `multipart/report; report-type=delivery-status; boundary=...`, while the
  `message/delivery-status` and `message/rfc822` / `text/rfc822-headers` parts come back as
  `attachments` entries with `mimeType` = the part type, `filename: null`, `disposition: null`
  and an **ArrayBuffer** `content` (decode with `TextDecoder`; the rfc822 part arrives verbatim,
  its own headers included, so its Message-ID is read from that text). A part's content-type
  PARAMETERS are not surfaced on its attachment entry — `report-type` and calendar's
  `method=REQUEST` are readable only from the top-level `headers['content-type']` string — so a
  nested part's semantics must be inferred from the part's own content. Migration 27's
  `delivery_status` / `delivery_detail` / `delivery_updated_at` are written by
  `MailboxDO.applyDeliveryReport`, called from `receiveEmail` AFTER the duplicate early return so
  a redelivered DSN never re-applies, and the whole step is best-effort — the DSN is stored as
  ordinary mail either way. Matching keys on the stored `message_id`, and that id is never the wire
  Message-ID: the Cloudflare Email Service sets Message-ID itself (platform-controlled — a
  caller-supplied one is rejected with `E_HEADER_NOT_ALLOWED`, so never "fix" this by adding the
  header; the send fails) and points Return-Path at its own bounce processor. Treat a match as
  the exception and state the gap before promising bounce visibility; the viable next step is
  storing the binding's returned `EmailSendResult.messageId` on the Sent copy and matching on
  that too (one live send shows whether it is the wire id), or a bounded subject+recipient+date
  fallback — both need the operator's sanction. Platform rules: `references/feature-internals.md`.
- **Files ride the scheduled-send queue by R2 id, never as bytes.** `handleSend`
  (`app/hooks/useComposeForm.ts`) uploads the composer's files to the pending-upload route
  first and queues their `upload_ids`; the fire path resolves them from R2 and inlines the
  small ones / link-sections the large ones (the server marks a large upload `link` itself).
  The queue route refuses a request carrying `attachments` — it stores parameters, never bytes
  — so `buildOutgoingPayload` must keep the inline payloads ONLY on the no-ids path: spreading
  both 400s the queue, silently falls back to the direct send, and leaves upload-first dead
  code with every file uploaded twice. `handleSendLater` ignores `queueMessage`'s false
  return, so a refused queue call reports only through `queueMessage`'s own error. The direct
  path (`sendWithFiles`, no ids) still carries bytes inline and deletes a sent draft
  permanently; the Send button's blocker must stay the SEND reason, never the SCHEDULING one
  (`scheduleBlockReason`), which disables Send for every file-carrying message.
- **A queued send fires from two triggers, and its row is the diagnostic.** `scheduleSend` →
  `#armAlarm` (only ever moves the alarm EARLIER; `setAlarm` exists nowhere else) arms the DO
  `alarm()`, and the `0 3 * * *` cron's `sweepDueMail` backstops it — both call `fireDueSends`; if a
  duplicate send is ever reported, check alarm-vs-sweep overlap on the same row first (no
  `pending`-claim step was found ahead of the send, so two triggers in one window on one row is
  the shape to verify).
  `#fireScheduledSend` is contractually never-throwing and records `failed` + `last_error` +
  `attempts` on the row, which the Scheduled view renders — so "it never sends" is read off
  the row: `failed` + a reason names the guard or the send, `pending` means the alarm path
  (Retry re-arms it at `send_at = now`). The one step no pool test reaches is the real `EMAIL`
  binding call (`setScheduledSendSenderFactory` fakes the sender);
  `tests/scheduled-sends-route.test.ts` drives the real HTTP route and the real alarm handler
  up to that line, which the direct DO-method suite never did.
- **Reading the live tail** (`wrangler tail`, the operator's from a host shell): the platform
  logs DO RPC calls (`MailboxDO.scheduleSend - Ok`) and `Alarm - Ok`, but console output only
  when the code logs — a silent fire path makes the tail useless, so keep the four log points
  (queue route; `alarm()` with its counts and `next due`; `markFailed`'s reason as an error;
  `sending to`/`delivered` around the binding call). Where the chain stops names the layer: no
  queue line = client/route, queue Ok without an alarm = the arm, `Alarm - Ok` with no retry
  line = the handler completed cleanly, so the row left `pending` — read the row. A guard the
  enqueue route already ran on the same values (`validateSender(to, from, mailboxId)`) is ruled
  out by an Ok enqueue, and `checkSendRateLimit` is a pure read of the Sent count, so it cannot
  change between enqueue and fire.
- **Every send carries a body, and `ensureMessageBody` (`shared/compose-body.ts`) is the only way
  to build the pair.** The send schema requires `html` or `text` (the Email Service binding builds
  the message from them) while the composer's empty state is `""`, so a body-less message posted
  `html: ""` and was refused; a blank body now goes out as `<p><br></p>` (the composer's own
  empty-paragraph convention) and an intentionally empty message sends. Both send paths spread it
  via `buildOutgoingPayload`, so a second payload builder that posts to the send route must spread
  the same helper. An empty body warns once instead of blocking: the first Send records
  `warnedBody` and returns, the second proceeds, and `warnedBody === body` is what clears it.
- **A 500 from an API route is usually a payload the schema refused — make the failure legible
  before chasing a theory.** The API app sets `app.onError` (`workers/index.ts`): a `ZodError`
  from a route's `.parse()` answers 400 `Invalid request: <field> — <message>` (the client's
  `ApiError` shows that string) and anything else answers 500 with its message while the stack
  goes to Workers Logs. Before that handler the same rejection was a bare 500 — and a decode/CPU
  theory got chased against a live 500 whose request had no body at all. So: when a live failure
  reports only a status, read what the CLIENT actually posts (`buildOutgoingPayload` and friends)
  and ship the diagnostic in the same deploy rather than guessing; the answer arrives on the next
  attempt.
- **Bound a defect's age with `git show COMMIT:PATH` before trusting "it worked before".** Read
  the file at the commit that introduced the feature: when a contract has been mismatched since
  day one, every live attempt has failed, no stored state ever came from that path, and the fix
  alone repairs nothing — the operator has to retry the action for the state to exist at all.
  When the shape changed later instead, the rows created before that commit are the ones to
  re-check.
- **The attachment download route serves the row's `mimetype` with `Content-Disposition:
  attachment`, reading `attachments/<email id>/<attachment id>/<filename>`** — the same key shape
  the send and ingest paths write, filename sanitized identically on both sides
  (`[/\\:*?"<>|]` and control chars → `_`), so a stored row's filename always matches its key.
  `tests/attachment-download.test.ts` pins it (200, `image/png`, PNG magic bytes, 404 for an
  unknown id) — extend that file rather than adding another route test. An `<img>` pointed at this
  route cannot report its own failure, so the preview dialog fetches the bytes and renders a blob
  URL, surfacing the status AND the route ("Couldn't load this image (403) — /api/v1/..."); keep
  that shape for a new preview. Both halves of the preview URL have a test — a sent copy
  (`tests/attachment-download.test.ts`) and a received message
  (`tests/inbound-attachments.test.ts`) — so extend those rather than adding another route test.
  A fetch that answers 200 with the row's mimetype still proves nothing about the BYTES: the dialog
  decodes them (`createImageBitmap`) before rendering and, when that fails, reports type, size and
  the leading 12 bytes in hex — a corrupt payload keeps its status, its content type and a
  plausible size, so the hex is what names the cause.
- **Inbound attachment bytes are validated at ingest — never remove either repair step.** What a
  sender declares and what it did can disagree, and both measured classes store a corrupt file
  whose row, size, content type and download route all look healthy. (1) A part with no
  `Content-Transfer-Encoding` (or 7bit/8bit/binary) goes through postal-mime's pass-through
  decoder, which re-emits each body line with a bare LF, dropping every CR before an LF —
  `encodeBinaryParts` (`workers/lib/mime-binary.ts`) rewrites those parts to base64 in
  `receiveEmail` before `new PostalMime().parse(...)`. (2) A sender that base64-encodes the body
  but declares nothing (or `8bit`) leaves the parser no decoder to apply, so the stored file IS
  the base64 text — `repairBase64Attachment` (`workers/lib/attachment-content.ts`) decodes it only
  when the body is nothing but base64 characters AND the decoded bytes carry the signature of the
  type the part declares (PNG/JPEG/GIF/WebP/BMP/TIFF/PDF/ZIP/GZIP/MP4); everything else is left
  exactly as it arrived, and that narrowness is the point — decoding on "looks like base64" alone
  would rewrite a text file that merely happens to be base64. Both losses are irreversible for
  stored mail: only a re-send fixes an existing message. `tests/inbound-encodings.test.ts` pins
  byte identity per encoding through the real inbound handler, negative case included — a new
  ingest or attachment path asserts byte identity too, never size or type alone.
- **The zone's rate limiting rule counts static assets too, so "fewer requests" is a client
  concern and an edge-config concern.** The rule counts every matching request — cached assets
  included, by default — while Workers serves the client chunks `max-age=0, must-revalidate`, so
  every load revalidates a dozen-plus files. `public/_headers` gives `/assets/*` immutable caching
  (fingerprinted files only, never the SSR HTML) and the client patches cached rows instead of
  refetching. Measured budget, the react-query coalescing rules, the plan-gated rule fields, and
  the advice shape for the operator (scope to `/api/v1/*`, or Skip → All rate limiting rules for
  his IP): `references/request-budget.md`.
- **The threaded list's `needs_reply` is one SQL fragment, and the priority streams read it.**
  `NEEDS_REPLY_SQL` (module-level in `workers/durableObject/index.ts`) is interpolated into the
  list query, `countThreadedEmails` and `countThreadedStreams`, so the three can never drift — a
  new stream, filter or count extends that fragment instead of re-deriving the CASE. The
  split-inbox streams (`stream=priority|other` on the emails route, additive `streamCounts`,
  All/Priority/Other tabs hidden on the system folders) build on it, and the counts derive from
  the same CTE chain as the list, which is what makes priority + other == total exact.
  `GetEmailsOptions` carries `stream`, but the PLAIN `getEmails` query ignores it — only the
  threaded RPCs (`getThreadedEmails`/`countThreadedEmails`/`countThreadedStreams`) apply
  `streamFilterSql`, so a non-threaded caller that needs a stream filter (the `list_emails`
  tool) must answer through `getThreadedEmails`, never by passing `stream` to `getEmails`.
- **Cross-cutting bookkeeping hooks `createEmail`, and that "one choke point" premise must be
  audited per path.** The store-side choke point is `MailboxDO.createEmail`, so feeds hang off it
  in a try/catch (a bookkeeping failure must never fail message storage): the `contacts` store
  (`workers/lib/contacts.ts`) upserts by lowercased address from it — a Sent copy counts
  recipient/cc/bcc as sent, any other folder counts the sender as received — and prunes to the
  newest 5000. But the premise only holds for paths that route through it: grepping every
  `sendEmail(` call site showed rule-driven forwards and auto-replies
  (`workers/lib/rule-outbound.ts`) never stored a Sent copy at all, so they were invisible in the
  mailbox and absent from contact counts until they were given one (best-effort and logged, so a
  storage failure cannot flip the attempt to failed or skip the auto-reply cooldown). Audit the
  call sites before building anything that counts or observes outbound mail — bounce/DSN state,
  delivery badges and quota rollups will hit the same trap.
- **Prefix search in mailbox SQL is `substr(LOWER(col),1,length(?)) = ?`, never `LIKE`.** It keeps
  `%`/`_` literal in operator input and sidesteps LIKE's pattern limits; ranking is
  `sent_count DESC, received_count DESC, last_seen_at DESC`. Contacts stay metadata only (address,
  display name, counts, timestamps), are served by `GET /contacts` and `search_contacts` on both
  tool surfaces (the recipient-resolution tool), and back the composer's To/Cc/Bcc autocomplete.
  For full-text search, DO SQLite does support FTS5 — external-content tables, `rebuild`,
  column-scoped sync triggers and the trigram tokenizer are all verified in this runtime; the
  measured matching behaviour, escaping rules and the throwaway-probe recipe live in
  `cloudflare-workers-testing` → `references/do-sqlite-fts5.md`. Mailbox search itself runs on
  `emails_fts` (external-content over `emails`, trigram, sync triggers; migration 23) — a new
  searchable column or filter extends the index + its triggers + `workers/lib/fts-terms.ts`,
  never a fresh `LIKE` scan: 3+ char terms become quoted FTS phrases, 1-2 char terms stay on the
  LIKE path, and the query's term count is capped. Folder lookups in mailbox SQL always use the
  `name = ? OR id = ?` fallback — the `folders` table stores display names ('Sent', 'Drafts',
  'Spam') while ids are lowercase, so a bare `name = 'sent'` subquery returns NULL and silently
  zeroes whatever it feeds (the list query's `needs_reply`/`has_draft` were dead that way until
  they were made NULL-safe).
- **Retroactive rule apply is local-actions-only and idempotent.** `applyRuleToExisting` /
  `POST /rules/:id/apply` run only folder/category/read/starred against stored mail — `discard`,
  `forward_to` and `auto_reply_text` are never retro-applied (retro-sending about old messages
  is the guardrail violation), and a rule with no local action is a 400. Matches already in the
  target state count as `skipped`, so a repeat call applies 0 and the UI's apply-until-done loop
  terminates; batches clamp to 90 with `remaining` reporting the overflow; no firing-stats bump,
  no tool. It and `previewRule` scan through the SAME window helper — a new rule condition or a
  changed scan window belongs there, not in a second scan.
- **Per-feature internals live in `references/feature-internals.md`** — templates bounds, the
  digest's computed-on-demand rule, the items extractor's limits, the split-inbox stream and
  storage/quota contracts, the Cloudflare Email Service outbound rules, the attachment-link /
  calendar-invite / attachment-tool contracts, the send-body and API-error contracts with the
  debug-a-live-500 order, and the theme-asset/UI-probe recipes. Read it before changing one of those subsystems.
- **A new agent/MCP tool means editing `tests/tool-parity.test.ts`.** It pins the exact agent and
  MCP tool-name lists and asserts the MCP list against a live `/mcp` handshake, so a missing name
  (or a registration typo) fails the gate rather than drifting silently.
- **Rules + folders admin tools: seven shared functions in `workers/lib/tools.ts`, both
  surfaces, routes' strings verbatim, no `runAudited`.** `toolDeleteRule` / `toolPreviewRule` /
  `toolReorderRules` sit after `toolUpdateRule`; `toolListFolders` / `toolCreateFolder` /
  `toolUpdateFolder` / `toolDeleteFolder` after `toolDraftEmail`. They mirror the web routes'
  exact messages (e.g. `Rule not found`; a system-folder delete answers `Folder not found or
  cannot be deleted`) and success shapes — where a route answers 204, the tool answers a small
  object instead. `preview_rule` runs `PreviewRuleSchema` plus the folder-existence check and
  strips outbound actions exactly like `create_rule` (agent-safety: no forward/auto_reply); the
  route-local `ruleErrorMessage` helper is replicated in tools.ts, so a message change in
  `workers/index.ts` must be copied to both. Folder names reuse `slugify` — moved from a local
  `workers/index.ts` helper into `shared/folders.ts` and imported back by `workers/index.ts` and
  `workers/lib/tools.ts` (a non-alphanumeric name answers `Folder name must contain alphanumeric
  characters`).
- **Folder delete cascades to its emails, and custom-folder management is the sidebar's job.**
  `emails.folder_id` carries `onDelete: cascade` (probe-verified: delete a folder holding
  messages and the mailbox reads back zero emails), so any folder-delete surface must warn that
  the messages go with it. The sidebar's custom-folder rows carry hover rename/delete (the
  saved-search row pattern, kumo `Dialog`s copied from the rules page) and the
  `useCreateFolder`/`useUpdateFolder`/`useDeleteFolder` hooks in `app/queries/folders.ts` —
  finished client methods that sat uncalled until this wave, so check them before rebuilding;
  rename keeps a client-side duplicate-name guard before mutating.
- **Audit coverage follows the tool family's precedent, and the wrapper sits at the SURFACE.** `runAudited`
  (`workers/lib/agent-actions.ts`) is wrapped around the call in `workers/agent/index.ts` and
  `workers/mcp/index.ts`, never inside the shared functions in `workers/lib/tools.ts` — that is what
  keeps `source` ('agent' vs 'mcp') unambiguous and the tool signatures unchanged. Rows are metadata
  only (bounded JSON, never bodies), live in the mailbox's `agent_actions` table, and are pruned to
  the newest 500 on insert. `undoable` is set only for the reversible three (move/star/read) and only
  when a before-state was actually captured — `delete_email` is recorded but never undoable — and undo
  restores all three fields from that action's snapshot, so undoing an OLDER action also reverts a
  later change to them (deliberate, pinned by a test). Adding a mail-mutating tool is therefore two edits:
  the tool itself plus its `runAudited` wrapper on both surfaces. The rule/folder admin CRUD
  family deliberately registers BARE (no `runAudited`, matching its existing tools), so check
  the sibling tools in the same file before adding a wrapper. New per-mailbox tables follow this
  shape generally: metadata-only rows plus a prune-on-insert bound.
- **UI code must be render-pure and effect-clean: `react-hooks/purity` rejects `Date.now()` in a
  component body, and `react-hooks/set-state-in-effect` rejects a synchronous `setState` inside
  an effect.** Clock-derived values are computed in event handlers or derived callbacks, never
  during render. State that should "reset when X changes" is DERIVED, not reset: key it on the
  input it belongs to and compare in the render body (`loaded?.url === url`, `warnedBody === body`)
  instead of calling a setter from an effect. Both rules are errors, not warnings, so design for
  them instead of discovering them at the lint gate.
- **Render-time code runs on the server too, so a DOM helper must degrade without a document.**
  `ComposeEmail` is mounted by the mailbox route, so `useComposeForm` runs on every server
  render and its `bodyHasContent` / `canSaveTemplate` call `htmlToPlainText`
  (`app/lib/utils.ts`) while rendering. In workerd there is no document and DOMPurify's default
  export is its "unsupported" stub — no `sanitize` method at all — so that call threw
  "…sanitize is not a function" and EVERY hard page load answered with the root error boundary
  while client-side navigation stayed fine. `htmlToPlainText` now falls back to the DOM-free
  extractor in `shared/email-view`, and `getSignatureBlock` escapes an HTML signature when it
  cannot sanitise (`canSanitizeWithDom()`); a new render-time helper takes the same guard.
  SPA navigation and HMR hide this class of bug — only a hard load (or the pool, which has no
  DOM) shows it. `tests/compose-ssr.test.ts` pins the fallbacks, and `vitest.config.ts` carries
  the app's `~`/`shared` aliases so a test can import app modules directly.
- **The real page render is checkable from the sandbox through the dev server.** `npm run dev`
  boots workerd via the Cloudflare vite plugin, and Access is skipped when `import.meta.env.DEV`
  (`workers/app.ts`), so `curl http://localhost:5173/mailbox/<id>/emails/inbox` returns the
  actual SSR HTML — status, error copy and size included. That is how the refresh 500 was
  reproduced (500 plus the TypeError naming `htmlToPlainText`) and cleared (200 on eight routes).
  Two catches. (1) The remote-only bindings open a remote proxy session: with the wrangler
  auth present the server boots as-is ("Establishing remote connection...") and needs no
  `wrangler.jsonc` edit — only a credential-less session aborts at startup, and then remove
  those blocks, keep a copy under `/tmp`, and restore byte-identical before committing
  (`git diff` empty). (2) Kill the whole process tree when done, and verify: a `process_manage`
  kill of the `npm run dev` session takes only the npm wrapper — the `react-router dev` child
  keeps serving on 5173 — so `pgrep -af '[r]eact-router dev'` and `ss -ltnp | grep 5173` must
  both come back empty. Bracket a pgrep/pkill pattern's first character (`[r]eact-router`) so it
  cannot match the invoking shell's own command line — a plain `pkill -f` pattern self-matches
  and SIGTERMs the very command running it. A bare copy of the pattern words ELSEWHERE in
  the same command line — an `echo` fallback string, a comment — re-arms the self-match and
  SIGTERMs the command itself, so keep those strings free of the pattern words. Panel-level surfaces (EmailPanel and children) need
  a message in the local store to SSR-probe — a fresh dev store has none — so they ship as typecheck/lint/build-verified only unless one is seeded first.
    For a BROWSER observation of that render (a UI claim needs one — see Reporting) three traps:
    the dev server binds `localhost` as `[::1]` only while Chromium resolves it to IPv4, so a page
    served to the browser fails `ERR_CONNECTION_REFUSED` on every module — start it
    `npx react-router dev --host 127.0.0.1 --port 5173`; headless Chromium aborts at startup with
    `FATAL: SkFontMgr_FontConfigInterface … Not implemented` when the container has no fontconfig
    — point `FONTCONFIG_FILE` at a config whose `<dir>` names a realized dejavu
    `share/fonts/truetype` in the store; and a sandboxed iframe is its OWN CDP target, so
    `document.images` must be read through `Target.attachToTarget` (the parent can never read it,
    and `Page.captureScreenshot` is top-level-only). To verify an Access-dependent behaviour
    locally, front the dev server with a proxy that requires a session cookie for
    `/api/v1/mailboxes/*` and 302s to a login path without it: its log lines
    (`cookie=no site=cross-site dest=image` before, `cookie=yes site=same-origin` after) are the
    evidence that the image path did or did not carry the session.

- Read the newest `.hermes/plans/*feature-gap-analysis*` file before proposing features — it
  tracks what is implemented, what is deferred, and why (including the outbound-fetch items
  that need an SSRF policy first). Then re-verify it against HEAD before repeating anything:
  waves land here in hours, so `git log --oneline <plan-commit>..HEAD | wc -l` first and
  re-grep every "absent" claim you intend to reuse. The shared memory graph's `agentic-inbox`
  entity condenses the same trail — per-wave summaries plus the open follow-ups — so read it
  in the same recon pass (`mcp__memory__open_nodes`). The doc is untracked (no commit rides
  it) and doubles as the wave log: append each new wave's dispatch section to it via a `/tmp`
  file plus `cat >>`, and update its outcome lines as the wave lands. Write the wave's landed
  summary back to that entity at handover (`add_observations` on `agentic-inbox`) — the graph is
  what the next session's recon reads first — and sweep the wave's worktrees once every branch
  is merged and verified (`git worktree remove .worktrees/<n>`; branch refs keep the work).
- Survey surfaces by grep, not by reading whole files: agent tools are
  `grep -nE ': defineTool' workers/agent/index.ts`, MCP tools
  `grep -nA3 'this.server.tool(' workers/mcp/index.ts` — the drift between the two lists is
  itself a finding. Demand signals: the upstream issue tracker
  (`api.github.com/repos/cloudflare/agentic-inbox/issues?state=open`; unauthenticated is fine).
  Check `git log HEAD..upstream/main` first — when upstream has not moved, issues carry the
  demand, not upstream commits. A **client method with no UI caller** is a
  finished-server/half-done-UI surface: grep the method name across `app/` excluding
  `app/services/api.ts` and the `app/queries/` hook that wraps it — routes, DO methods,
  client methods and tests can all exist with no component ever calling them (label
  rename/delete sat that way), and closing the gap is a cheap S-sized wave item.

## Reporting to this operator

- When he proposes a feature, answer in a line or two — yes/no, what it needs, the one gotcha
  — and dispatch the work. A feasibility question does not want a ranked survey of
  alternatives; long hedged answers get interrupted. A question-phrased ask ("can we get X?")
  is still an order to BUILD X, and a message that pairs the roadmap question with a feature
  ask gets both treatments in one turn: the verified-state menu, plus X dispatched now.
- Separate what you VERIFIED (command + observed result) from what a subagent reported. He
  audits claims: state the observation time and re-probe live state before calling anything
  currently true.
- Keep unrequested work off the remote: merge to local `main`, never push.
- A UI/visual claim ships only with an observation from the path he uses: real browser, real colour scheme, and what the browser actually fetched and
  rendered. A component test, an `<img>` render or an emulated media query is a proxy — reporting
  one as verification is what produces a follow-up "it doesn't work". When that path is not
  reachable from the session (no browser, no credentials), do not report the fix as verified:
  probe the server for the exact URL the UI builds, ship the version that reports its own failure
  (a status line in the UI, a diagnostic in the API response), and ask for the observation that
  names the cause.
- He gates a wave on the previous one being deployed. After a batch lands, hand over the
  deploy command plus a per-feature smoke checklist and stop there — do not start the next
  batch, even if he already named its order, until the deploy is confirmed. Confirmation can
  be evidence-based: when the deploy timeline and live-bundle markers show the wave is out,
  say so with the observation time, record the verified status in the wave log's deploy line,
  and move on — do not re-ask. The gate is his to waive: when he answers a handover with an
  explicit dispatch order, dispatch that batch as ordered (worktrees branch off local `main`,
  so deploy state does not block them) and note the still-pending deploy once in the status —
  never stall ordered work waiting on a deploy he chose to skip.
- Between waves, "what should we work on?" is a planning question, not a feature review: do
  the reconnaissance first (recent sessions, the wave log, live deploy state — re-derived here,
  never taken from the memory graph alone: he pushes between sessions without telling anyone,
  so `git log --oneline origin/main..HEAD` can already read 0 and the wave doc's deploy line is
  the authority), then answer
  with the verified state plus a short numbered menu of the roadmap remainder — the wave
  doc's §3 numbers, effort sizes, one marked recommendation — so he orders the queue like
  last time. Dispatch nothing from the menu until he orders it.
- An order to **"find and do the next batch"** is a dispatch order for the FINDING, not a
  planning question: skip the menu round-trip, compose the batch yourself from the recon —
  the wave log's remainder, the half-built-surface sweep, the memory graph's open follow-ups,
  the upstream issue list — and dispatch it with subagents. Exclude anything that is a product
  call and still unordered (send him the recommended-option clarify in the same turn — see the
  bullet below) and record the exclusion in the wave log and the
  status so it reads as deliberate, not as an oversight. He may fold further instructions into
  the same order (subagents; "run the deploy when you're done") — those are part of this
 batch's scope, not later asks.
 - A product call gets ONE clarify even when the batch is already ordered: exclude it from the
 dispatch and ask in the same turn, presenting the readings with a recommended option first.
 If the clarify times out (he is often away; a 60-minute timeout is normal), proceed with the
 recommended shape ONLY when it is strictly opt-in — no change to existing behaviour, security
 stance or defaults — and record the decision plus the alternative in the wave log, then state
 it plainly in the status. Anything that would change an existing stance waits for his word.
 (Scoped access went through exactly this: per-mailbox tokens chosen as the opt-in reading,
 human multi-user scoping left open as the alternative.)
- Transport/dependency forks that put a third party in the path are product calls for this
  operator: offered FCM (Google relays the payload) versus ntfy/UnifiedPush (no Google in the
  path) for phone push, he chose ntfy. Notification and delivery features default to the
  no-third-party reading and ask before adding one; when the answer re-architects the feature
  rather than a detail, send the clarify ALONE and hold the build, because dispatching the
  half the answer might rework wastes the wave.
- **"How was my reply?" is an email-review request**: read the whole thread in both directions,
  compare against any earlier draft or trashed version in it, and check whether a trashed one
  was ever delivered (`send_message_id` empty = a draft that never went out; `trashed_at` says
  when it was trashed) before claiming the recipient saw it. Check the counterparty as context
  (web search; Canadian orgs: the federal corporations registry carries incorporation data).
  Feed back as what-works → what to tighten (name anything an earlier draft did better) →
  housekeeping notes, quoting observed fields over impressions.
- **Drafted prose for him carries no em-dashes** (nor en-dashes): he has said so outright; use commas, periods and colons instead. Applies to email drafts and chat replies alike; scan the final draft for `—` and `–` before sending, because headings and status bullets are where the habit sneaks back in. Do not inflate his roles or affiliations in drafted prose: he corrected a "community" framing of his mstdn.ca work to "I'm a system administrator" and avoids overstepping, so describe his involvement at its actual scope (infrastructure and tooling, not leadership or representation).

## Support files

- `references/architecture-map.md` — subsystem index.
- `references/feature-internals.md` — per-feature depth: templates bounds, digest semantics,
  items extractor limits, the send-body, draft-verifier and API-error contracts, the
  attachment download/preview contract, theme-adaptive assets, and UI-probe recipes.
- `references/request-budget.md` — what the client asks for (measured), the react-query coalescing
  rules, and how the zone's rate limiting rule counts static assets: the `_headers` immutable
  convention, plan-gated rule fields, and the advice shape for the operator.
- `references/theme-adaptive-assets.md` — favicon wiring (four assets, `data-light`/`data-dark`
  links, script order), why an in-SVG media query cannot carry the tab icon, `.ico` frame
  generation, and the measured expectations to reproduce.
- `scripts/cdp-scheme-shot.mjs` — screenshot a URL through CDP with an emulated
  `prefers-color-scheme`; prints the resolved page scheme so you know the emulation applied.
- `scripts/bridge-call.py` — drive the stdio bridge for one MCP tool call (cross-mailbox reads
  when the session is scoped, or any raw tool payload); saves raw response + parsed payload
  under `/tmp`. Usage: `python3 scripts/bridge-call.py <tool> '<json-args>' [--repo DIR]`.
