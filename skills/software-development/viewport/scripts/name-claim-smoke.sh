#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Prove which session-wide D-Bus names a viewport build claims, in both
# addressing shapes, without ever touching the live session bus:
#
#   A. a private test bus — the shape an integration test has — must claim
#      all five wide names (the tests grep the log for `claimed ...`).
#   B. a private daemon addressed like logind's session bus
#      (`/run/user/<uid>/bus` shape) must claim NOTHING, log line per name —
#      this is the stray-test-instance shape, and if it claims here the
#      `crate::dbus::may_claim` gate has regressed and screen sharing breaks
#      the next time a test leaves a compositor behind.
#
# Case B uses its own sibling directory under /run/user; never aim any of
# this at /run/user/<uid>/bus itself.
#
# Env: VP_DIR (repo, default ~/Documents/git/Viewport), VP_BIN (compositor
# binary, default $VP_DIR/target/debug/viewport).
set -euo pipefail

repo=${VP_DIR:-$HOME/Documents/git/Viewport}
bin=${VP_BIN:-$repo/target/debug/viewport}
[ -x "$bin" ] || { echo "no viewport binary at $bin" >&2; exit 2; }

mesa=$(env -u LD_LIBRARY_PATH nix develop "$repo#rust" -c printenv LD_LIBRARY_PATH 2>/dev/null \
  | tr ':' '\n' | grep -E 'mesa-[0-9.]+/lib$' | head -1)
mesa=${mesa%/lib}
[ -e "$mesa/share/glvnd/egl_vendor.d" ] || { echo "no mesa EGL vendor dir ($mesa)" >&2; exit 2; }

rtbase=/tmp/vp-name-smoke
fake_session=/run/user/$(id -u)/vp-name-smoke-bus
fail=0
cleanup() {
  [ -n "${daemon:-}" ] && kill "$daemon" 2>/dev/null || true
  rm -rf "$rtbase" "$fake_session"
}
trap cleanup EXIT

run_case() { # label, dbus address, runtime dir, want-claimed, want-skipped
  local label=$1 addr=$2 rt=$3 want_claimed=$4 want_skipped=$5
  local sock=${addr#unix:path=} claimed skipped
  rm -rf "$rt"; mkdir -p "$rt/state"; chmod 700 "$rt"
  printf '{ "layout": "tiling" }\n' > "$rt/config.json"
  mkdir -p "$(dirname "$sock")"
  daemon=$(dbus-daemon --session --fork --print-pid --address="unix:path=$sock")

  env -u LD_LIBRARY_PATH nix develop "$repo#rust" --command bash -c "
    export TMPDIR=/tmp
    export __EGL_VENDOR_LIBRARY_FILENAMES='$mesa/share/glvnd/egl_vendor.d/50_mesa.json'
    export LIBGL_ALWAYS_SOFTWARE=1
    env -u WAYLAND_DISPLAY -u DISPLAY -u VIEWPORT_SOCKET \
      XDG_RUNTIME_DIR='$rt' XDG_STATE_HOME='$rt/state' \
      DBUS_SESSION_BUS_ADDRESS='$addr' VIEWPORT_RENDERER=gles \
      timeout -s TERM 10 '$bin' --headless -c '$rt/config.json' > '$rt/log' 2>&1
  " || true
  kill "$daemon" 2>/dev/null || true
  daemon=

  claimed=$(grep -c 'viewport::dbus: claimed ' "$rt/log" || true)
  skipped=$(grep -c 'viewport::dbus: not claiming ' "$rt/log" || true)
  echo "== $label (DBUS_SESSION_BUS_ADDRESS=$addr)"
  if [ "$claimed" -eq "$want_claimed" ] && [ "$skipped" -eq "$want_skipped" ]; then
    echo "   PASS: claimed=$claimed not-claiming=$skipped"
  else
    echo "   FAIL: claimed=$claimed not-claiming=$skipped (want claimed=$want_claimed not-claiming=$want_skipped)"
    grep -E 'viewport::dbus: (claimed|not claiming) ' "$rt/log" || true
    fail=1
  fi
  echo
}

run_case "A: private test bus must claim the five wide names" \
  "unix:path=$rtbase/a/dbus.sock" "$rtbase/a" 5 0
run_case "B: session-bus-shaped daemon must claim nothing" \
  "unix:path=$fake_session/bus" "$rtbase/b" 0 5

exit $fail