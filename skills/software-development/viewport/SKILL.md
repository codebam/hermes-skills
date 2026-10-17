---
name: viewport
description: "Use when working on Viewport: socket, tests, gates."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [viewport, wayland, compositor, control-socket, input-injection, testing]
    related_skills: [sandbox-git-operations, dsh-tool-plugins, computer-use]
---

# Viewport — the compositor at ~/Documents/git/Viewport

## When to Use

- Driving or testing a Viewport session (synthetic input, screenshots).
- Touching Viewport code: input handling, colour management, shells, IPC.
- Committing in the Viewport repo (it has its own pre-commit gate).

## Layout

- Rust workspace, branch `main`. `crates/viewport` is the compositor binary
  (also its own client: `viewport msg …`); `crates/viewport-ipc` holds the
  control-socket protocol types; `viewport-shell-*` the in-process shells.
- Build, test, and query inside the devshell: `env -u LD_LIBRARY_PATH
  nix develop .#rust -c cargo …` — the unsetting is load-bearing: the
  invoking shell's `LD_LIBRARY_PATH` can mix two nixpkgs closures and a
  fresh binary then dies at load, which reads like a stale build
  (`references/headless-testing.md`).
- `FIXES.md` is the tree's defect ledger from code reviews (one entry per
  defect, `[x]` = fixed and committed) and `HUNT2-HANDOFF.md` lists known
  deferred gaps. Read both before auditing or fixing: a ledger-fixed defect is
  not a new finding, a deferred gap is a finding only beyond its stated
  deferral, and a review-found fix gets its own `FIXES.md` entry.
- Agent worktrees go in `<repo>/.worktrees/<name>` — `.worktrees/` is already
  gitignored in this repo, so no setup commit is needed.
- The user's running session is off limits to DRIVE (control socket,
  injection) but it is the evidence: read its logs and X11 state freely.
  `--headless` DOES run the out-of-process shell: it connects, reports its
  screens and paints into shared memory (`shell: it is painting into shared
  memory rather than a DMA-BUF, and nothing will be drawn`), so shell-side
  state — `osk.wanted`, `shell.overlay` rects, every message the page sends —
  is observable headless. Only questions that need PIXELS need a throwaway
  NESTED instance, which costs one window in the user's session. Recipes:
  `references/live-session-debugging.md`.

## The control socket (the trusted path)

- Synthetic input is accepted only from binaries the compositor trusts (its
  own build; debug builds can trust configured extra executables). A
  differently-built binary is refused even at the same UID — that refusal is
  the security feature. Testing across builds fails by design.
- A privileged request refused as `ipc: this client is not allowed to send
  that request` after the session sat idle is usually a STALE BUILD, not a
  trust bug: an unattended rebuild replaces the on-PATH binary while the
  compositor keeps running (and trusting) the old store path, and trust is
  exact executable-path equality. Compare the compositor's `/proc/<pid>/exe`
  with `readlink -f /run/current-system/sw/bin/viewport` — different
  `/nix/store` hashes confirm it. The running build's own store-path binary
  (`/nix/store/<its-hash>-…/bin/viewport msg …`) still drives the session
  until restart. Diagnosis recipe and failure modes:
  `references/control-socket.md`.
- The client resolves the socket from `$VIEWPORT_SOCKET` first: any harness
  that means "the instance I started" must delete `VIEWPORT_SOCKET` from the
  child env, or it will reach for the LIVE session instead.
- Run the client as `viewport msg …` — invoking it without the `msg`
  subcommand starts a NESTED compositor and can steal the socket path you
  meant to drive.
- Conventions: `input.pointer` (absolute x/y), `input.button` (evdev code as
  a NUMBER), `input.key` (the CLI's flag is `--keycode`; the keysym flag
  belongs to `osk.key`), `input.scroll` (dx/dy notches, positive = up/right).
  The whole input family runs while locked. `shell.command --command <verb>`
  opens the shell's own surfaces with no keypress (`launcher`, `osk`) — the
  only way to drive page-side state from the socket, since the page is
  otherwise reached through chords. Flag names are governed by `msg.rs`'s
  typing table — check it before scripting a message. Message table, typing
  pitfalls, add-a-message checklist: `references/control-socket.md`.

