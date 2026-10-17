#!/usr/bin/env bash
# Capture a FROZEN viewport compositor BEFORE killing it.
#
# While the session is stuck, from another VT or over ssh:
#     ~/viewport-hang-capture.sh
#
# The compositor is alive but wedged, so everything is still readable:
# thread states, kernel stacks, syscall args, GPU fence state, userspace
# backtraces, and the X11 window state (Xwayland keeps answering even
# while the compositor on top of it is stuck).
#
# The backtrace needs ptrace. Either answer the run0 prompt when it
# appears, or pre-arm once with:
#     run0 sysctl -w kernel.yama.ptrace_scope=0
set -u

# The compositor's comm is the wrapper (".viewport-wrapp"), not "viewport",
# so match the command line first and fall back to comm spellings.
PID=$(pgrep -f 'bin/viewport$' | head -1)
if [ -z "$PID" ]; then PID=$(pgrep -x '.viewport-wrapp*' | head -1); fi
if [ -z "$PID" ]; then PID=$(pgrep -x viewport | head -1); fi
if [ -z "$PID" ]; then echo "viewport is not running"; exit 1; fi
OUT="$HOME/viewport-hang-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"

{
  echo "pid=$PID state=$(awk '{print $3}' /proc/$PID/stat 2>/dev/null) captured=$(date)"
  ps -o lstart=,cputime=,time= -p "$PID" 2>/dev/null
  grep -E 'State|Threads|voluntary_ctxt_switches|nonvoluntary' /proc/$PID/status 2>/dev/null
} | tee "$OUT/info.txt"

# Thread states and blocking points (no privileges needed for own process).
for t in /proc/$PID/task/*; do
  printf '%s comm=%-16s state=%s wchan=%s\n' "${t##*/}" \
    "$(tr -d '\n' < "$t/comm" 2>/dev/null)" \
    "$(awk '{print $3}' "$t/stat" 2>/dev/null)" \
    "$(cat "$t/wchan" 2>/dev/null)"
done > "$OUT/threads.txt" 2>&1

# Open file descriptors (a full socket or a stuck device fd is a hint).
ls -la /proc/$PID/fd/ > "$OUT/fds.txt" 2>&1
pgrep -af 'viewport' > "$OUT/procs.txt" 2>&1 || true

# X-side state — Xwayland keeps answering while the compositor is stuck.
# Locate xprop/xwininfo wherever they are (PATH, the store copies the
# long-running watchers use, or nix).
XPROP=$(command -v xprop 2>/dev/null || true)
XWININFO=$(command -v xwininfo 2>/dev/null || true)
[ -z "$XPROP" ] && [ -x /nix/store/y24jll2rxc2ahvkxnq4bvcdaypvdb8lr-xprop-1.2.8/bin/xprop ] && XPROP=/nix/store/y24jll2rxc2ahvkxnq4bvcdaypvdb8lr-xprop-1.2.8/bin/xprop
[ -z "$XWININFO" ] && [ -x /nix/store/rnk4qlqc05p0v42019vc408xc56jdsdx-xwininfo-1.1.6/bin/xwininfo ] && XWININFO=/nix/store/rnk4qlqc05p0v42019vc408xc56jdsdx-xwininfo-1.1.6/bin/xwininfo
if [ -z "$XPROP" ] || [ -z "$XWININFO" ]; then
  if [ -z "$XPROP" ]; then
    P=$(timeout 120 nix build --no-link --print-out-paths nixpkgs#xorg.xprop 2>/dev/null | head -1 || true)
    [ -n "${P:-}" ] && XPROP="$P/bin/xprop"
  fi
  if [ -z "$XWININFO" ]; then
    P=$(timeout 120 nix build --no-link --print-out-paths nixpkgs#xorg.xwininfo 2>/dev/null | head -1 || true)
    [ -n "${P:-}" ] && XWININFO="$P/bin/xwininfo"
  fi
fi
(
  export DISPLAY="${DISPLAY:-:0}"
  if [ -n "$XPROP" ]; then
    "$XPROP" -root _NET_ACTIVE_WINDOW 2>&1
    for id in $("$XPROP" -root _NET_CLIENT_LIST 2>/dev/null | grep -oE '0x[0-9a-f]+'); do
      echo "== $id =="
      "$XPROP" -id "$id" WM_NAME WM_CLASS _NET_WM_PID _NET_WM_STATE 2>&1 | sed 's/^/  /'
      [ -n "$XWININFO" ] && "$XWININFO" -id "$id" 2>&1 | grep -E 'Absolute upper-left|Width|Height' | sed 's/^/  /'
    done
  else
    echo "xprop unavailable"
  fi
) > "$OUT/x11-windows.txt" 2>&1

# Userspace backtrace: user-space first (works if ptrace_scope=0), retry via run0.
timeout 120 nix shell nixpkgs#gdb --command gdb -batch -p "$PID" -ex 'thread apply all bt' \
  > "$OUT/backtrace.txt" 2>&1 || true
if grep -qE 'not permitted|Could not attach|No such process' "$OUT/backtrace.txt"; then
  timeout 120 run0 bash -c "nix shell nixpkgs#gdb --command gdb -batch -p $PID -ex 'thread apply all bt' 2>&1" \
    > "$OUT/backtrace.txt" 2>&1 || true
fi

# Kernel stacks, syscall args and GPU fence state (root through run0).
timeout 120 run0 bash -c "
for t in /proc/$PID/task/*; do
  echo \"== \${t##*/} \$(cat \$t/comm 2>/dev/null)\"
  cat \$t/stack 2>/dev/null
  cat \$t/syscall 2>/dev/null
  echo
done
for p in \$(pgrep -f 'ffxvi.exe' 2>/dev/null); do
  echo \"== ffxvi pid \$p ==\"
  for t in /proc/\$p/task/*; do
    echo \"  == \${t##*/} \$(cat \$t/comm 2>/dev/null)\"
    cat \$t/stack 2>/dev/null
    cat \$t/syscall 2>/dev/null
  done
done
echo '== amdgpu fences =='
cat /sys/kernel/debug/dri/0/amdgpu_fence_info 2>&1
" > "$OUT/kernel-stacks.txt" 2>&1 || true

echo
echo "saved: $OUT"
ls -la "$OUT"
