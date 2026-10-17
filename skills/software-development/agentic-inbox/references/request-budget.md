# The app's request budget and the zone's rate limiting rule

Why this exists: the operator's zone carries a rate limiting rule ("100 requests / 10 seconds →
Block") that blocked his own browsing. "Make fewer requests" is therefore two jobs at once —
what the client asks for, and what the edge counts.

## What the edge counts

- A rate limiting rule counts EVERY request matching its expression, **including cached static
  assets** — "Also apply rate limiting to cached assets" is enabled by default and forced on
  where the plan does not expose the toggle.
- Counting periods follow the **zone** plan, not the Workers plan: Free = 10 s only, Pro up to
  1 min, Business up to 10 min. Rule expression fields are plan-gated too (Free = Path +
  Verified Bot only). Workers Paid changes none of it.
- `Block` also "stops evaluating other rules" and applies to all subsequent requests for the
  mitigation window — the page's own chunks included — so a trip makes the app look dead rather
  than slow.
- Exempt a trusted client with a custom rule: action **Skip → All rate limiting rules** (API
  phase `http_ratelimit`). Useful counts: scoped to `starts_with(http.request.uri.path,
  "/api/v1/")`, 300 requests / 10 s is ~3x the worst measured human burst; left unscoped (assets
  counting) use 500.
- What actually tripped it is in Security → Events filtered by the rule (the blocked paths) — it
  is not inferable from the app, so ask for those paths instead of theorising.

## What the client asks for (measured)

- Assets: ~87 JS chunks + 2 CSS; 9 load eagerly from the entry graph, the rest lazily per route.
  One page load is ~12-15 requests, a navigation adds a few.
- One write per action (read/star): `patchEmailInCaches` updates every cached copy of the row
  instead of refetching, and `invalidateCoalesced` collapses the rest into one leading plus one
  catch-up refetch per 500 ms window (`INVALIDATION_WINDOW_MS`). react-query folds an
  invalidation into a fetch already in flight, so the coalescer schedules the trailing refetch —
  keep that guard.
- Polls: the list and All Accounts views refetch every 30 s (2 requests/min each), never in a
  background tab; `refetchOnWindowFocus: false` and `staleTime: 30_000` sit in `app/root.tsx`.
- No per-row images or favicons in the list, no link prefetch. Remote images proxy through
  `/api/v1/mailboxes/<id>/image-proxy?url=` with stable URLs the browser caches for 7 days.
- Tasks: the items list joins `sender`/`subject` from `emails`, so a row costs no detail fetch.

## Static assets: make repeat loads free

Workers serves static assets with `Cache-Control: max-age=0, must-revalidate`, so the browser
revalidates every chunk on every load — and each revalidation is a request the rate limiter
counts. `public/_headers` (the build copies it to `build/client/_headers`; verified) gives the
fingerprinted assets the documented `immutable` treatment:

```
/assets/*
  Cache-Control: public, max-age=31556952, immutable
```

Safe because everything under `/assets/` carries a content hash — a deploy changes the hashes, so
new files arrive on their own. Never apply it to the SSR HTML.

## Adding a request: don't

A new UI feature must not add a request per row, per render or per timer tick: patch cached rows,
extend an existing query, or join the data server-side. When a request genuinely must be added,
pin it with `tests/request-budget.test.ts` — it counts real `queryFn` invocations, so a budget
claim becomes a verified one rather than a hope.
