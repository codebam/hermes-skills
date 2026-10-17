#!/usr/bin/env bash
# One-shot completion watcher for another Hermes session — a no_agent cron script.
#
# Setup: copy to ~/.hermes/scripts/watch-<target-id>.sh, set TARGET below, and
# test both branches BEFORE creating the cron job:
#   bash <script>                                   # live target: must print NOTHING
#   WATCH_TARGET=<finished-id> WATCH_QUIET_SECONDS=1 WATCH_SENTINEL=/tmp/x.sentinel \
#     bash <script>                                 # prints the notice; re-run = silent
# Create the job FROM the chat that should receive the ping:
#   cronjob_manage(action="create", name="watch: <what>", schedule="5m",
#                  no_agent=True, script="watch-<target-id>.sh",
#                  deliver="origin", repeat=288, prompt="No-LLM watchdog.")
#
# Behavior: on the first tick where the watched session looks finished (quiet
# >= QUIET_SECONDS, no unexpired turn lease, no in-flight delegations) it
# prints one notice and drops a sentinel; every other tick prints nothing
# (empty stdout = no delivery). Always exits 0 — a non-zero exit or timeout
# makes the scheduler deliver an error alert on every tick.

set -uo pipefail

TARGET="${WATCH_TARGET:-SET_ME}"                # <- the watched session id
QUIET_SECONDS="${WATCH_QUIET_SECONDS:-600}"
STATE_DIR="${WATCH_STATE_DIR:-/home/codebam/.hermes/cache}"
SENTINEL="${WATCH_SENTINEL:-$STATE_DIR/watch-${TARGET}.sentinel}"
LOG="$STATE_DIR/watch-${TARGET}.log"
DB="${WATCH_DB:-/home/codebam/.hermes/state.db}"

if [ "$TARGET" = "SET_ME" ]; then
  echo "$(date '+%F %T') TARGET not set" >> "$LOG"
  exit 0
fi
[ -e "$SENTINEL" ] && exit 0

out="$(python3 - "$DB" "$TARGET" "$QUIET_SECONDS" 2>>"$LOG" <<'PY'
import sqlite3, sys, time, datetime, subprocess, os, re

db, target, quiet = sys.argv[1], sys.argv[2], int(sys.argv[3])
now = time.time()

def hm(ts):
    return datetime.datetime.fromtimestamp(ts).strftime('%H:%M') if ts else '?'

c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
row = c.execute(
    "select title, started_at, last_activity_at, message_count, last_activity_description, source"
    " from sessions where id=?", (target,)).fetchone()
if not row:
    sys.exit(0)
title, started, last, mc, desc, src = row

leases = c.execute(
    "select count(*) from session_turn_leases where conversation_id=? and expires_at > ?",
    (target, now)).fetchone()[0]
inflight = c.execute(
    "select count(*) from async_delegations where (origin_session=? or parent_session_id=?)"
    " and coalesce(state,'') not in ('completed','failed','error','cancelled','interrupted')",
    (target, target)).fetchone()[0]
age = now - (last or now)
if leases or inflight or age < quiet:
    sys.exit(0)

msg = c.execute(
    "select id, content, timestamp from messages where session_id=? and role='assistant'"
    " and length(coalesce(content,''))>0 order by id desc limit 1", (target,)).fetchone()

def clean(s, n=260):
    s = re.sub(r'\s+', ' ', str(s)).strip()
    return s[:n] + ('…' if len(s) > n else '')

lines = ['✅ Your other agent just completed.']
t = (title or '(untitled)')
lines.append(f'• {src or "hermes"} session “{t[:70]}” · {target}')
lines.append(f'• started {hm(started)}, {mc} messages · last activity {hm(last)} — quiet {int(age // 60)} min since')
if desc:
    lines.append(f'• last action: {desc}')
if msg:
    lines.append(f'• final message: “{clean(msg[1])}”')

cwd = c.execute("select cwd from sessions where id=?", (target,)).fetchone()[0]
if cwd and os.path.isdir(cwd):
    def git(*a):
        try:
            return subprocess.run(['git', '-C', cwd, *a], capture_output=True,
                                  text=True, timeout=15).stdout.strip()
        except Exception:
            return ''
    br = git('rev-parse', '--abbrev-ref', 'HEAD')
    head = git('log', '--oneline', '-3').splitlines()
    dirty = len(git('status', '--porcelain=v1').splitlines())
    if br:
        strip = 'clean' if dirty == 0 else f'{dirty} uncommitted change(s)'
        lines.append(f'• repo: {br} @ {head[0] if head else "?"} — {strip}')
        for l in head[1:3]:
            lines.append(f'  - {l}')

print('\n'.join(lines))
PY
)"

rc=$?
if [ $rc -ne 0 ]; then
  echo "$(date '+%F %T') watch run failed rc=$rc" >> "$LOG"
  exit 0
fi

if [ -n "$out" ]; then
  printf '%s\n' "$out"
  : > "$SENTINEL"
fi
exit 0
