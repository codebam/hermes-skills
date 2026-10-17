# Emulated input through the RemoteDesktop portal (XTEST → libei)

## The chain, and the two ways it dies silently

- Since Xwayland 23.2.0 an X client's XTEST calls have a second exit:
  Xwayland translates them to libei events and negotiates consent through
  `org.freedesktop.portal.RemoteDesktop` (xdg-desktop-portal frontend →
  `org.freedesktop.impl.portal.desktop.viewport`). With that grant, xdotool
  and Steam's Steam Input mouse move the REAL cursor on any compositor that
  implements the portal — no compositor-specific Xwayland support, no uinput,
  and a prompt the person at the machine answers.
- Viewport's pieces: `crates/viewport/src/screencast/remote.rs` (impl v2,
  `ConnectToEIS`; older clients use per-event Notify),
  `crates/viewport/src/screencast/portal.rs` (session table shared with
  ScreenCast), `crates/viewport/src/libei.rs` (EIS server; its events ride an
  `InputBackend`, so the binding matcher and pointer constraints treat them
  exactly like device events — unlike `inject_key`, which skips the binding
  filter), `data/shell/screencast.js` (the consent dialog for picks carrying
  `devices[]`), `data/portal-share/xdg-desktop-portal/portals/viewport.portal`
  (routing, installed by the flake's `programs.viewport.portals.enable`).
- No prompt and no injection ⇒ check ROUTING before the impl:
  `viewport.portal` declares `UseIn=viewport`, so the frontend selects this
  backend only when `XDG_CURRENT_DESKTOP` contains `viewport`, and the
  frontend daemon must be running. Then check the build: Xwayland must be
  linked against libei (`ldd $(command -v Xwayland)`); without it the
  translation does not exist and no compositor-side debugging finds a bug.
- Then the two silent killers, both on Xwayland's side of a `/dev/null`
  stderr, so the compositor's log shows NOTHING while XTEST keeps working in
  X11:
  - the spawn must pass `-enable-ei-portal`. `state.rs` probes
    `Xwayland -help` first and only passes it when advertised — an old server
    EXITS on an unknown option rather than ignoring it;
  - the spawn must pass `DBUS_SESSION_BUS_ADDRESS` through the `envs` list.
    smithay starts Xwayland with a CLEARED environment (PATH +
    XDG_RUNTIME_DIR, then what the caller adds), and the handshake is D-Bus:
    without the bus address liboeffis cannot ask, and nothing arrives.
    "The X pointer moves but the compositor hears nothing" is this bug.

## Consent model (deliberate)

- RemoteDesktop sessions are never resumed from a token (`persist_mode`
  answered 0 — every session asks) and a session with no shell page to ask
  through is refused outright. A re-prompt annoyance is a session-lifetime
  question (how long the frontend or the X client holds the session), never a
  reason to skip asking.
- The request identifies no originating X client (Xwayland is the caller).
  Never write prompt copy that names the application behind the XTEST; log
  whatever identity the request does carry.

## Device grants and coexistence with the uinput bridge

- `Start` answers with what is actually granted — a subset of the
  `SelectDevices` wanted set — and `libei.rs` builds the EI seat with only
  those devices (a pointer-only grant is a seat with no keyboard).
- The offer is narrowed before the person is asked: `shape_grant` in
  `remote.rs` gives a request that is exactly keyboard+pointer with NO types
  (the oeffis/XTEST shape) the pointer alone — an X client's keys already
  have a path to this seat through the bridge, and the same chord twice fires
  twice. Everything else keeps what it asked for: a request that wants to
  watch as well (the remote-support shape) keeps its keyboard. The chooser
  wording follows the grant (`cursorOnly` in `screencast.js`: "control the
  cursor" when `devices` is exactly `['mouse']`).
- The `viewport-x11-bridge` mirror (deck-controller-chords.md) re-emits X
  key/pointer STATE, which includes everything XTEST synthesises. A stream
  both granted over this path and mirrored by the bridge arrives at the seat
  twice. Keep each stream on exactly one path and prove it from the log: one
  `input: pointer: delta …` line per motion, never two. The pointer-only grant
  above keeps the KEYS on the bridge's side; the pointer now has both paths,
  and the bridge's pointer mirror is the one to retire — live check first,
  never both at once.
- Headless regression cover for the request half:
  `tests/xwayland-xtest-portal.test.sh` (the Xwayland the compositor starts
  carries the flag and the bus address; the request arrives as `select
  devices 3`; the offer is narrowed; a headless instance refuses it, and
  nothing is granted). The grant half needs a live seat.

## Harness

- XTEST client: `nix shell nixpkgs#xdotool -c env DISPLAY=$D xdotool …`;
  derive `D` from `/tmp/.X11-unix`. Exercise all three shapes —
  `mousemove_relative` (what Steam's trackpad mouse emits), a warp
  `mousemove x y` (what an X11 game recentering does), and `click 1`. A
  harness that tests only relative motion never sees the absolute mapping.
- The chooser answers to PHYSICAL keys only, and a headless harness has
  neither half of that. The picker branch lives in the libinput key filter in
  `input.rs`; `viewport msg -t input.key` goes through `inject_key`, which
  consults the chord table and nothing else, so a key over the control socket
  is forwarded to the focused client and the chooser stays up (verified: the
  log shows the message arriving, then no confirm). And the chooser is only
  RAISED when a desktop page has committed a DMA-BUF (`shell_can_draw`):
  headless WebKitGTK paints shm — `it is painting into shared memory rather
  than a DMA-BUF, and nothing will be drawn` — so a headless instance refuses
  the request with `no desktop page is drawing` before any prompt exists.
  Exercise the grant half on a live seat, or with two temporary reversible
  hacks (force `shell_can_draw` true; route injected keys to the picker) —
  both reverted before committing. Assert the gate as behaviour: no
  `input: pointer: delta` lines while the prompt is up, movement only after
  Enter, nothing after Esc.
- The chain's own log lines, in order, on an instance started with
  `VIEWPORT_LOG='info,viewport::screencast=debug'`: `remote desktop: create
  session … oeffis_1_N` → `select devices 3` → the chooser → `chord:
  Pick(Confirm)` → `… may drive the keyboard, mouse` → `handing "" an EI
  socket` → `… is connected over EI and may drive …` → the queued motion
  flushed as `input: pointer: delta …`. A request that never gets past
  `select devices` is the emulated-input bug, not a mapping problem.
- A null result before any of the above is trusted: re-verify the routing
  preconditions (UseIn match, frontend running, Xwayland linked to libei).
  A missing prompt is usually routing, not the impl.
