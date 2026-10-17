---
name: subagent-driven-plan-execution
description: Use when executing a plan with background subagents.
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [subagents, delegation, plan-execution, verification, orchestration]
    related_skills: [parallel-agent-worktrees, merge-reconciler, plan]
---

# Subagent-driven plan execution

Execute a written implementation plan with background subagents: the parent orchestrates and verifies, each subagent owns one phase (or a disjoint slice). Proven end-to-end on a multi-phase pipeline build (2026-09).

## When to Use

- A written plan exists (`.hermes/plans/*.md`) with exact file contents, verification commands and expected outputs, and its phases are to be executed in a shared workspace.
- Phases are independent enough for one worker per phase (or parallel workers on pairwise-disjoint file sets).
- Not for a single small change (do it yourself), and not when phases need isolated worktrees with a merge gate — that is `parallel-agent-worktrees`.

## Before dispatching anything
- **Prove the filesystem is shared.** Have the first child's FIRST action be writing a marker file (e.g. `<workspace>/.sa-fs-marker`); check for it from the parent's terminal. If it never appears, the model is invalid — stop and re-plan.
- The plan must be self-contained: exact file contents, exact commands, expected outputs (pre-validated in a scratch dir so the numbers are real), and per-phase commit lines. Give children the plan's path plus "read it and follow it exactly" — never a paraphrased version.
- Hash your own validated scratch copies of key files up front; those hashes audit children later.

## Dispatching phase workers
- One subagent per phase, or parallel workers with **pairwise-disjoint file sets**. Never let two workers edit the same file concurrently.
- Every task context needs: absolute repo path, env facts (toolchain invocation, no-install rule, language/runtime versions), coordination guardrails, and an explicit honest-failure rule: *stop and report raw evidence; never fabricate; never force-match by editing the artifact under test*.
- Git guardrails: targeted `git add <paths>` only (never `-A`/`.`); never touch other workers' paths; on `index.lock` wait 2s and retry once. For parallel commits into a shared tree, `git commit --only -- <paths>` leaves a foreign staged index untouched.
- Demand evidence in the final report: raw command outputs, sha256sums of every created file, `git show --stat`, the RED-phase output for TDD steps, DONE/BLOCKED + caveats.

## While children run
- Do the work children cannot: browser/manual captures, cross-cutting fixes, memory writes.
- Long jobs (scans/builds): instruct children to run them as background terminal processes with completion notification. Parent: never poll transcripts or artifacts — end your turn; results arrive as messages. Batch tasks in one delegate call only if you want the whole set to report together; use separate calls for staggered arrivals.

## Verifying (mandatory — child summaries are self-reports)
- Re-run acceptance commands yourself; compare child-written files' hashes against your validated copies (differ? diff them — could be benign formatting; confirm logic-equivalent + tests green).
- Check `git show --stat`: each commit contains only its intended paths; parallel workers' commits must not overlap.
- Spot-check claimed positives (e.g. a "lead" finding) by reading the actual source lines.
- When verification finds a bug (e.g. a tool flag silently scanning nothing), fix it CENTRALLY, patch the plan text to match, commit separately, and log the deviation.

## Closing out
- Wrap-up doc committed (index, coverage gaps, backlog); append a run-log section to the plan file listing every deviation; write the durable outcome to persistent memory.
- Report honest negatives clearly — "no findings" is a deliverable, not a failure.
- Keep raw-heavy artifacts gitignored (`repos/`, `results/`); commit only distilled reports.