## Emulated input: XTEST through the RemoteDesktop portal

- Xwayland ≥ 23.2.0 gives any X client's XTEST a second exit: libei events
  negotiated through `org.freedesktop.portal.RemoteDesktop`, consent prompt
  included — this is how Steam Input's mouse and xdotool move the real
  cursor on portal-owning desktops (the "it just works on KDE/GNOME"
  behaviour). Viewport's halves: `screencast/remote.rs` (v2 +
  `ConnectToEIS`), `libei.rs` (its events ride an `InputBackend`, so the
  binding matcher and pointer constraints see them like device events),
  `data/shell/screencast.js` (the consent dialog),
  `data/portal-share/…/viewport.portal` (routing; `UseIn=viewport` needs
  `XDG_CURRENT_DESKTOP` to contain `viewport`).
- Consent is every-session by design (RemoteDesktop never restores from a
  token and is refused with no shell page) and the request names no X
  client — cadence bugs are session-lifetime questions, and prompt copy
  must never name an application.
- The uinput deck bridge mirrors the same XTEST-derived state, so each
  stream must live on exactly one path (grants are per-device; one
  `input: pointer: delta …` line per motion proves it). Chain, harness
  (xdotool as the XTEST client, driving the consent dialog with
  `input.key --keycode`), and grant-shaping rules:
  `references/portal-eis-input.md`.

## Headless testing

The verified recipe — private runtime dir, headless instance, grim
screenshots with the devshell's mesa, clean-up — is in
`references/headless-testing.md`. Two environment traps live there:
surfaceless EGL needs the devshell mesa's vendor file, and long scratch
`TMPDIR`s overflow the unix-socket path limit (107 bytes) — run
socket-sensitive work with `TMPDIR=/tmp`. `nix develop` resets `TMPDIR` to a
fresh `/tmp/nix-shell.*` dir, so exporting it before `nix develop` does
nothing: set it INSIDE the command (`nix develop .#rust --command bash -c
'export TMPDIR=/tmp; …'`). The trap also reddens the gate's own
`cargo test`: an ipc test building a socket under `$TMPDIR` panics
`control socket path too long (108 > 107 bytes)`, which reads like a
protocol bug and is not one.

## Desktop-wide D-Bus names

