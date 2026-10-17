# The Viewport control socket — messages, typing, trust

## Synthetic-input family

| type | fields | notes |
|---|---|---|
| `input.pointer` | x, y | absolute move to (x, y) |
| `input.button` | button, pressed | button = evdev code as a NUMBER (272 left, 273 right, 274 middle) |
| `input.key` | keycode, pressed | CLI flag is `--keycode`; `osk.key` is the keysym message. Confirm flag names in `msg.rs` before scripting |
| `input.scroll` | dx, dy | notches; positive = up / right; discrete wheel events are 120 v120, axis units 15 px |

All of the input family are `acts_while_locked` — accepted while the session
is locked. Positive-vs-negative and unit conventions are pinned by tests in
`crates/viewport-ipc/src/request.rs`; read them before assuming a sign.

## Adding a new message (checklist)

When adding a message type: `crates/viewport-ipc` struct + `is_known_type`;
apply/dispatch path (+ `acts_while_locked` if it is input); `msg.rs` CLI
table and value typing; `docs/ipc.md`; CHANGELOG; tests both sides
(`request.rs` round-trip, `msg.rs` CLI typing).

## The CLI typing table (`crates/viewport/src/msg.rs`)

The CLI decides whether a flag value leaves as string or number by NAME
(global and per-message name lists). A numeric field whose name collides
with another message's string field reproduces the historical button bug
(`--button 272` sent as the string `"272"`, refused). When a value is
refused as the wrong type, inspect the typing lists before doubting the
compositor — and when adding a message, test the flag in the type the
script will send.

## Trust

### Stale-build refusal after an unattended rebuild

Trust is exact executable-path equality (peer's canonicalized
`/proc/<pid>/exe` vs the compositor's `current_exe()`, captured at startup).
So when a system rebuild swaps the store path behind
`/run/current-system/sw/bin/viewport` while the compositor keeps running,
every privileged `viewport msg` from PATH is refused with `ipc: this client
is not allowed to send that request` although nothing is wrong.

Diagnosis: `readlink /proc/<compositor-pid>/exe` against
`readlink -f /run/current-system/sw/bin/viewport` — different `/nix/store`
hashes mean the refusal is the rebuild, not a real trust failure. Workaround:
run `msg` from the compositor's own store path (the running build trusts
itself); a compositor restart is the only lasting reset (see the SKILL note
about the Hermes desktop session dying with it).

Two causes, one symptom: a store-path MISMATCH is the rebuild; if the running
binary's own path was garbage-collected, `current_exe()` no longer
canonicalizes and NO client is trusted at all. Untrusted clients still pass
the read-only queries (`view.query`, `clipboard.query`, `notification.list`)
— everything else, `view.capture` included, needs trust.
- A refused privileged request is rejected before it touches the session,
  so reproducing with one is safe.
- Never point a harness at the user's live session: delete
  `VIEWPORT_SOCKET` from the child env and start your own throwaway
  instance. (A refusal that points at the live session's socket is the
  feature working.)
- Discovery order is `$VIEWPORT_SOCKET` first, then the runtime dir.
- `viewport` without the `msg` subcommand starts a nested compositor —
  always `viewport msg …` in scripts.
