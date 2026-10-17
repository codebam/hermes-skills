#!/usr/bin/env bash
# Quick status for a Hermes background process log (see SKILL.md).
# usage: watch-log.sh <proc_id> [tail-lines]
set -u
id="${1:?usage: watch-log.sh <proc_id> [tail-lines]}"
n="${2:-15}"
f="$HOME/.hermes/cache/scratch/hermes_bg_proc_${id}.log"
if [ ! -f "$f" ]; then
  echo "no log at $f; newest logs:" >&2
  ls -t "$HOME"/.hermes/cache/scratch/hermes_bg_proc_*.log 2>/dev/null | head -5 >&2
  exit 2
fi
stat -c 'log %s bytes | mtime %y' "$f"
echo "--- last $n activity (CR-normalized) ---"
tr '\r' '\n' < "$f" | grep -v '^[[:space:]]*$' | tail -n "$n"
echo "--- recent errors (excluding 'ignored') ---"
tr '\r' '\n' < "$f" | grep -i 'error' | grep -v 'ignored' | tail -5 || true