- The five wide names — `org.freedesktop.impl.portal.desktop.viewport`,
  `org.freedesktop.Notifications`, `org.freedesktop.ScreenSaver`, and
  `org.kde.StatusNotifierWatcher` plus its per-pid host — are claimed only
  by the session's own compositor (the one on DRM): `crate::dbus::may_claim`
  gates every claim site, and a `--headless` or nested instance on the
  session bus skips each name with one `not claiming …` line. A private test
  bus is one where the instance IS the desktop, so claims there stay — which
  is what the integration tests assert when they grep `claimed …`, and why
  the decision keys on the bus ADDRESS shape (`/run/user/*/bus` is logind's).
- Prove both sides of any change here with `scripts/name-claim-smoke.sh`:
  a private bus must claim all five names; a session-bus-shaped private
  daemon must claim none. Never point an instance at the real
  `/run/user/<uid>/bus` to test this.
- A desktop-wide complaint (screen sharing refused with `screencast: the
  session is locked`, notifications or the tray missing) whose
  `busctl --user list` shows these names owned or queued by a PID that is
  not the session compositor is a stray compositor on the session bus —
  typically a leftover `--headless` test instance answering for the desktop
  from its own stale state. Kill the strays; the claim queue hands the names
  back to the session compositor by itself.

## Debugging the user's live session

- A visual complaint (washed-out colours, wrong gamma, shifted hue) aimed at
  the session is usually NOT this compositor's colour pipeline: partition
  the chain before touching `color_management.rs`. One variable per test —
  a second compositor (sway) isolates the compositor, a second client
  device isolates the renderer, the encoder toggle isolates the encoder —
  and read the suspect app's own log first: Steam's streaming log names the
  capture method and the colourspace tag it stamps on frames, and game
  frames captured through an in-process GL/Vulkan hook never traverse this
  compositor at all. Washed-out with lifted blacks is a limited/full range
  mismatch signature, not gamma. Pipeline and log details:
  the steam-remote-play skill.
- The user's observation is evidence, not a hypothesis: a screenshot they
  took or "it looks like X on this device" is ground truth to build the
  partition on. Never ask them to re-verify what they already showed you;
  when the topology is ambiguous (which device runs what), ask that once
  instead.
- An on-screen-keyboard or overlay complaint is NOT automatically the
  compositor's focus path. The OSK is a `shell.overlay` rect the page reports
  with `keep_focus` (`setOverlay` in `state.js`), and `focus_touch_target` in
  `input.rs` already returns early over such a rect — check that plumbing is
  intact, then ask whether the fault reproduces with POINTER (touchpad or
  mouse) before touching `input.rs`. Verified on the Deck: pointer works and
  the touchscreen still closes the keyboard, so the live defect is on the
  TOUCH path and the focus mechanism does not explain it. Note also that the
  launcher's filter field is IN the shell page, so a press that "takes the
  keyboard for the page" is not a focus change at all — do not reason about
  it as one.
- A keybind complaint ("my chords don't work") is about the EMITTER before
  the matcher, and the socket is the first evidence: `msg -t view.query`
  (read-only, safe against the live session) answers with the resolved
  config — the full effective bind table — plus every view. Config binds
  match the unmodified keysym with exact modifier equality, so a chord
  fires only when the modifier is DOWN at the moment the key presses; only
  real device events reach the binding search (`input.key` runs the
  built-in chords only — `inject_key` skips the binding filter). An emitter
  that taps its keys one after another can never match, and no compositor
  change fixes that. Reproduce both shapes (sequential taps vs held) in a
  nested instance with a real uinput device before touching
  `binding.rs`/`input.rs`. On the Deck, check the PATH before the emitter
  shape: Steam Input delivers chords (and its trackpad mouse) as XTEST
  inside Xwayland, which puts them on no seat by itself — the keys show in
  XQueryKeymap while evdev stays silent, no VDF change helps, and the fix
  is the x11-input-bridge (uinput re-emission, modifiers first; mirrors
  ONLY the controller layout's own keys — Xwayland/Steam key carousels
  otherwise storm the action keys; system-control keys denied; device id:
  vendor 28de for the seat rule + a novel product id, never the
  controller's own 0x1205 that Steam claims — its claim blocks input; the
  shipped faults read as phantom suspends and phantom action keys). The
  only other exit for that XTEST is the RemoteDesktop portal path below —
  the bridge and a portal grant must never carry the same stream.
  Controller emitters, the bridge's protocol constants, the VDF recipe and
  the watcher tooling: `references/deck-controller-chords.md`.
- Pin the running build against the tree before diagnosing anything:
  `readlink -f /run/current-system/sw/bin/viewport` and
  `diff -rq <store>/share/viewport/shell data/shell`. Identical means repo
  edits change live behaviour; a diff means say which side you are debugging.
- Capture the log before reproducing: `RUST_BACKTRACE=full viewport >
  ~/viewport-crash.log 2>&1` — `~/viewport.log` is truncated at every
  session start, so earlier evidence vanishes with the restart. No coredump
  and no journal entry is normal for a clean exit or a kill; only a panicked
  line or a coredump proves a crash. For a freeze hunt, raise the debug
  targets too (this is what `~/viewport-logger.sh` runs):
  `VIEWPORT_LOG='info,viewport::ipc=debug,viewport::handlers=debug,viewport::input=debug,viewport::apply=debug,viewport::state=debug,viewport_vulkan=debug,smithay::xwayland::xwm=debug,smithay::backend::drm=debug'`.
- A frozen-but-alive compositor is captured while it is still alive —
  `scripts/hang-capture.sh` (deployed as `~/viewport-hang-capture.sh` for
  the user to run over ssh) collects thread states + wchan, userspace
  backtraces (needs ptrace; pre-arm `run0 sysctl -w
  kernel.yama.ptrace_scope=0`), kernel stacks, X11 window state (Xwayland
  keeps answering while the compositor on top of it is stuck) and GPU fence
  info, all BEFORE the pkill. A healthy main thread sits in `do_epoll_wait`;
  `futex_do_wait` on it means a lock wait — read the backtrace for the
  holder (all-idle others + a futex wait = the thread deadlocked on a lock
  it holds itself).
- Never call a locking smithay tree helper (`bbox_from_surface_tree`,
  `under_from_surface_tree`, anything reaching `with_surface_tree_downward`)
  inside a `with_states`/`with_pointer_constraint` closure: those hold the
  surface's data lock and the helper locks the same surface again — one
  thread locking it twice deadlocks the compositor. It froze on the first
  pointer event under a regionless XWayland confine until `input.rs`'s
  `pointer_constraint` hoisted its bbox out of the closure (`0c83e0ae`;
  latent since `5234c827`).
- Logs: strip ANSI (`sed 's/\x1b\[[0-9;]*m//g'`) before time-slicing, or
  awk on `$1` silently matches nothing; timestamps are UTC. Setting
  `VIEWPORT_LOG='info,viewport::ipc=debug'` adds every message from the page
  (`from <id>: {...}`) — the only live view of the shell half
  (`view.layout` rects, `window.fullscreen.set`).
- The Hermes desktop app runs inside this session: a compositor restart
  kills the chat mid-turn. Restart from a detached script and tell the user,
  or let the user restart.
- Full recipes — log targets, Steam minidump identification in `/tmp/dumps`,
  the nested-instance harness, and the fullscreen request shapes with their
  client: `references/live-session-debugging.md` +
  `scripts/x11-fullscreen-client.c`. There are FOUR client shapes: pre-map state
  hint, post-map EWMH `ClientMessage`, xdg `set_fullscreen`, and the one
  Wine/Proton games use — the client's own `_NET_WM_STATE` property write
  after map — plus a fifth entry point with no request at all, the
  `window.fullscreen` chord (or `view.fullscreen`), which no client shape
  exercises. The fourth was silently dropped until the fork's `property_notify`
  read-back landed (fork rev 71269b8a); regression test:
  `tests/xwayland-fullscreen.test.sh` (`prop` phase must see `fullscreen=0`
  published before `fullscreen=1`; `post` is the control).
- Wine's fullscreen is a HANDSHAKE, not a request. After SET FULLSCREEN it
  sends `_NET_WM_FULLSCREEN_MONITORS` and requires the WM to set that
  property back (EWMH); if the WM stays silent it retries for ~2 s and then
  REMOVEs fullscreen itself. The fork's `fdb4a860` adds the atom to
  `_NET_SUPPORTED` and echoes the client's value. A second failure mode sits
  on the compositor side: the shell resends the window's rectangle every
  frame of a spawn animation, `apply.rs`'s `view_layout` configured every
  one straight through to the X client, and Wine reads any rectangle that is
  not the fullscreen one as its request having been refused — it leaves
  fullscreen on the first such configure. Both halves are fixed: the layout
  now skips `x11.configure()` while `x11.is_fullscreen()`, and the shell
  skips a fullscreen window's flip / cancels one in flight. The resize gap is
  closed as well: the grant configures the output rect exactly once from
  every entry point (the `window.fullscreen` chord, `view.fullscreen`, a
  client request, a pre-map hint at announce), deduplicated against
  `last_configure` — a client already holding the output rect (a Wine game
  that negotiated it) is told nothing, which is what keeps the handshake
  intact — and `view_layout` passes a fullscreen window's settled rect
  through while still skipping every transient one. The chord path grants
  with no client request at all and no client shape exercises it (it was
  the "borders gone, window not fullscreen" path — Steam Big Picture).
  Who resizes a fullscreen X11 window, the headless geometry probe that
  replaces reasoning about it, and the Wine-vs-EWMH constraint the dedup
  holds: `references/live-session-debugging.md`. To reproduce the whole dance
  against the real game without touching the live session use
  `scripts/nested-real-game-harness.js` (see its header for the steam-run +
  prefix-copy traps).
- Bumping the smithay fork or the renderer: `references/fork-bump.md` —
  the rebase/drop-superseded/range-diff/tag dance, the lockstep renderer pin,
  and the [patch]-table pitfall that produces two smithay instances.

## Integration suite

`scripts/integration.sh` drives the end-to-end shell tests (including the
Proton-shaped `tests/color-management.test.sh`). Run it with `TMPDIR=/tmp`
plus the mesa EGL env from the headless recipe — the EGL env is not
cosmetic: without it the capture tests fail at "a frame arrives", which
reads exactly like a regression and is not one. PROVE the env derived
(`test -f $__EGL_VENDOR_LIBRARY_FILENAMES`) before trusting any red: an
empty mesa path prints `EGL vendor: /share/…` and reds the same tests with
the same signature (worked invocation in `references/headless-testing.md`).
A new `tests/*.test.sh` runs nowhere until registered in
`scripts/integration.sh` (`run <name> <script> "$VIEWPORT"`), and a test C
client that links another X lib needs that lib in the flake's `rustDeps`
so the devshell carries its headers and pkg-config — checking only at test
time is not enough. Known environmental
failures in sandboxed contexts: `screencast-restore` (PipeWire daemon
cannot start when its LADSPA plugin paths are missing) and
`session-lock-builtin` (a log check that fails identically on base there).

Reds you cannot account for: diff against base instead of guessing. A
  base diff only counts when both runs see identical binary sets:
  `viewport-shell-gtk` beside the compositor runs even under `--headless`
  and shifts keyboard focus, which reds focus-gated tests
  (`xwayland-clipboard` gates X11 clipboard reads on an X window holding
  the keyboard) — a base dir lacking the shell passes for that reason
  alone. `cp` just `viewport` into a clean dir for each run.
  `git checkout <parent-sha>` in place (tree must be clean), rebuild
(`nix develop --command bash -c 'cargo build -p viewport'`), rerun the
same env-pinned invocation, then `grep -E '^=== .*: (pass|FAIL)$' log |
sort` both logs and diff — identical lists mean the failures are
environmental, not the change. Short of a base rebuild, the same evidence
comes from the log history: a test that passed on this identical binary in
an earlier run of this same tree is environmental too — focus-gated tests
such as `xwayland-clipboard` flip on shell focus timing run to run, and
nothing in a change shows up as pass-pass-FAIL on one binary. Restore `main` and rebuild afterwards, or
`target/debug` is left holding the wrong binary for the next run. The
suite's `xwayland-warp-hint` covers the constraint/hint RESTORE path (lock
  end → cursor to the warp target) through Xwayland's emulator; what remains
  uncovered is `input.rs`'s constraint activation on real pointer events —
  those need a live or nested session.

