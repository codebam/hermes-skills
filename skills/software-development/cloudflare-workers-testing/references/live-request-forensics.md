# Live request forensics: localizing a stuck request in production

For the report class: "the UI hangs with no error / the button never completes", backend is a
deployed Worker. Goal: place the stall on one specific HTTP request, or prove the client never
sent one. Worked example in this library: Element crypto flows against matrix-workers (that repo's
skill is user-owned; its forensic patterns still generalize).

## 1. Catch the request in the act (`wrangler tail`)

```
wrangler tail <worker> --format pretty | tee /tmp/worker-tail.log
```

The tail session expires after a couple of hours; restart as needed. If the worker logs
per-request pairs — arrival (`(log) <-- METHOD /path`) and completion
(`(log) --> METHOD /path <status> <duration>`) — a stalled request shows its arrival line with
NO completion line ever. Have the user reproduce ONCE while tailing: extra client clicks retry
into rate limits and muddy the log. Long-poll endpoints (sync) legitimately show long durations
— do not count those as stalls. If the app does not log such pairs, that pair-logging middleware
is worth adding: it is what makes a stuck request visible at all.

- Matching arrival in the tail, no completion = server-side stall.
- No arrival at all = the client never sent it — confirm with the browser Network tab (last
  entry pending vs completed tells the same story from the client side).

## 2. First suspects in the handler

- `await stub.fetch(...)` into a Durable Object with NO timeout. A DO call that hangs (cold
  start, storage contention, a stalled subrequest inside the DO) holds the response open
  indefinitely — and clients generally have no request timeout, so the UI hangs forever with no
  error and no console output.
- Any `await` in the request path that can block on another service (queues, subrequests)
  without an abort/timeout.
- Distinguish from a rate-limit 429: a 429 completes (arrival + completion both appear) and
  well-behaved clients surface a visible error dialog — a SILENT infinite client hang is never
  a 429.

## 3. Reconstruct how far the client got (D1 write ledger)

When a multi-step client flow writes server-side state, the write history is the progress bar:

- Prefer an append-only change-log table (one row per write, monotonic position). Query it per
  user `ORDER BY position DESC`; gaps = other users on a global counter. The exact last write
  before silence, plus the specific write that never happened, pin the stalled step.
- Rowids do not give chronology under upserts: `ON CONFLICT DO UPDATE` keeps the original rowid
  (first-insert order, last-write content), and such tables carry no row timestamps. Do not
  read a write order from rowids.
- Counter tables (per-stream positions backing sync/resume tokens) let you correlate a client's
  `since`/cursor token with its activity window.
- An upsert that refreshes `created_at` on write (`INSERT ... ON CONFLICT DO UPDATE SET
  created_at = excluded.created_at`) timestamps "last replace" — it can prove a flow reached a
  given step even when nothing else is datable.

## 4. What to ask the user's browser (when they can)

- DevTools → Network: the LAST request — its path and whether it is still "(pending)". Pending
  plus no tail completion = the server never finished responding; absent from both = the client
  never sent it.
- Console output after the flow's visible start line, plus any extra dialog — a hidden prompt
  that waits for input looks exactly like a hang.
- Ask them to leave the stuck tab as-is; one reproduction is the experiment.
