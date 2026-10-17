---
name: parallel-code-audit
description: "Use when auditing a codebase with review subagents."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [code-review, audit, subagents, parallel, quality, security, performance]
    related_skills: [requesting-code-review, simplify-code, codebase-inspection, subagent-driven-plan-execution]
---

# Parallel code audit

## When to Use

- Asked to check a codebase (or its high-value files) for code quality,
  performance, security, or "make sure it is up to standard".
- A repo-wide or area-wide review that is too big for one pass and benefits
  from parallel readers.

Fan out read-only review subagents by concern, verify their findings, and
consolidate them with gate evidence. The deliverable is a VERIFIED audit
report: consolidated findings with file:line evidence plus the repo's own
gate results. Not a fix — fixes are a follow-up job the user asks for
separately.

## Procedure

1. **Inventory before fanning out**, so "high value" is evidence not taste:
   - size: `find <dirs> -name '*.rs' | xargs wc -l | sort -rn | head -40`
     (swap the glob per language);
   - churn: `git log --since='6 months ago' --name-only --pretty=format: --
     <paths> | sort | uniq -c | sort -rn | head -30`;
   - hazard density: per-file counts of `unsafe`,
     `\.unwrap\(\)|\.expect\(|panic!`, plus the named trust boundaries
     (sockets, parsers, IPC) and hot paths (render/input/event loops);
   - the repo's own gate (`.githooks/pre-commit`, CI config) — you will run
     it as evidence.
2. **Read the repo's prior-review artifacts** (FIXES.md, REVIEW.md, handoff
   notes). Children must not rediscover defects already fixed and landed —
   they spot-check that the fixes are present. Known deferred gaps stay
   deferred; only report beyond what is stated there.
3. **Start the mechanical gate FIRST, in the background** (the repo's own
   fmt/clippy/deny/tests or equivalents) while the children read. The gate
   is the evidence for "up to standard"; code reading alone is not.
4. **Spawn 4–9 read-only children, one per CONCERN** — IPC/trust boundary,
   capture/privacy, hot per-frame path, concurrency/lock discipline, input,
   config/startup, FFI/unsafe, drivers/backend, frontend/shell — never one
   per file: a bug class like a deadlock is a pair of call sites in
   different files. Each child's `context` carries:
   - repo path + 1–2 lines on what the project is (children know nothing);
   - READ-ONLY: no edits, no builds/tests (a gate build runs concurrently
     and concurrent cargo serializes on the build lock); read with absolute
     paths via read_file/search_files;
   - the prior-artifact instruction from step 2;
   - concern-specific focus bullets (that area's hazard classes);
   - findings format: severity (critical|high|medium|low), category,
     file:line, the quoted code as evidence, suggested fix, and a
     `confirmed` flag (true = read and sure; false = suspected);
   - full report to `/tmp/<topic>-review/g<N>-<area>.md`; final message =
     top ≤15 findings + coverage (read fully / skimmed / skipped).
   Enforce the shape with delegate_task `output_schema`
   (`{report_file, findings[], coverage}`).
5. **While children run, classify gate reds.** Reproduce a failing unit in
   isolation with the environment fix before believing it is a regression.
   A gate step that fails early hides the later steps — report only on
   steps that actually ran, and re-run the remainder to completion.
6. **Consolidate**: merge the reports, spot-check the findings you present
   as fact against the actual code, dedupe findings two groups both
   reported, order by severity, and end with explicit coverage gaps.

## Pitfalls

- A child's "fixed", "passes", or "written" is a self-report — verify
  external effects yourself and open the cited line before asserting a
  finding as fact; unverified findings stay marked suspected.
- Keep children read-only even when a fix looks trivial: parallel edits in
  a gated repo need coordinated commits and one gate run, which is the
  parent's job after the audit.
- Rank by blast radius, not line count: a reachable panic or deadlock in a
  daemon/compositor/server is critical; an allocation nit in a rarely-run
  script is low. Put the severity scheme in the child prompts or the
  reports come back as style nits.
- The gate result must come from one run you controlled on the exact tree
  audited — state that in the report; a child may never be the source of
  the gate claim.
- Background subagent results arrive between turns: end the turn with a
  one-line status instead of polling transcripts or report files to wait.
