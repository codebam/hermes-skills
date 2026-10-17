---
name: hermes-session-watch
description: "Use when watching another Hermes session to completion."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [sessions, state-db, cron, watchdog, notifications, multi-agent]
    related_skills: [local-log-digest-jobs, session-librarian, parallel-agent-worktrees]
---

# Watching another Hermes session

"Notify me when my other agent completes" and "which agents are running / what
is my other agent doing" are the same class: observe a session that lives
ELSEWHERE in this Hermes install — the desktop app, the Telegram gateway and
every other chat are separate sessions in one state database — and act on its
state. You cannot drive or steer another live session; watching is read-only
observation plus a delivered notice. (For managing the session library —
finding, renaming, archiving — that is `session-librarian`.)

## When to Use

- "Notify me when my other agent completes" / "ping me when it finishes."
- "Which agents are running?" / "Is this one still running?" / "What is my
  other agent doing?"
- Any request to deliver something once a different session's work lands.

Resolve the target from evidence, and name the resolved session (title + id)
in your first reply: this operator runs several sessions at once, so a wrong
pick that is visible costs one correction instead of a silently useless
watcher.

## 1. Resolve the target from state.db

Query read-only through Python — the `sqlite3` CLI is not installed on this
host:

```python
import sqlite3, time, datetime
c = sqlite3.connect('file:/home/codebam/.hermes/state.db?mode=ro', uri=True)
# the live one is the session with fresh last_activity_at
c.execute("select id, source, started_at, last_activity_at, message_count, title"
          " from sessions order by last_activity_at desc limit 8")
c.execute("select * from session_turn_leases")        # live turns: conversation_id, holder, expires_at
c.execute("select delegation_id, origin_session, parent_session_id, state, dispatched_at"
          " from async_delegations order by dispatched_at desc limit 10")
```

- Desktop sessions never set `ended_at` — they idle. Completion is
  QUIESCENCE (section 2), never a stored flag; a session quiet for hours is
  simply done.
- Columns worth reading: `last_activity_description` ("receiving stream
  response", "tool completed: write_file (7.9s)"), `cwd` / `git_repo_root`
  (source the repo-state line of the notice), `source` (desktop vs telegram).
- Delegation manifests persist forever at
  `~/.hermes/cache/delegation/live/deleg_*/manifest.json` (`status`,
  `exit_reason`, `completed`) with transcripts in `task-0.log`; the log tail
  tells you what a subagent actually did. A manifest still saying `running`
  with an old `dispatched_at` is a stale abandoned batch, not live work —
  judge by age, never by the word.
- Cross-checks when unsure: `ps -eo pid,etime,cmd | grep hermes` (gateway and
  desktop/serve processes; they restart together on a switch). dsh is a
  different harness: its sessions log under `~/.dsh/sessions/` and their
  signal is the process, not log quiescence — do not apply this recipe to a
  dsh target.

## 2. Completion = quiescence + released turn + no in-flight subagents

All three must hold, or the notice fires early/right in the middle:

1. `now - last_activity_at >= 600` seconds. The quiet window must exceed the
   longest common single-tool runtime — a full test suite or deploy runs
   minutes with NO new message, and a shorter window false-fires inside one.
2. No `session_turn_leases` row for the session with `expires_at > now` — a
   held lease means a turn is generating this second. Filter by expiry: lease
   rows linger, and counting raw rows blocks the watcher indefinitely.
3. No in-flight delegations owned by the session: `origin_session = <id> OR
   parent_session_id = <id>` with `state not in
   ('completed','failed','error','cancelled','interrupted')`. A long delegation
   runs 45+ minutes with the parent completely silent — without this check
   the watcher fires while the agent is deep inside its own subagent.

## 3. Arm the one-shot watchdog (no_agent cron)

Copy `scripts/watch-session-completion.sh` to
`/home/codebam/.hermes/scripts/watch-<target-id>.sh` (a cron `script=` name
resolves under that directory; one copy per watched session) and set `TARGET`
at the top. The script prints a single notice on the first completed tick,
drops a sentinel so it can never repeat, and prints nothing otherwise —
empty stdout sends nothing, which is the no-agent watchdog contract. Cron
mechanics beyond that live in `local-log-digest-jobs`.

Test BOTH branches before creating the job — the env overrides keep the real
sentinel untouched:

```sh
bash ~/.hermes/scripts/watch-<id>.sh                 # live target: must print NOTHING
WATCH_TARGET=<a finished session id> WATCH_QUIET_SECONDS=1 \
  WATCH_SENTINEL=/tmp/w.sentinel bash ~/.hermes/scripts/watch-<id>.sh
                                                     # prints the notice; re-run = silent
```

Also confirm the target id resolves (`select id from sessions where id=?`):
the script stays silent for a session it cannot find, by design, so a typo
would be an eternal no-op.

Then create the job FROM the chat that should receive the ping:

```
cronjob_manage(action="create", name="watch: <what>", schedule="5m",
               no_agent=True, script="watch-<target-id>.sh",
               deliver="origin", repeat=288,
               prompt="No-LLM watchdog: deliver the script's one-shot completion notice.")
```

`deliver="origin"` resolves to the chat the job was created from;
`repeat=288` bounds the silent tail at 24h.

Script rules that matter in any edit:
- always `exit 0` — the scheduler turns a non-zero exit or timeout into an
  error alert on EVERY tick;
- absolute paths only — cron script runs do not guarantee `$HOME`;
- exactly one notice: the sentinel file is the guard; never print a
  "still running" line.

## 4. The notice carries evidence

This operator audits claims, so the ping is not "done" — it is state: session
title + id, started time, message count, last activity time + quiet minutes,
the last action, a snippet of the final assistant message, and repo state
read from `sessions.cwd` (branch @ sha, clean/dirty, last commits). Times in
his local zone. The watcher script's message already has this shape; keep it
when editing.

## 5. Lifecycle

The job ticks silently until `repeat` runs out. Remove it
(`cronjob_manage action="remove"`) once the user acknowledges, or let it
expire. Re-arming is a fresh sentinel plus a fresh job. If the ping lands
while he is in fact mid-conversation with that agent (a >10-minute pause),
the notice's last-activity line makes the state legible; that is the accepted
trade for never firing mid-run.

## Support files

- `scripts/watch-session-completion.sh` — the tested watchdog: env-overridable
  (`WATCH_TARGET`, `WATCH_QUIET_SECONDS`, `WATCH_SENTINEL`, `WATCH_STATE_DIR`,
  `WATCH_DB`), sentinel-guarded, always exits 0, absolute paths, and reads the
  completion triple (quiescence + leases + delegations) plus the notice's git
  section straight from state.db.