## Nested instances: build the binary from the SYSTEM eval

A locally built `result/bin/viewport` cannot run against the user's session:
its EGL/glvnd generation does not match `/run/opengl-driver` and the
compositor exits with a bad-platform error (vendor overrides do not help).
Build from the NixOS config instead — `/persistent/etc/nixos` has
`nixpkgs.follows` so the binary matches system mesa:
`nix flake update viewport && nix build
".#nixosConfigurations.$(hostname).config.system.build.toplevel"`, then use
`<toplevel>/sw/bin/viewport` (it resolves through to the viewport store
path). The shell is NOT baked into the binary — a nested run with
`VIEWPORT_SHELL_URL` pointing at the tree's `data/shell/` picks up shell
edits with no rebuild at all.

## X11 game aim-drift repro (locks, warps, cursor hints)

An X11 game (CS2, Wine) that recenters by warping is Xwayland's pointer-lock
emulator: the game hides the cursor and grabs with `confine_to`, and
Xwayland mirrors that as `zwp_pointer_constraints_v1` lock + a
cursor-position hint per warp. The hint is SURFACE-local; restoring the
cursor needs the SURFACE root as anchor — `element_location -
window.geometry().loc` (Space's `render_location()`), never
`element_geometry().loc`, which is the content box and sits INSIDE the
surface for a window carrying `_GTK_FRAME_EXTENTS`. Anchoring to the content
planted the cursor `extents` right+down of the warp target at every capture
end. Anchoring alone did not stop the drift: the restore also dispatched
`pointer.motion`, synthesizing a motion of `hint − wherever the hand left
the cursor` into the game's stream (+31.4,+11.2 per capture in the live CS2
log — that is the "aim drifts right and down when shooting" vector). The
fix restores with `PointerHandle::set_location` (smithay
`input/pointer/mod.rs`: "Clients will never be notified of a location
hint") — the game re-centers by its own warp and needs no event at all
(`tests/xwayland-warp-hint.test.sh`, its `FIXES.md` entry; the test asserts
BOTH the landing position and that exactly one motion at the target — the
game's own warp — reaches the client, `motioncount`). The cursor must stay PINNED to that hint stream for the whole capture and re-pinned at `new_constraint`, not just repaired at the end: Xwayland's grab mirror tears down/rebuilds mid-dance (`a capture ended` 1ms after a lock, live), so a one-time restore can run with the hint already consumed and leave the cursor hand-crept off the recenter anchor (−4,−6/−31,−11 biases per shot).

Both fixes are proven against the REPRO, not against a live game. A green
`xwayland-warp-hint` certifies that harness path alone — treat it as
necessary, never sufficient. This exact complaint returned after a fix the
repro passed, because the harness asserted cursor POSITION while the user's
complaint was aim DELTAS the game synthesizes from its motion-event stream —
the one thing a position check cannot see. When a drift report survives a
fix you verified in the repro, the repro is measuring a different quantity
than the symptom: get the live event stream before trusting another
hypothesis. Repro mechanics that must be right:

- The game's hide is `XFixesHideCursor` (now in the flake's rustDeps as
  `libXfixes`). `XDefineCursor(w, None)` means INHERIT the parent cursor,
  not hidden — Xwayland then never takes the lock and the constraint never
  exists.
- The lock materialises when the first WARP hits the hidden cursor, not at
  the grab. A harness that waits for the constraint before sending its warp
  waits forever; warp first, then look for `a client asked for a` in the
  log.
- `view.query` answers one JSON object PER LINE, config first:
  line-parse (`grep`/`sed` per line, `tail -1`), never `jq` on the whole
  blob. Look a view up by `"xwayland":true`, not by size — the shell's
  layout resizes X11 views on add (a 800x600 window became 768x568), and
  view ids are not map order.
- A test compositor restores the user's layout unless `XDG_STATE_HOME` is
  isolated (see `references/live-session-debugging.md`); the same one-liner
  belongs in any new harness.
- `cursor_position_hints` is a counter: only the FIRST hint logs (then every
  100th with `VIEWPORT_POINTER_DEBUG=1`) — do not gate a wait on the hint
  line, gate on `a client asked for a`, which logs per constraint.
- `viewport msg` REQUIRES `-t` before the message name (`msg -t view.query`),
  silently wrong otherwise.
- The compositor's own log already reconstructs the cursor path: read
  `input: pointer: delta <d> at <p>` as (the move, the pointer's location
  just before it), both in layout coordinates. Those lines are waypoints —
  in order they show where a lock/restore landed and what the cursor's
  `from` was — so a coordinate-frame error is visible with no new
  instrumentation.
- Before blaming an overlapping X window for swallowing a warp or a click,
  confirm it is actually MAPPED: `xwininfo -id <win>` prints `Map State`,
  and `xwininfo -root -tree` lists unmapped children beside live ones. An
  unmapped window (a Steam/overlay stub parked dead-center on the game's
  recenter point is the common decoy) cannot be hit-tested and is not a
  suspect.
- Assert in the CLIENT's own terms AND assert the quantity the COMPLAINT is
  about, not the one that is convenient to measure. An aim complaint is a
  delta problem in the client's event stream; asserting only the
  `XQueryPointer` result — a coordinate — can pass forever while the delta
  bug is untouched. Check both, as separate assertions with separate failure
  text: the cursor lands on the warp target, and exactly one motion (the
  game's own warp) reaches that target.
- When the harness computes "what the client consumes" (its delta
  bookkeeping, its event interpretation), take that formula from the
  CLIENT'S OWN SOURCE — fetch and read it — never infer it. An inferred
  formula fabricates phantom drift vectors indistinguishable from the real
  bug (two rounds burned on wrong arithmetic before the SDL source settled
  it). The warp-mode game's exact math is distilled in
  `references/x11-warp-input-math.md`.
- Expected movement is measured from CLIENT-side position snapshots taken
  around the injection (XQueryPointer both ends), never computed from the
  injection coordinates themselves: socket injections address
  compositor-global coordinates, the client reports content-local ones, and
  the frames differ by the surface's decoration margin — building
  expectations on the injection numbers stacks that margin into every step
  as fake drift.
- Verify causality by running the ONE harness against pre-fix and fixed
  binaries and comparing the full per-event traces: red on pre-fix and green
  on fixed proves the fix; IDENTICAL traces on both mean the choreography
  never engaged the machinery at all (the trigger is wrong, not the fix
  unproven); red on both means the instrument, not the compositor. A control phase running the
  identical path without the suspected trigger (same dance, no
  `_GTK_FRAME_EXTENTS`) must pass before AND after the fix — that is what
  proves the fix's specificity rather than a blanket re-anchor. Prove RED
  on the pre-fix binary (the system build or a rebuilt base) before touching
  code — a harness that never failed is not a harness yet.

## Repo gates and commit style

- Commits are gated by `.githooks/pre-commit` (via `core.hooksPath`):
  `cargo deny` + `fmt --check` + `clippy -D warnings` + `test --workspace`
  under its own `target/pre-commit`, both engine-flag checks, then the
  `--features wpe` check inside a podman image (`viewport-check`; cache
  volumes `viewport-check-cargo`/`-target`). First run compiles everything.
- Pre-run the gate against the frozen tree, then commit with `--no-verify`:
  `TMPDIR=/tmp git hook run pre-commit` (needs something staged), then say
  in the report that the gate ran green on this exact tree. Every hook step
  wraps `nix develop`, so the exported `TMPDIR` cannot reach the inner shell
  and `cargo test` may red on `control socket path too long` alone (Headless
  testing): if that is the only red, run the step by hand as the bullet below
  does and report the gate green-on-environment — the standing verdict is in
  the sandbox-git-operations skill.
- With nothing staged (an audit, a clean-tree check), `git hook run
  pre-commit` exits 0 without running anything — run the hook's rust step
  directly instead: `export CARGO_TARGET_DIR=$PWD/target/pre-commit` (the
  hook's own dir), then `nix develop .#rust --command bash -c 'export
  TMPDIR=/tmp; set -eu; cargo deny check; cargo fmt --all --check; cargo
  clippy --workspace --all-targets -- -D warnings; cargo test --workspace'`.
- One failing test aborts `cargo test --workspace` at that crate (there is
  no `--no-fail-fast`): every later crate never ran, so a partial red is no
  result. Classify the red first — isolate that one test with `TMPDIR=/tmp`
  set INSIDE the devshell command (see Headless testing) — then re-run the
  suite to completion before calling the gate red or green.
- Hand-running the pieces loses steps by shell, silently: `cargo deny`
  exists only in `nix develop .#rust`, and the `--features wpe` check only
  in the `viewport-check` podman image (prebuilt on this host; invoke it
  the way the hook does: `podman run --rm -v "$PWD:/src:z" -v
  viewport-check-cargo:/root/.cargo -v viewport-check-target:/target -e
  CARGO_TARGET_DIR=/target/$(printf %s "$PWD" | sha256sum | cut -c1-12) -w
  /src viewport-check bash -lc 'cargo check -p viewport --features wpe'`).
  `git hook run pre-commit` is the only runner that puts every step in its
  right shell.
- A dependency advisory in the lockfile blocks EVERY commit (cargo deny):
  bump the crate (`cargo update -p <crate>`; the advisory names the fixed
  version) and land it as its own `deps:` commit — do not bypass a fixable
  red.
- Log strings wrap long text with a real backslash-newline continuation
  (`inhibit.rs`) so the log reads as one line. A patching tool can land an
  escaped `\n` instead, and the log then splits the message with a stray
  trailing backslash: after editing a wrapped string, check its bytes
  (`cat -A`) and the rendered line in a smoke run before trusting the edit.
- Commit style: lowercase `area: prose` subjects that read as sentences
  (`input: a scroll from the socket`), bodies that explain WHY and the
  user-visible effect, `deps:` prefix for lockfile bumps. Commits here are
  unsigned by convention (`git -c commit.gpgsign=false commit --no-gpg-sign`).
  Merge commits in a fix wave carry the same two hazards — signing hangs at
  pinentry and the hook runs on the merge — so land them the same way:
  `git -c commit.gpgsign=false merge --no-ff --no-verify <branch>` after the
  gate has been run deliberately.
- The plugin repo `~/Documents/git/dsh-tool-viewport` carries the reusable
  smoke tooling (`scripts/headless-smoke.sh`, `scripts/smoke-e2e.mjs`) and
  the dsh mount overlay under `examples/`.
