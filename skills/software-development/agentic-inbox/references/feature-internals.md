# agentic-inbox — per-feature internals

Depth moved out of SKILL.md: the always-on rules stay in the body, this file carries the
per-feature semantics and recipes a session needs only when it touches that subsystem.

## Templates / snippets

`templates` is a per-mailbox table with reject-don't-clip bounds (migration 24): name at most
120 chars, subject at most 500, body at most 100k, at most 200 per mailbox; a violating
create/update is a 400-class error, never silently truncated. The composer picker
(`app/components/TemplatePicker.tsx`) inserts a body (subject only when the composer's is
empty), saves the draft as a template, and deletes a row; the only tool surface is the
read-only `list_templates` on agent and MCP.

## Morning digest

The digest is computed on demand, never stored. `buildDigest` (types in
`workers/lib/digest.ts`, the cron sweep in `workers/lib/digest-sweep.ts`) always reads the
trailing 24 h ending at build time; the only stored state is the `digest_deliveries`
per-UTC-day claim (migration 25) that makes the webhook POST at-most-once — the sweep runs ONLY
on the `0 11 * * *` cron, and delivery reuses the webhook signing helpers rather than growing
its own fetch. Its `items` section summarizes the extractor's open work (open/overdue/due-today
counts plus the soonest-due items), computed in `buildDigest` against UTC day boundaries.

## Extracted items (tasks / deadlines)

`extracted_items` (migration 26) rows are best-effort, metadata-only, and off the receive path:
one AI call per non-spam arrival behind `items.enabled` (default on) and the `extractor` model
key; titles/details are clamped and `due_at` is dropped outside a two-year horizon; the prune
deletes only CLOSED rows past the bound; the tool surface is the read-only `list_items` on both
surfaces. The vitest pool has no AI stub (`env.AI` needs the remote binding), so the
extract-to-insert path cannot be tested there — cover the parser and the skip/failure branches
instead of faking an end-to-end model test.

## Theme-adaptive assets and UI probes

### The tab icon is browser chrome, so it needs per-scheme artwork, not CSS

Four assets in `public/`: `favicon.svg` (adaptive default; media query kept for no-JS/reader
contexts), `favicon-dark.svg`, `favicon.ico` and `favicon-dark.ico`. Both `<link rel="icon">`
entries in `app/root.tsx` carry `data-light`/`data-dark` and `SYSTEM_THEME_SCRIPT` — which
already sets `data-mode` before paint — re-points them, so that `<script>` must stay AFTER the
links in `<head>`: an inline head script runs at parse time and finds no links if it precedes
them. The links carry `suppressHydrationWarning`. Dark fills come from Kumo's paired tokens
(`--text-color-kumo-default` is `#f5f5f5` in dark), never an invented grey. Why a media query
inside the SVG cannot do this job: `references/theme-adaptive-assets.md`.

### Prove appearance changes through the path the user sees, not a proxy

Nothing in the gate covers how an asset or page looks, and `chromium` is on PATH inside the
sandbox: `node scripts/cdp-scheme-shot.mjs <url> light|dark <out.png>` screenshots through CDP
with an emulated colour scheme. That proves the FILE renders; it does not prove the browser
uses it where the user is looking. For browser-chrome assets (favicons) read the `--log-net-log`
of which favicon URL was actually fetched and window-render the tab strip — the generic rules
and harness are the `browser-chrome-assets` skill. Assert with pixels, comparing luminance
bands against the local background rather than exact fills at icon sizes, and treat a vision
model's prose as a sanity check on top, never the measurement.

### Running the app for a UI probe

