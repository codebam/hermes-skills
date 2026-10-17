---
name: bug-bounty-source-scanning
description: Use when scanning bug-bounty program repos for vulns.
version: 1.0.0
author: Hermes Agent
license: MIT
metadata:
  hermes:
    tags: [security, bug-bounty, hackerone, semgrep, static-analysis, vulnerability-scanning]
    related_skills: [plan, grounded-citations]
---

# Bug bounty source scanning (program scope → stated vuln classes → class-matched scan)

Scan a bug-bounty program's in-scope source repos **for exactly the vulnerability
classes that program mentions** — recon the program data, capture the policy text,
map classes to semgrep rule sets, clone, scan, triage by hand.

## When to use

- Picking bug-bounty targets whose *source repositories* are in scope (HackerOne,
  Bugcrowd, Intigriti, YesWeHack).
- A scan request shaped as "find the vulnerability types this program talks about,
  clone their repo, scan for exactly those".
- Operating or extending a clone → scan → triage pipeline over program repos.

## Procedure

1. **Recon from structured data, not by scraping.** The `arkadiyt/bounty-targets-data`
   dumps (refreshed daily) carry every public program plus its full scope, including
   `SOURCE_CODE` assets and bounty flags. Prefer programs whose scope lists a source
   repo with `eligible_for_bounty: true` — cloning and reviewing that repo is
   literally in-scope work. Schema, jq recipes, and the selection table:
   `references/bounty-program-recon.md`.
2. **Capture what each program actually says about vulnerability types.** Two text
   sources: the per-asset `instruction` fields (offline in the dataset) and the
   program policy page (browser-rendered — see the recon reference for the capture
   procedure). Classify against a fixed keyword taxonomy, record mentions per program.
3. **Match classes to rules.** Per-target scan config = baseline packs
   (`p/security-audit` + language packs) + one rules file per mentioned class that is
   statically feasible. Classes with no static signal (authz/IDOR, CSRF, races,
   business logic) are recorded but never scanned — say so in the report.
4. **Clone depth-1, scan, summarize.** semgrep (class-matched configs) + gitleaks
   (`--redact`) + osv-scanner. Exact invocations, flags, and the validated starter
   rule pack: `references/static-scan-toolchain.md` and
   `templates/starter-rule-pack.yaml`.
5. **Triage by hand.** Pipeline output is *candidate* findings; a human verdict
   (TP/FP/unclear) per finding is a required gate before anything is called a bug.
   No auto-submission to the platform, ever.

## Standing rules

- **Rules of engagement:** scan cloned public source only — never send traffic to
  program infrastructure; clone live default branches; honor program text that
  excludes archived/forked repos; reports are human-validated drafts.
- **Coverage gaps are stated, not implied.** List which programs were policy-captured
  and which classes were excluded as static-infeasible. This user audits claims;
  implied completeness is treated as a defect.
- **A clean scan is not evidence of absence.** The starter rules are heuristics:
  expect false positives, and never turn "no findings" into "the code is safe".
- **Secrets stay local:** `gitleaks --redact`, no raw secrets in reports or commits,
  private disclosure if a hit is real.
- **Tighten rules through the fixture check** — rule changes are commits, and the
  annotated fixtures must stay green.

## Environment (this host's Hermes sandbox)

- Get scanners with `nix shell nixpkgs#semgrep nixpkgs#gitleaks nixpkgs#osv-scanner -c <cmd>`
  (works in the sandbox via cache.nixos.org). Never `nix profile install`; no pip/npm
  installs — helper Python must be stdlib-only.
- GitHub API is 60 req/h unauthenticated — cache repo metadata; fetch data files from
  `raw.githubusercontent.com`; follow renames with `curl -sL`; some projects live
  off-GitHub (e.g. GitLab repos clone from `gitlab.com/...`).

## Pitfalls that cost time

- semgrep `--max-target-bytes` rejects `5M` — use `5MB` or a plain byte count.
- A naive `"..." + request.args.get(...)` pattern does NOT match real concat chains
  (left-associative trees) — match the call argument and add `metavariable-regex`
  instead.
- Ruby interpolation patterns must use the `"...#{$X}..."` form, single-quoted in
  YAML (avoids `#`/`:` parsing traps).
- osv-scanner 2.x needs `scan source --recursive --format json`; without
  `--allow-no-lockfiles` a manifest-less dir exits 128, and its JSON can carry
  `"results": null` — read it with `or []` before `len()`.
- HackerOne program pages are client-rendered: static fetch returns nav boilerplate.
  Capture text via browser `document.body.innerText`, retry once on a blank render,
  manual paste as fallback. Handle existence = HTTP status (404 ⇒ no public program).
- Registry pack names are another failure mode: verify each pack resolves (a trial
  run must print `Ran N rules` with N > 0) or fall back to `p/default`.

## Pointers

- `references/bounty-program-recon.md` — dataset schema + jq recipes, program
  selection table, HackerOne page-capture procedure, API token path.
- `references/static-scan-toolchain.md` — fixture-as-spec rule validation,
  per-language pattern shapes verified to fire, scanner command lines, scan-cost
  flags, report shape.
- `templates/starter-rule-pack.yaml` — 21 validated rules (xss, sql_injection, ssrf,
  rce, path_traversal, deserialization) across Python, PHP, Ruby, JS/TS, Go.
- The workspace's `.hermes/plans/` carries the validated pilot plan for this exact
  workflow (project `h1-vuln-scan`, scripts + rules); reuse it rather than rebuilding.
