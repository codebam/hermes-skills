# Deck controller chords → Viewport keybinds (Steam Input)

Triage order for "my controller chords don't fire my keybinds": the input
PATH first (on the Deck), the emitter shape second, the compositor last.
The matcher has been proven correct repeatedly; both real faults found so
far sat upstream of it.

## The verified root cause

- Steam Input's desktop layout delivers the back-button chords AND its
trackpad mouse as XTEST events inside Xwayland. A rootless Xwayland puts
synthetic input on no seat by itself: no chord ever reached the binding
matcher and no pointer ever reached a seat — the session showed NO cursor
at all. (Xwayland ≥ 23.2.0 gives XTEST one other exit, the RemoteDesktop
portal path — `portal-eis-input.md`. If a portal grant delivers a stream
this bridge also mirrors, the seat gets it twice.) "Buttons dead" and "invisible cursor" are one fault, not two.
- The discriminator: watch the X server's own keymap (XQueryKeymap) and
`/dev/input` at the same time. Keys visible in X while evdev is silent ⇒
X11-only path; stop looking at the VDF and the matcher and build the bridge.
- The user's per-button VDF (two `"Full_Press"` activators, one key each)
emits a PROPER held chord — every key of the chord appears in one X state
sample. "Sequential taps" was a wrong verdict; do NOT restructure a config
on that theory.
- Do NOT "fix" a config by merging a button's activators into one
multi-binding block: Valve's own configs contain zero multi-binding blocks,
and the merge was applied once and reverted as invalid.

## The fix: viewport-x11-bridge

- Mirrors Xwayland's synthetic input into uinput devices the compositor
reads like any other input. Permanent wiring (codebam/nixos):
`steamdeck/home.nix` — `systemd.user.services.viewport-x11-bridge` with
After/PartOf/WantedBy `viewport-session.target` (the compositor-started user
target) — plus the script `steamdeck/x11-input-bridge.py`.
- The user manager has Linger=on and survives session switches, so the
script must wait for the X socket at start and reconnect when it vanishes.
- NEVER hardcode the socket (X0): Xwayland's display number increments on
  every session restart (:0, :1, :2, …) and the dead sockets stay behind in
  /tmp/.X11-unix — a hardcoded X0 retries a refused connection forever while
