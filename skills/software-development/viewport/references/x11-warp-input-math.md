# X11 warp-mode input math (game ↔ Xwayland ↔ compositor)

Distilled from the SDL2 and Xwayland sources (raw.githubusercontent.com
libsdl-org/SDL `SDL_mouse.c` / `SDL_x11mouse.c`; xserver `hw/xwayland/*`,
`dix/events.c`, `mi/mipointer.c`). Use this before modelling what an X11
game "sees" — the consumer's arithmetic is exactly these formulas and
nothing else.

## What a warp-mode game computes (SDL2 fallback)

`SDL_PrivateSendMouseMotion`, when `mouse->relative_mode_warp`:

- The window's recenter target is `(window_w/2, window_h/2)` — integer
  division, so anchor coordinates are ints by construction.
- `xrel = event.x - mouse->last_x` where `last_x` is the PREVIOUS EVENT's
  position — consecutive-event differences, NOT differences against the
  warp target. An accumulator that sums `event − warp anchor` double-counts
  earlier movement and fabricates a drift vector.
- An event at EXACTLY the center resets `last_x` to the center and is
  dropped (unless `SDL_HINT_MOUSE_RELATIVE_WARP_MOTION`). The game's own
  warp echo is discarded ONLY at exact equality — a warp echo one pixel off
  is consumed as real motion of the entire previous drag. Integer sprite
  truncation anywhere upstream (see below) makes this the sharpest
  off-by-one in the whole path.
- Every non-center event triggers a warp back to center — per EVENT, not
  per frame. The event stream between warps is what the camera integrates.

## SDL's X11 warp hack (why the mirror churns per shot)

`WarpMouseInternal`: on Xwayland, with the cursor visible, SDL hides the
cursor, warps, then re-shows it (`"XWayland will only warp the cursor if it
is hidden"`). Every warp therefore flips cursor visibility — the trigger
Xwayland reacts to with lock/confine mirror teardown and rebuild. A harness
that does not flip visibility per warp has not played the game's dance.

## Xwayland's warp emulator and constraint mirrors

- The emulator keeps no stored position: `set_fake_pos` emits
  `zwp_locked_pointer_v1.set_cursor_position_hint(int surface-local)` plus
  `wl_surface.commit` on every warp AND every relative motion
  (`xwayland-input.c`). The hint stream IS the game's sprite position — a
  per-frame ground truth in surface-local coordinates.
- The mirror (lock/confine) tears down and rebuilds without the client's
  grab ending: cursor-visibility changes, a deferred-show timer
  (`DELAYED_X_CURSOR_TIMEOUT`, 5 ms), a confine→lock swap when the cursor is
  hidden (destroy confine + create lock in the same millisecond), an
  out-of-bounds motion predicate, and window unrealize all do it.
- While the mirror is DOWN, the next compositor-sent absolute position is
  re-imported as the game's sprite anchor (`dispatch_absolute_motion`:
  drawable origin + `wl_fixed_to_int`, floored). Any distance between the
  compositor's cursor and the game's recenter anchor at that instant is
  handed to the game as aim. Keeping the compositor cursor pinned to the
  last hint across constraint churn is what makes the import harmless.
- The X sprite accumulates relative deltas in doubles but `trunc()`s to
  move and drops the float remainder whenever confinement clamps the
  coordinate (`mi/mipointer.c`) — subpixel loss per event whose sign
  follows the movement direction.
- The hint is surface-local; the X window's content origin and a smithay
  window's `geometry().loc` disagree by exactly the decoration margin
  (e.g. `_GTK_FRAME_EXTENTS`); anchoring in the wrong frame shows up as a
  constant right+down offset of that margin.

## Measurement rules that follow

- Expected "what the hand did" comes from client-side position snapshots
  (XQueryPointer both ends of an injection) — injection coordinates live in
  compositor-global frames and cannot define expectations.
- The warp echo of the game's own recenter contributes exactly zero to the
  consumed delta and counts as one motion event at the target; anything
  else at the target is a phantom the game credits once.
- Compare per-event traces across pre-fix and fixed binaries: identical
  event lines mean the harness never engaged the emulator/mirror path.