`npm run dev` wants Cloudflare credentials for its remote bindings (`AI` is remote in dev,
`send_email` is `remote: true`), which the sandbox lacks: temporarily make those bindings
local (or point the plugin at `wrangler.test.jsonc`), start it with `CHOKIDAR_USEPOLLING=1`
(Vite's watcher otherwise dies with `ENOSPC`), and `git checkout -- wrangler.jsonc` before
committing. It binds `localhost`, so curl `http://localhost:5173/`; the SSR head it returns is
the artifact to assert on — the vitest pool cannot produce it
(`virtual:react-router/server-build` does not resolve there), so `tests/*.test.ts` stays for
API/DO behaviour.

## Split inbox streams

`stream=priority|other` on the threaded folder list (`GET /api/v1/mailboxes/:id/emails`); the
response gains an additive `streamCounts: { priority, other }` that is always the UNSTREAMED
split, so the tabs keep their counts while a stream filters. Priority membership = the newest
in-folder message is unread OR starred OR `needs_reply` — never a new heuristic; the predicate
is `PRIORITY_STREAM_SQL` reading the `NEEDS_REPLY_SQL` fragment, and `countThreadedStreams`
returns both counts from the same CTE chain as the list, so `priority + other ==
countThreadedEmails` holds by construction. Tabs (All/Priority/Other, kumo Buttons mirroring
`EmailViewToggle`) show for Inbox and user folders only; hidden on Snoozed, Trash and the other
system folders — and a `stream` param for a folder that hides the bar is ignored, so no
invisible filter can be active. A NULL `read`/`starred` (reachable only by direct SQL) would
fall outside both streams; `createEmail` always writes 0/1.

## Storage / quota view

`GET /api/v1/mailboxes/:id/storage` returns the frozen all-number
`{ storage: { database_bytes, attachment_bytes, attachment_count, email_count,
mailbox_json_bytes } }`. `MailboxDO.getStorageUsage()` reads
`this.ctx.storage.sql.databaseSize` (verified present in the installed workers-types) plus
`SUM(size)`/`COUNT(*)` over `attachments` and `COUNT(*)` over `emails`; the route adds the R2
settings-JSON size with `BUCKET.head` on the `mailboxes/<address>.json` key, because the DO
cannot see R2. The `attachments.size` column is the source of truth for attachment bytes —
never list R2 objects to compute them. Read-only: no caching, no limits, no enforcement. The UI
is `StorageCard` + `useStorageUsage` (query-local type, its own fetch mirroring
`app/services/api`'s error handling).

## Outbound send and delivery (Cloudflare Email Service)

The `send_email` binding's rules, verified against the Email Service docs: custom headers are
**allowlist-based** — anything not on the allowlist (and not an `X-` header) is rejected with
`E_HEADER_NOT_ALLOWED`, and headers with first-class API fields (`From`/`To`/`Cc`/`Bcc`/
`Subject`/`Reply-To`) are rejected with `E_HEADER_USE_API_FIELD`. `Date`, **`Message-ID`**
("generated with Cloudflare domain"), `MIME-Version`, `Content-Type`, `Return-Path` (→
Cloudflare's bounce processor) and the DKIM/ARC set are **platform-controlled**: setting them
fails the send, so never try to make the wire Message-ID ours. The docs state a 5 MiB total
message-size cap including attachments while the composer caps at 25 MiB — reconcile before
relying on the larger number. Up to 50 recipients, 32 attachments; errors carry a `.code`
(`E_SENDER_NOT_VERIFIED`, `E_RATE_LIMIT_EXCEEDED`, `E_RECIPIENT_SUPPRESSED` — the platform
suppresses bounced/complained recipients itself). Consequence for the app: the `message_id`
stored on Sent copies is never what a DSN quotes back, and bounce reports may never reach our
inbound route at all; delivery tracking needs the binding's returned `EmailSendResult.messageId`
(store it and match on that too — one live send shows whether it is the wire id) or a bounded
fallback matcher.

## Large attachments as download links

Files at or above `LINK_THRESHOLD_BYTES` (5 MiB — the Email Service total-message cap; the
composer's older 25 MiB constant contradicted it) are stored in R2 and referenced by a public
tokenised link instead of travelling inside the message: `linked_attachments` on the compose
send body (base64, same entry shape as `attachments`; mimetype also accepted as `type`), rows
carrying `link_token` + `link_expires_at` (migration 28), 30-day TTL, caps 60 MiB per file /
100 MiB total / 5 files — checked on the declared sizes AND re-checked against stored byte
lengths, with a rejected batch's blobs deleted. `GET /api/v1/downloads/:mailboxId/:attachmentId`
with the token as the query param serves the bytes (404 for missing row, missing/wrong token or
malformed/expired expiry; `no-store`, sanitized `Content-Disposition`, `nosniff`) — the ONE
public path, exempted by prefix in the Access middleware, and it needs the matching operator-side
Access bypass policy or the edge challenges recipients first. Expired links' blobs are swept by
the daily housekeeping cron. Compose-only: the reply/forward/draft routes reject the field with a
400 (raw field-presence check, since their schemas never declare it) and the picker only offers
linking for a new message. The bytes never reach the email binding — the Sent copy stores the
rows and the body carries the download section (escaped filename + URL + expiry).

## The send-body and API error contracts

The send route's schema requires `html` or `text` because `workers/email-sender.ts` builds the
message from those fields and passes neither to the binding when both are falsy. The composer's
empty state is `""`, so a message written without a body posted `html: ""` and tripped the
refine — and a thrown `ZodError` inside a route answered a bare 500 until `app.onError` was added
to `workers/index.ts`: a `ZodError` now answers 400 `Invalid request: <field> — <message>`,
anything else answers 500 with its message and logs the stack. The client shows the response
body's `error` string (`ApiError`), so both reach the operator's screen. `ensureMessageBody`
(`shared/compose-body.ts`) is the one place the pair is built: a blank body becomes
`<p><br></p>` with `text` = `htmlToPlainText(html)`, and `buildOutgoingPayload` spreads it in for
the direct send and the queue alike. An empty body warns once instead of blocking —
`warnedBody === body` in `useComposeForm` — so the second Send goes through.

Debug order that paid for itself: make the failure legible (the handler above) → read what the
client actually posts → only then theorize. A live 500 was chased through a decode/CPU theory
while the request carried no body at all; the diagnostic answered it on the next attempt.

### The draft verifier's contract (and why a refusal can be an AI outage)

`verifyDraft` (`workers/lib/ai.ts`) has three exits a caller must know: the body back untouched
when the reply text is under 20 characters (the early return, before any AI call); the body back
on every content-based fallback (empty model output, or a rewrite that removes more than half the
content); and `""` when the AI call THROWS — the `catch` returns an empty string while the doc
comment claims the original body. So an empty result for content that had some is an AI failure,
not a verdict on the content. The fire path's Guard 4 refuses only on the part it actually sends
(html when present, else text), and records an empty verified body as "the verifier could not run
(the AI call failed)" pointing at Settings, rather than the generic refusal that made a live AI
outage look like a content refusal. It resolves the mailbox's model with
`resolveMailboxModels(env, mailboxId)` (falling back to `DEFAULT_MODELS.draftVerify` when the
settings read fails), so a Settings override applies on the queued path like everywhere else;
before that the fire path silently used the built-in default. The guard stays fail-closed by
design — an outage blocks the send, matching the agent/MCP paths.

Pool recipe: the test config declares the `ai` binding but the pool cannot run it remotely, so a
body over 20 characters of reply text exercises the throw path exactly as live — that is how
`tests/scheduled-sends.test.ts` pins "the verifier could not run". Under that threshold the early
return hides the AI entirely, which is why every pre-existing fire test (short bodies) stayed
green while the live path refused.

## The attachment download route and the preview

`GET /api/v1/mailboxes/:mailboxId/emails/:emailId/attachments/:attachmentId` looks the row up on
the mailbox stub, then reads R2 at `attachments/<emailId>/<attachmentId>/<filename>` — the key
the send and ingest paths write, with the filename sanitized identically on both sides
(`[/\\:*?"<>|]` and control characters → `_`), so a stored row's filename always matches its
key. It answers the row's `mimetype` with `Content-Disposition: attachment` and a
control-character-stripped filename; an unknown row or a missing object is a 404. Browsers mostly
ignore `Content-Disposition` for subresources, but an `<img>` pointed here cannot report a
failure at all — the preview dialog (`usePreviewSrc` in
`app/components/email-panel/EmailPanelDialogs.tsx`) fetches the bytes and renders a blob URL,
showing "Couldn't load this image (<status>) — <route>" when that fails, so a blocked or missing
request names itself. Byte assertions compare with
`Array.from(bytes.slice(0, 8))`, not a spread — the repo's target has no `downlevelIteration`, and
that covers ANY spread of a `Uint8Array`, including `String.fromCharCode(...bytes.subarray(...))`,
which needs `Array.from` first.

Recipe for "is the server fine?": send an inline image through the route
(`attachments: [{ content: <base64>, filename, type, disposition }]`), read the Sent copy's row
via the stub, fetch the URL the UI builds for it, and assert status, `content-type` and the PNG
magic bytes. `tests/attachment-download.test.ts` is that recipe, kept as a test.

The same recipe covers inbound mail: `tests/inbound-attachments.test.ts` builds a MIME message
with an image, delivers it through the worker's `email()` handler, and asserts the stored row plus
the route's bytes. Sent copy and received message together are the whole preview URL surface —
when only one side was covered, the other was assumed broken. The inbound handler stores the row
and the R2 object under the same `<email id>/<attachment id>/<filename>` key the route reads, so a
received attachment needs no special-casing. The two sides also discriminate a fault: the Sent
copy's bytes are stored from the browser-decoded payload, so Sent renders + received does not
localizes the corruption to ingest/delivery — ask for that observation before rewriting anything
on the send path.

### Transfer encodings: the parser silently corrupts un-encoded binary parts

postal-mime decodes base64 and quoted-printable exactly; everything else goes through
`PassThroughDecoder`, whose `update()` pushes the body line and then a bare `'\n'` — the CRLF
that ended each line is gone, so every `0x0D` before a `0x0A` is dropped and the part is corrupt.
Measured through `new PostalMime().parse(...)` alone: base64 → byte-identical; a properly
quoted-printable part → byte-identical plus one trailing LF (the QP decoder appends a line
terminator too, so do not assert exact length on a QP part); absent / `8bit` / `binary` → the CR
bytes missing (declaring `binary` does not save it). The app's own probe of that matrix is
`tests/inbound-encodings.test.ts`. `encodeBinaryParts` (`workers/lib/mime-binary.ts`) walks the
raw message and rewrites each non-text part whose encoding is absent/7bit/8bit/binary to base64
(headers re-terminated, body wrapped at 76 columns, all framing copied verbatim) so the parser's
base64 decoder returns the exact bytes; it never throws — a rewrite failure falls back to the
original bytes rather than losing a message.

### The second disagreement: a body that IS base64 text, undeclared

A sender that base64-encodes the body but leaves `Content-Transfer-Encoding` off (or says `8bit`)
gives the parser no decoder to apply, so the stored file is the base64 TEXT of the file — a
different corruption from the CR loss above, and the one to suspect when the preview reports the
leading bytes as `69 56 42 4f` ("iVBO", the head of the PNG base64 alphabet). Two signals confirm
it with no tooling: the stored length is ~4/3 of the real file's, and it is a multiple of 4 (base64
text of a 1.7 MB image lands at 2.3 MB). `repairBase64Attachment`
(`workers/lib/attachment-content.ts`) is the repair, applied per attachment in `receiveEmail`
before the R2 put and before the row's `size` is taken from the bytes — so the row reports the
repaired length, not the text's. Keep it narrow: the body must be nothing but base64 characters
and whitespace AND the decoded bytes must start with the declared type's signature, because
decoding on "looks like base64" alone would rewrite a text attachment that happens to be base64
(the test suite pins that negative case). It is additive to `encodeBinaryParts`, not a
replacement: base64 and quoted-printable parts that already decode correctly are untouched by
both.

### MIME fixtures: a malformed probe invents app bugs

A part needs a blank line between its headers and its body — in a `join("\r\n")` build, the
trailing empty element is what produces the second CRLF — and its body must be followed by CRLF
before the closing delimiter. One CRLF short and the attachment is stored 0 bytes; a delimiter
glued to the body and the decoded content gains the delimiter's bytes (+2, +6…). Both read as
pipeline bugs and cost probe rounds. Decode the fixture with the parser directly (no worker) and
compare against an encoding already known to pass — base64 — before believing a surprising size
or a missing payload; when a size is off by a constant, diff the raw fixture bytes against the
working test's fixture. A hand-rolled quoted-printable encoder must break lines BETWEEN tokens
(an `=` soft break), never inside an `=XX` escape — a mid-token wrap is an invalid part, not a
pipeline bug. And select the attachment row by `mimetype`, never by index: a message's container
parts can come back as zero-byte entries ahead of the real payload.

### The preview's own diagnosis

When the preview's fetch SUCCEEDS the bytes are still decoded before rendering
(`createImageBitmap`), and a payload that is not a decodable image reports type, size and the
leading 12 bytes in hex instead of a broken icon. A 200, the row's content type and a plausible
size are all consistent with corrupt bytes — the hex is what distinguishes a stored base64 text
body (`69 56 42 4f` = "iVBO", the undeclared-base64 class the ingest repair now decodes), a
CR-stripped PNG (`89 50 4e 47 0a 1a 0a`, the `0d` gone, the un-encoded-binary class
`encodeBinaryParts` now prevents), and a PNG that is intact but rejected by the decoder (the image
itself). Either of the first two on live mail means the message predates the repair or reached
storage by a path that bypassed `receiveEmail` — re-send, and check that path.

## Calendar invites (iMIP)

A `text/calendar` part is parsed at ingest (`workers/lib/calendar.ts`, migration 29's
`calendar_invites`: one row per email, metadata-only, bounded, REPLACE on re-ingest) and recorded
best-effort right after the duplicate early return — the message stays ordinary mail either way.
postal-mime DOES surface the part's content-type parameter as `attachments[i].method` (measured:
`method: "REQUEST"` on the entry, content a Uint8Array; absent when the part omits it), so the
fallback chain is the parameter, then the body's `METHOD:` line, then PARTSTAT/STATUS inference.
The panel card (Accept / Decline / Tentative, method REQUEST only) posts to
`/invite-response`, which builds an iMIP REPLY with `escapeIcsText` on UID/SUMMARY and bounded
addresses (no ICS injection), sends it to the organizer as a `text/calendar` attachment plus a
short text body, stores a best-effort Sent copy, and records the response. No agent/MCP tool —
it is a send path, so it stays operator-only.

## Reading attachment content (`get_attachment`)

Read-only on both surfaces: metadata always; text content only for text-ish mimetypes (`text/*`
plus the listed application types plus `message/rfc822`), capped at 200 000 chars with a
`truncated` flag; omitted with a reason for binary types, stored size above 1 MiB, and a missing
R2 object. Binary/oversize are decided BEFORE any R2 read (the tests pin that ordering), and the
key shape is the one `deleteEmailWithAttachments` uses
(`attachments/<email id>/<attachment id>/<filename>`). A missing row follows the tool not-found
convention (`{ error: "Attachment not found" }`, `mcpResult` sets `isError`).