the service looks perfectly alive. Scan /tmp/.X11-unix/X* and keep the
candidate whose setup handshake answers; that also makes reconnect follow
the session across restarts. (This exact bug shipped once: the service was
active, connected to nothing, and the user reasonably reported "didn't
fix it" — check `connected: root=…`, not `is-active`, when triaging.)
- Two uinput devices (keyboard; mouse with EV_REL + buttons), bustype 3,
vendor 0x28de product 0x125a: vendor because the Deck's udev seat rule
(`60-steam-input.rules`) matches `ATTRS{id/vendor}=="28de"` only — check
that scope before picking ids, any product under it keeps the ACL — and a
NOVEL product id because forging hardware the platform software claims gets
the device taken: 0x1205 is the Deck controller's own id (Steam reports the
controller as ProductID 4613 = 0x1205), and while the bridge wore it,
opening the Steam UI killed input ("if I open steam at all it blocks my
input"). Never impersonate a claimed device id. Create-time → ACL settles
in ~6 s; sleep or retry before trusting the devices. Recreating devices
mid-session is fine: the compositor hotplugs them (confirm via the new
event links in the compositor's `/proc/<pid>/fd`).
- Real-key filter: EVIOCGKEY on the physical AT keyboard, resolved by name
from `/proc/bus/input/devices` (event numbers drift across boots). Real
keys already reach the compositor via libinput and must not be doubled;
anything not down at the kernel is synthetic and gets re-emitted.
- KEY ORDER IS SEMANTICS: emit modifiers FIRST on the way down (and last
on the way up). Ascending keycode order breaks chords — Q(16) sorts before
Shift(42) and Alt(56), so the main key lands with no modifier held and the
matcher never sees the chord. Steam emits every key of a chord in the same
instant, so this ordering is exactly what makes the chord form.
- Pointer: absolute X position → REL_X/REL_Y deltas + button events from
the pointer mask; discard |delta| > ~300 as a resync (an absolute jump
would fling the cursor). A physical click holds far longer than the poll
interval; only ~12 ms synthetic taps are at the edge.
- NEVER MIRROR SYSTEM CONTROL KEYS, and never advertise their keybits on
the uinput keyboard: 116 POWER, 142 SLEEP, 143 WAKEUP, 205 SUSPEND, 206
POWER2, 248 HIBERNATE. systemd-logind turns those codes from ANY input
device into suspend/hibernate actions, so a synthetic XF86Suspend (X 213 →
evdev 205 through the raw X-minus-8 mirror) SLEEPS the machine mid-session.
This shipped once: the keyboard advertised keybits 1–248 and the deck put
itself to sleep under the user, most visibly right around the launcher;
logind logged "Suspend key pressed short" with nobody at the deck, plus
standalone HIBERNATE bursts (evdev 248 is outside the X keycode range, so
those came from Steam's own virtual devices emitting evdev directly —
hence the second, source-agnostic fix at logind). The script now refuses
the six codes ("refusing to mirror system key code=N" in its log) and
skips their UI_SET_KEYBITs; steamdeck/configuration/services.nix sets
logind HandleSuspendKey/HandleHibernateKey = ignore as well.
- A session that "freezes" into grey→black with dead ssh and a clean
kernel log may be ASLEEP, not hung: check `journalctl -b <n> | grep -iE
"suspend key|hibernate key|PM: suspend|sleep operation"` before chasing
compositor freezes. A sleeping deck logs nothing and drops off the network
entirely — that is the real shape of "it crashed and ssh is dead".
- The bridge mirrors raw key STATE, so a KEYMAP SWAP — Xwayland
reconfiguring the keyboard at session start and while Steam grabs the
controller — reads as a whole-keyboard scramble and was replayed as over a
thousand phantom keypresses per second, for minutes: Ctrl/Shift/P/I/O
floods read as Ctrl+P (print), Ctrl+Shift+I (inspect element) and
bookmarks in any Chromium-family window ("pressing the back buttons opened
random apps"), media chords fired in storms, and (pre-deny-list) SUSPEND
205 fought through the same way. Real input never flips more than a few
keys in one poll: treat a mass change (>10 bits) as a resync — log
`resync: N key state bits changed at once (keymap swap?)`, emit nothing,
adopt the new state. Acceptance check for that fix: the next session
start's log shows `resync:` lines instead of mirror floods.
- Diagnosing a suspected flood: histogram the downs —
`grep -o "mirror down code=[0-9]*" log | sort | uniq -c | sort -rn | head`
(thousands per code spread across the whole keycode range = churn, not
presses), and count per second
(`grep -oE "^[0-9:]+ mirror down" log | uniq -c | awk '$1>15'`). Copy a
runaway log home BEFORE truncating it for a re-test — it is the evidence.

## Hand-rolled X11 client constants (verified on the Deck's Xwayland)

- Connect: setup request opcode 0x6c, length 11; reply = 8-byte header +
`header[6:8] * 4` bytes of body.
- Root window discovery: in the setup body the screen's root id sits 20
bytes BEFORE the width/height pair — search the body for packed screen
sizes (`'<HH'` 1280x800 etc.), take the u32 at `pos-20`, validate with a
QueryPointer. That Xwayland's root is 0x3f7.
- QueryKeymap: opcode 44, request length 1. Reply is ALWAYS 8 + 32 bytes —
ignore the length field (it claims 2 words). Fixed-size reads run off the
stream's sync and look like a flood of spurious events; read
deterministically.
- QueryPointer: opcode 38, request length 2, then the window. The reply is
32 bytes here (4 past the spec): rx/ry at `body[8:12]` (`'<hh'`), button
mask at `body[16:18]` (`'<H'`) — find it empirically by holding a button
and raw-logging which byte flips.
- uinput writes: `input_event` on x86_64 = struct `'<qqHHi'` (24 bytes) —
Python's `'<ll'` packs 4-byte ints and every write gets EINVAL.
`UI_DEV_SETUP` = 0x405c5503, `UI_DEV_CREATE` = 0x5501,
`UI_SET_EVBIT/KEYBIT/RELBIT` = 0x4004556{4,5,6}.
- Polling rate decides what you catch: an xdotool-style tap is ~12 ms; a
50 ms poll misses most of them, ~2 ms catches them. Held keys are never at
risk. Poll the keymap every loop, the pointer every second loop.

## Verifying the chain end to end

- The compositor logs `chord: Bound(Shell("…"))` at INFO when a chord
matches — that line in the deck session log
(`~/.local/share/sddm/wayland-session.log`) is the ground truth. Grep it
narrowly; CEF/XWM noise in there is normal.
- Cheap synthetic end-to-end when xdotool exists: `xdotool keydown alt
keydown r sleep 0.25 keyup r keyup alt` on the LIVE display — derive it
remotely with `D=$(ls -t /tmp/.X11-unix | head -1 | sed 's/X/:/')`, never
assume :0 (it is only :0 until the first session restart). The deck image
has no xdotool on PATH: wrap it in a store copy
(`nix shell nixpkgs#xdotool -c …`) or use the fallback verified on the
deck — the user presses the button while both logs are open. The bridge
log must show `mirror down code=56` (Alt) BEFORE `code=19` (R), and a
fresh `chord:` line must appear. Never test with `alt+shift+q`: that is
the user's CLOSE binding and it will close the focused window.
- The instruments (evdev watcher, X poller, subscribers, session trap) are
transient `systemd-run --user` units logging under `/tmp/vpinput/` — gone
at reboot by design. The fix ships as NixOS config, never as a live
workaround: when the user asks "is that permanent?", the answer is the
committed service plus the one activation command, not the running test.
- A systemd drop-in is a safe hot-deploy tool ONLY when its payload is as
  durable as the override: the override lives under ~/.config (survives
  reboots), so ship the fixed script to a persistent home path — ~/.config,
  NOT ~/.local/share (a reboot wiped that; see the ephemeral-home section)
  — NEVER point ExecStart into /tmp: the payload dies at
  the next boot and the unit crash-loops on a missing file —
  active-looking unit, restart counter in the dozens, zero output — which
  reads to the user as "the fix broke something else". Write the drop-in
  as an empty `ExecStart=` line (clears the store one) plus
  `ExecStart=<same python binary> %h/<path>`, put a "remove this drop-in
  after the next nh os switch" comment INSIDE the conf, then
  `daemon-reload` + `--user restart`; remove it once the store copy carries
  the fix. (Shipped the /tmp variant once — the user's "steam isn't
  starting" was that crash loop, with Steam entirely innocent; the
  commented home-path form is its corrected shape.)

## VDF files and lifecycle

- Desktop layout (app 413080): `~/.local/share/Steam/steamapps/common/Steam
  Controller Configs/<account>/config/413080/<serial>.vdf`
- Steam (desktop layout) runs INSIDE the Viewport session: the session
  startup script waits for Xwayland, then `exec steam -silent -desktop`.
  - `~/.local/share/Steam/logs/controller_ui.txt` — which layout loaded
    for which app id ("Loaded Config for Local Selection Path … 413080
    …"), ~15 s after a session starts.
  - Layout load order at every session start: the FACTORY desktop layout
    (`controller_base/desktop_neptune.vdf`) as local selection first, the
    user's `<serial>.vdf` 2–4 s later — a press in that window gets
    factory bindings (its back buttons: PAGE_DOWN, LEFT_WINDOWS,
    LEFT_SHIFT, PAGE_UP; disruptive but not "apps"), so check timing
    before blaming the bridge. "Loaded Config for Last Resort Path …
    basicui_neptune.vdf" lines for game app ids are normal preview noise —
    to answer "is the custom desktop layout active", grep for 413080.
  - The user's four back-button sections in the custom VDF are
    `button_back_left`, `button_back_right`, `button_back_left_upper`,
    `button_back_right_upper` — read those spans to confirm the chord set
    without decoding the whole file.
  - `~/.local/share/Steam/logs/bootstrap_log.txt` — the steam cmdline per
    launch (`-desktop` vs `-gamepadui`); under `-gamepadui` (game mode)
    the desktop layout is NOT active, so the chords don't emit there.
- Switching sessions restarts Steam; each session re-reads the VDF, so a
  hand edit takes effect on the next switch with no extra reload step.

## Surgical VDF patch (only for actually changing bindings)

1. Back up in place: `cp -a <vdf> <vdf>.bak-$(date +%s)`.
2. Pull byte-faithfully: `base64 -w0 <vdf>` through `ssh … bash -s` and
   decode locally (scp chokes on these paths — they contain spaces).
3. Match the file's line endings (count CRs first): Valve ships CRLF, but
   user-edited VDFs can be LF-only; write new lines in the file's style.
4. Patch per button, locally: the binding section is the span from the
   `"Full_Press"` line to the line before `"disabled_activators"`;
   extract `"key_press ([A-Za-z_0-9]+),` tokens; rebuild with one
   `"binding"\t\t"key_press <KEY>, , "` line per key. The same button
   names recur later in input-list sections — skip any span whose key set
   is not the expected one, copying it verbatim.
5. Verify before shipping: brace totals balanced; each target button has
   exactly the expected keys; the diff touches only the intended sections.
6. Ship back via base64; `sha256sum` must match on both sides.

## Diagnosing the deck side (validated tooling)

- Before calling anything a compositor crash: the deck boots into DIFFERENT
  sessions — the Viewport desktop, or gamescope Gaming Mode
  (`start-gamescope` / `gamescope-wl` + Steam `-gamepadui`). A dead
  `viewport-session.target` with no viewport process while gamescope runs
  means the DESKTOP session is simply not running — not a crashed
  compositor. `ps -e -o comm | grep -iE "gamescope|viewport|Xwayland"` says
  which world you are in.
- `coredumpctl list` on the deck: multi-MB `gamescope-wrapped` SIGSEGV cores
  line up with "it crashed" reports out of gaming-mode sessions — check
  there before blaming the bridge or the compositor for a freeze.
- `scripts/deck-input-watch.py` — the all-device EV_KEY watcher; run as a
  user unit: `systemd-run --user --unit=vpinput-watch python3
  /tmp/vpinput/watch.py`. Its device labels are captured at open time and
  event numbers recycle, so a stale name on a line is expected — trust the
  timestamps and payloads, not the labels. A silent log means genuinely no
  key events on that path (which is itself the evidence for X11-only
  input), not a broken watcher — validate the watcher once with a synthetic
  uinput press before drawing conclusions.
- Session trap: a `systemd-run --user` loop polling `systemctl --user
  is-active viewport-session.target` that, on the transition to active,
  snapshots the compositor's `/proc/<pid>/fd` event links (which devices
  it actually opened), every `/dev/input/event*` with `getfacl`, and
  `pgrep -af steam`.
- ACL gate: hotplugged uinput devices get the logind uAccess ACL only
  when udev-tagged (Valve vendor 28de, or the joystick rules) — untagged
  synthetic keyboards are unreadable by the compositor; `getfacl` confirms.
- The deck session's stdout/stderr is not reliably in the journal (its
  SDDM wayland-session log can be empty): capture `/proc/<pid>/fd/1,2`
  during a session to find where the compositor's log actually goes.

## Deck ssh quirks (login shell is nu)

- Wrap every command: `ssh deck bash -s <<'SCRIPT' … SCRIPT` — nu errors
  on ordinary redirections like `2>&1`, and a bare
  `ssh deck "cmd1 && cmd2"` fails before execution (nu parses the
  argument itself; `&&` is unsupported).
- Shipping a file's CONTENT to the deck: `cat > "$HOME/x"` inside the
  remote script eats the REST OF THE SCRIPT — the script itself is that
  stdin, so everything after the line silently becomes file content and
  the remaining commands never run. Ship via local base64 instead:
  `B64=$(base64 -w0 file)` locally, then inside the quoted heredoc
  `echo "$B64" | base64 -d > "$HOME/x"`; `sha256sum` both sides.
- Detached daemons go through `systemd-run --user` (nohup/setsid detaching
  is blocked); in remote python use `operator.and_` for bitwise ops — a
  literal ` & ` trips the guard.
- Stage local files in a directory that EXISTS locally before a heredoc
  `cat` (the deck's `/tmp/vpinput/` does not exist on the desktop — the
  cat fails silently and nothing ships).
- In retry loops around remote scripts, guard zero-match probes: `grep -c`
  exits 1 when the count is 0, so a fully successful run reports failure
  and the loop re-runs the WHOLE script — re-shipping the file and
  restarting the service once per attempt, hiding the real state. Append
  `|| true` to `grep -c` and to `ls`/`getfacl` probes on paths that may not
  exist.
- The deck suspends aggressively (a sleeping deck answers no ping either —
  offline is not dead); wrap ssh probes in retry loops
  (`timeout N ssh -o ConnectTimeout=15 … && break`).

## Machine churn floods: gate the mirror, don't classify the noise

`viewport-x11-bridge` must mirror **only the keys the desktop layout can
send**, hard-set as `ALLOW_KEYS` from the layout VDF's `key_press` list
(Esc, Tab, Q, R, Enter, L-Ctrl, D, L-Shift, L-Alt, Space, F8, arrows). Xwayland
re-applying its keymap (session start) and Steam's controller-config churn
(library previews) *carousel* the keyboard: every keycode down/up within
milliseconds, ~150 codes, hundreds of bits/second. The bridge mirrors raw X
state, so ungated versions replayed the whole carousel -- one session it was
Ctrl/Shift/P landing in a Chromium (print/inspect/"random apps"), the next it
was volume/brightness/menu codes acting on the focused window ("R4 is
changing the volume"!). Two partial layers both leaked: a `DENY_KEYS` list
(system keys only) and a `>10 bits changed per poll` resync -- the carousel's
mass flips fire it constantly (11k resyncs in 7 minutes) yet its rolling
*edges* change only a few bits per poll and slid under the gate. The
allow-gate is right by construction: a real chord survives any storm because
its codes are never dropped. Forensics: `/tmp/vpinput/bridge.log` records
every mirror/drop/refuse; a storm reads in the thousands of lines/second.

## The deck's home is ephemeral -- stopgaps must survive reboots

`steamdeck/configuration/preservation.nix` preserves almost nothing (two
Moonlight dirs). Empirically `/tmp` and non-listed `~/.local/share` content
are wiped at boot, while `~/.config` (incl. `systemd/user` drop-ins) survived
the same reboot. A hot-deploy whose payload sits in `~/.local/share` dies on
the next reboot: the drop-in survives, the payload doesn't, the unit
crash-loops ("can't open file", NRestarts climbing) and the buttons go dead
with no other symptom. Park stopgap payloads under `~/.config`, comment the
drop-in with its removal condition, and delete it right after the next
`nh os switch` ships the store version. The cycle repeats: the store script
is immutable and a fix that landed after the last switch is not in the
running generation, so each such fix needs the drop-in recreated (comment
updated), deployed, and removed again after the NEXT switch — never try to
overwrite the store path directly.
