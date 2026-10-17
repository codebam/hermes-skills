---
name: hermes-background-processes
description: Use when supervising a long-running background process.
version: 1.0.0
author: Hermes Agent
license: MIT
metadata:
  hermes:
    tags: [background-process, monitoring, logs, builds, process-manage]
    related_skills: [hermes-session-watch, nixos-flake-verify-in-sandbox]
---

# Supervising background processes

## When to Use

- A build, scan, sync, render or test suite runs via
  `terminal(background=true)` / `osb-work exec` and someone needs to know
  whether it is healthy, stuck, or done.
- A heartbeat notice ("still running after Nm") arrives and you must judge it
  without asking.
- Not for watching a different Hermes session — `hermes-session-watch` owns
  that. Not for quick foreground commands you can just run.

## Where the truth lives

- Launch returns a `proc_<id>`; `process_manage(action="poll")` shows only a
  tail window, `action="wait"` blocks until exit, `action="kill"` stops it.
- The COMPLETE output is on the host at
  `~/.hermes/cache/scratch/hermes_bg_proc_<proc_id>.log` (`ls -t
  ~/.hermes/cache/scratch/hermes_bg_proc_*.log | head` finds the newest).
  Grep this file — not the poll preview — for every status question.
- `notify=true` fires once at exit; `heartbeat=<secs>` adds periodic
  notices. A heartbeat's "output since last heartbeat" is a DELTA and can be
  empty while real progress continues (stream buffering). A quiet heartbeat
  is never evidence of a stall by itself — check the log mtime.
- Launch long commands with their own breadcrumbs so the log is
  self-describing:
  `bash -lc 'date "+START %F %T"; time <cmd>; rc=$?; date "+END rc=$rc"; exit $rc'`.

## The `\r` rule — line tools lie on progress output

Progress-writing tools (nix, curl, wget, docker, cargo, rsync) separate
updates with carriage returns, so a whole run can be very few "lines":
`grep -c`, `wc -l`, `head`/`tail` report garbage (1 match for 30+; stale
text). Normalize first, always:

```sh
tr '\r' '\n' < "$log" | grep ... | tail -8
```

Then the counts that matter: `copying path ... from 'https://…'` (what a
cache supplied), `building '…'` (the current wave), `error` minus `ignored`
(real failures — `error (ignored):` lines are non-fatal).

## Liveness checks when output is quiet

- `stat -c '%s %y' "$log"` — mtime advancing = alive. Frozen mtime plus no
  CPU movement = genuinely stuck.
- `uptime` — a heavy job shows in loadavg.
- Artifact progress: newest files at the output location (`ls -lt`), growing
  sizes.
- Process census via `ps -eo etimes,comm,args`. For container-backed jobs the
  in-container census can miss the real workers (different PID namespace) —
  trust file/store mtimes over ps there.

## Stopping and restarting

- `process_manage(action="kill")` ends the client. A container-backed job's
  worker can outlive the kill — and if it holds shared locks (nix store locks,
  build scratch dirs) the NEXT job blocks on "waiting for lock" indefinitely,
  not merely competing for cores. Before relaunching, verify workers drained;
  in a container with no `ps`, scan `/proc/[0-9]*/cmdline`. Full in-container
  cleanup recipe: `osb-work-nix-builds`.

## Reporting (this operator audits claims)

- State the observation TIME and live evidence — last log line, mtime,
  load — not a restatement of the previous status.
- Quote denominators you actually have: "N derivations to build", "M paths
  from cache", the current wave's names.
- When asked "why is it building X?", answer what X IS from the log before
  theorizing about causes.

## Support files

- `scripts/watch-log.sh <proc_id> [lines]` — normalizes and tails a job's
  log with a size/mtime header plus a filtered error tail; the quick status
  glance.
