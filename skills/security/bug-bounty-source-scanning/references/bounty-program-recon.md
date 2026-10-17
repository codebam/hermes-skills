# Bounty-program recon: data sources, scope mining, policy capture

## The dataset (preferred source)

`https://raw.githubusercontent.com/arkadiyt/bounty-targets-data/main/data/hackerone_data.json`
(~18 MB, refreshed daily; the same repo ships `bugcrowd_data.json`, `intigriti_data.json`,
`yeswehack_data.json`, `federacy_data.json`, plus `domains.txt` / `wildcards.txt`).

Shape: a flat array of program objects — **no `.attributes` wrapper** (a common
wrong guess):

```
{ "handle", "name", "url", "website", "offers_bounties", "offers_swag",
  "submission_state", "managed_program",
  "targets": { "in_scope": [assets…], "out_of_scope": [assets…] } }
```

Asset: `{ "asset_identifier", "asset_type", "eligible_for_bounty",
"eligible_for_submission", "instruction", "*_requirement" }`. `asset_type ==
"SOURCE_CODE"` marks repos/orgs; the `instruction` text often carries the
"archived or forked repos are out of scope" clauses.

## jq recipes that work

```sh
jq 'length' data/hackerone_data.json   # program count (drifts daily — use >= thresholds)

# programs that list source code in scope, with the bounty flag
jq -c '[.[]
  | select(any((.targets.in_scope // [])[]?; .asset_type? == "SOURCE_CODE"))
  | {handle,
     bounty: ([.targets.in_scope[] | select(.asset_type == "SOURCE_CODE")][0].eligible_for_bounty),
     repos: [.targets.in_scope[] | select(.asset_type == "SOURCE_CODE") | .asset_identifier][0:4]}]'

# one handle's source assets, bounty-flagged (evidence for the report/commit)
jq -r '.[] | select(.handle == "discourse")
  | .handle, (.targets.in_scope[] | select(.asset_type == "SOURCE_CODE")
  | "  " + (if .eligible_for_bounty then "BOUNTY " else "no-bounty " end) + .asset_identifier)'
```

Observed scale (drifts): ~455 programs, ~64 with `SOURCE_CODE` in scope, ~32 of
those bounty-eligible. Counts are evidence of order, not constants — pin the parser
with a small fixture in unit tests.

Pitfalls:

- `select(["a","b"] | index(.handle))` silently fails: inside `index(...)` the input
  `.` is the array literal, not the program. Bind first:
  `select(.handle as $h | ["a","b"] | index($h))`.
- `.targets` is an object with `in_scope` / `out_of_scope` keys — `(.targets // [])[]`
  iterates the two arrays, not the assets. Always go through `.targets.in_scope`.
- Guard absent keys with `// []` — not every program has every field.

## Target selection table

| tier | criterion |
|---|---|
| scan first | the repo itself listed as `SOURCE_CODE` + `eligible_for_bounty: true` + language with strong rule support + shallow clone feasible |
| practice | in-scope repo but VDP / no-bounty program (recognized, unpaid) |
| flag before investing | paid bounties suspended, per the captured policy text |
| skip for now | multi-GB monorepos, archived repos (often explicitly out of scope), org-wide wildcards with no concrete repo |

Order by speed: smallest repo first proves the pipeline end-to-end; then the
languages you can scan best. Record repo size with the GitHub metadata call below
before committing to a clone.

## Capturing the policy text (what vulnerability types a program "mentions")

Program pages are client-rendered; `curl` and extraction tools return nav boilerplate.

1. `browser_navigate` to `https://hackerone.com/<handle>` (bare handle; the app may
   append `?type=team` — harmless).
2. `browser_console` → `document.body.innerText`; save the text (e.g.
   `config/policies/<handle>.md`, first line noting the source URL).
3. If the render comes back blank or empty, retry once — renders are intermittently
   empty; some subpages (`/thanks`, long report lists) time out. Fallback: paste the
   policy manually; the pipeline consumes plain text, provenance noted.
4. If the program page doesn't name classes, also capture
   `https://hackerone.com/<handle>/policy_scopes`.

Handle existence check: plain GET status on `https://hackerone.com/<handle>` — 404
means no public program. Handles are exact: `rocket_chat` 200 vs `rocketchat` 404;
some orgs run the program under an unexpected handle (the PSF is `psf`, not
`python-security`).

## APIs

- `https://api.hackerone.com/v1/hackers/programs` → **401 without a token**. With a
  token (account settings → API Token) it returns structured programs including
  policy text — the upgrade path for policy capture. Never assume a 200 anonymously.
- `hackerone.com/graphql` answers trivial unauthenticated queries (`{ __typename }`),
  but do not build a pipeline on undocumented queries — use the dataset.
- GitHub metadata (budget clones): `curl -sL https://api.github.com/repos/<org>/<repo>`
  → `size` (KB, full history — shallow clones are a fraction). Rate limit 60/h
  unauthenticated; cache the results.
