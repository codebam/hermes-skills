# Live-session debugging: forensics, then a nested repro

## Build drift — check before diagnosing

- `readlink -f /run/current-system/sw/bin/viewport` → the running store
  build (a `viewport-cef` package); its page is `<store>/share/viewport/shell/`.
- `diff -rq <store>/share/viewport/shell data/shell` — identical means the
  tree page IS what the user runs and repo edits change live behaviour; a
  diff means report which side you are debugging before touching code.
- `ls target/debug | grep -iE 'shell|cef|webkit'` — a plain cargo build
  serves webkitgtk via a sibling shell program; when it is absent, run the
  nested repro with the installed binary (it carries CEF). A nested run that
  never reaches "shell is talking to us" is an engine problem, not a layout
  problem.

## Capture before reproducing

- `RUST_BACKTRACE=full viewport > ~/viewport-crash.log 2>&1` is the logger
  wrapper; `~/viewport.log` (the session's own stdout) is truncated and
  recreated at every session start, so evidence from earlier runs is already
  gone unless the wrapper was running. Both files are truncation points —
  the wrapper truncates `~/viewport-crash.log` at start (`>`) — so copy out
  anything still needed before the restart.
- No coredump + no journal entry is normal for a clean exit or a kill; only
  a "thread 'main' panicked" line (stderr, captured above) or a coredump
  proves a crash. Do not accept "it crashed" without one.

## Reading the log

- `sed 's/\x1b\[[0-9;]*m//g' ~/viewport-crash.log > /tmp/clean.log` FIRST —
  the raw file carries ANSI escapes and `awk '$1 >= "2026-…"'` time-slices
  silently return nothing.
- Timestamps are UTC; local time here is EDT (UTC-4).
- At info level: view announces (`view N: dmabuf …` / `shm …`), every chord
  press (`viewport::input: chord: Bound(Shell("…"))`), X11 WM errors
  (`smithay::xwayland::xwm: Got X11 Error`), workspace changes
  (`viewport::apply`).
- `VIEWPORT_LOG='info,viewport::ipc=debug'` adds every message from the page
  — `from <id>: {"type":…}` — including `view.layout` (the shell's rects)
  and `window.fullscreen.set`. It is the only live view of the shell half of
  any chain; it needs a session restart to set.

## Steam minidumps (game crashes)

- `/tmp/dumps/assert_*.dmp`; uploaded and DELETED within seconds. Archive
  first: `while :; do cp -an /tmp/dumps/*.dmp /tmp/archive/; sleep 0.2; done`.
- Identify what crashed: `journalctl -o verbose _PID=<uploader-pid> | grep -m1
  _CMDLINE` — the cmdline carries `ProductName <name>`. The prefix on journal
  lines is the syslog tag, not a unit — `_SYSTEMD_UNIT=` never matches these;
  use `_PID=`.
- Correlate dump times against `chord:` presses and pointer capture/lock
  lines in the compositor log.

## Nested repro harness (real shell page, throwaway instance)

Why: `--headless` never starts the shell page (`start_shell` has callers in
winit.rs and udev.rs only). A nested instance does — it is throwaway, but it
opens ONE window in the user's session; tell them before launching.

- Launch: `<viewport> --socket /tmp/vp-x.sock --layout scrolling` with env:
  - `VIEWPORT_SHELL_URL=file://<repo>/data/shell/index.html` (tree page)
  - `VIEWPORT_LOG='info,viewport::ipc=debug'`
  - `XDG_CONFIG_HOME=/tmp/vp-x-home` (`viewport/config.json` = `{"layout": …}`)
  - `XDG_STATE_HOME=/tmp/vp-x-home` — MUST isolate: `session.save` goes
    through the compositor and writes `session.json` into the state dir;
    without this the run loads/replays/overwrites the user's real session
    slots.
  - delete `VIEWPORT_SOCKET` from the child env.
- Wait markers: `shell is talking to us`; `Xwayland ready on :N` (then use
  `DISPLAY=:N` for X11 probes); `first frame, WxH` (shell up; WxH is the
  nested output size every rect is compared against — read it, never
  assume).
- Measure the shell: parse `from <id>: …` lines for `"type":"view.layout"`.
  A fullscreen window must settle at x=0,y=0,width=W,height=H with no clip;
  settling in a tiled hole means the covering never applied.
- Subscribe BEFORE spawning clients, with the same binary as the instance
  (same-build trust): `<viewport> msg --socket /tmp/vp-x.sock --timeout 0
  -t subscribe view.added`.

## Injecting real key events (focus-gated)

- Config binds only see REAL device events — a uinput keyboard the
  compositor can open. `input.key` never reaches the binding search. Tag
  the synthetic device with vendor `0x28de` so udev grants the uAccess ACL
  (an untagged one stays unreadable); the ACL lands within ~6 s.
- Emit chords as a HELD shape: modifiers down, then the key down/up under
  the hold, then modifiers up — one overlapping stream. Per-key
  press-and-release loops emit taps, which no chord bind can match; that
  shape is also how you reproduce the failure half of a test pair.
- Gate every emission. A nested window takes focus on map, but real user
  activity steals it mid-test and ungated keys then land in the user's
  windows. Bind a probe key to a marker file (`exec touch …`), emit it,
  wait for the marker, and only then send the test chord; abort the run
  when a gate fails, and re-gate before each chord.
- Watch focus directly: `<viewport> msg --socket <sock> --timeout 0
  -t subscribe view.focused view.added view.removed` (same binary as the
  instance), timestamped; an unexpected focus change to another view
  explains a "failed" chord with no code being wrong.

## Fullscreen request shapes — test the one you did not

Each shape enters through a different path; test the one you did not
before concluding anything about "fullscreen does not work":

1. xdg: `foot --fullscreen` (`-F`) — exercises announce →
   `window.fullscreen.set` → covering.
2. X11 property before map: `_NET_WM_STATE=[_NET_WM_STATE_FULLSCREEN]` set
   before `XMapWindow` — the fork reads the initial property at map/manage.
3. X11 ClientMessage after map: sent to root, `data[0]=1` (ADD).
4. X11 property write after map — the Wine/Proton shape: the client
   writes `_NET_WM_STATE` itself (fork `property_notify` read-back).
5. No request at all: the shell chord `window.fullscreen` or a
   `view.fullscreen` socket grant (the Steam Big Picture path). The
   client shapes never exercise it — test it separately with
   `msg -t shell.command --command window.fullscreen` against a mapped
   client window.

Client for 2/3: `scripts/x11-fullscreen-client.c` (modes pre/post/plain).
Compile in the repo devshell — cc/pkg-config/libX11 are there, not on the
host PATH: `nix develop -c bash -c 'cc -O0
~/.hermes/skills/software-development/viewport/scripts/x11-fullscreen-client.c
-o /tmp/fsclient $(pkg-config --cflags --libs x11)'`.

Grant evidence, both needed — and state and geometry are independent here:

- `xprop -id <win> _NET_WM_STATE` lists `_NET_WM_STATE_FULLSCREEN` once
  granted.
- `xwininfo -id <win>` shows where the client actually is. Grant and
  geometry are independent: a granted window still at its old rect means
  the grant-path configure is not reaching the client (the resize gap),
  not a shell-half covering failure — the frame can be gone and the
  covering applied while the client keeps its size. Localize with the
  shell's `view.layout` rects before blaming either half.

## X11 fullscreen geometry — who resizes the window

Who may move an X11 window's size, verified in the tree:

- The grant resizes exactly once: `configure_x11_fullscreen` in
  `apply.rs` sends the output rect at the grant from every entry point
  (`answer_x11_fullscreen`, `set_view_fullscreen`, the announce of a
  pre-map hint), deduplicated against `last_configure`, and
  `view_layout` skips `x11.configure()` while `x11.is_fullscreen()`
  except for the fullscreen window's own SETTLED rect, which it lets
  through (so one that crosses onto another output follows it).
- `configure_request` answers a PLACED window with the rectangle it already
  has — a post-map self-resize is refused. Only a pre-map request (window
  not yet placed) sets its size, so a client that sizes itself before
  mapping (Wine/Proton) reaches fullscreen geometry, while one that expects
  the WM to resize it (EWMH: the WM MUST size a fullscreen window to the
  monitor — SDL, Steam Big Picture) is granted and keeps its old size:
  frame hidden, window not resized. That symptom is the resize gap, not a
  shell-half failure.
- The dedup is what holds both constraints at once: Wine leaves
  fullscreen on any configure that is not the rectangle it negotiated,
  while EWMH clients need the configure to the monitor rect — so a
  client that already holds the output rect (a Wine game that negotiated
  it) is told nothing, and a client at any other size gets exactly one
  configure to the output rect at grant. A per-frame configure still
  breaks Wine; keep it one-shot. Test BOTH client families before
  calling a change here done: the EWMH shapes with `xwininfo` headless,
  and Wine/Proton via `scripts/nested-real-game-harness.js`.
- `tests/xwayland-fullscreen.test.sh` asserts only the property
  handshake (`fullscreen=0` before `fullscreen=1`), never geometry — a
  resize regression is invisible to it. The geometry check is a headless
  probe, no nested window needed (`--headless` runs the shell): start a
  headless instance, map `x11-fullscreen-client.c`'s window as the only
  view, record `xwininfo -id <win>` and `xprop -id <win> _NET_WM_STATE`,
  send `msg --socket <sock> -t shell.command --command window.fullscreen`,
  wait out the settle (~3 s), record again. Granted means the state lists
  `_NET_WM_STATE_FULLSCREEN` AND geometry at 0,0 WxH (the output);
  geometry unchanged across the grant is the resize gap. Toggle again to
  restore.

When code reading leaves the request shape ambiguous (does the client
self-resize or expect the WM to?), one logged live session settles it:
restart via `~/viewport-logger.sh`, have the user reproduce and LEAVE the
client in the broken state (no manual recovery), then read the log for the
request shape and probe the live window with `xprop`/`xwininfo` while it is
still wrong.

Root sanity: `xprop -root _NET_SUPPORTED` must list
`_NET_WM_STATE_FULLSCREEN` (Wine uses the EWMH path only when it does).
Tools are not installed; build them:
`nix build --no-link --print-out-paths nixpkgs#xorg.xprop
nixpkgs#xorg.xwininfo nixpkgs#xorg.xrandr`.
