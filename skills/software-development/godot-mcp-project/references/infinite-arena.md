# Streaming an unbounded playfield

For a survivors-like or endless run, a walled box is the wrong shape: a fixed
perimeter turns a horde into a queue at the walls and caps how far the player
can run. Two layers make the world unbounded without floor-chunk seams.

## Layer 1 — one floor slab that follows the player

- A single large box (360 m was plenty at 80 m of fog reach) with its
top face as the ground, recentred on the player every `FLOOR_SNAP` (12 m)
using `snappedf(player.x, snap)`.
- The player is always near the centre, so they can never reach the edge; the
collision body is one shape instead of one per tile.
- Keep the grid shader in **world space** (`MODEL_MATRIX * VERTEX`). Snapping the
mesh then never appears to slide, and no seam exists to see.
- Static bodies can be repositioned with `position =` between frames; that is
cheaper than rebuilding collision.

## Layer 2 — deterministic prop chunks

- Props live in `CHUNK_SIZE` squares (24 m) keyed by `Vector2i` coordinates;
keep a 5x5 ring around the player (`VIEW_RADIUS = 2`), `queue_free` the rest.
- Seed each chunk from its coordinates alone:
`(x * 73856093) ^ (y * 19349663)`. **Not `hash()`** — it must give the same
world in every process, and `hash()` makes no such promise across runs. With a
stable seed the layout is a pure function of position: walk away, come back,
same rocks.
- **Keep-out the player.** Skip any prop within ~7 m of the player's position
at chunk-load time. A pillar materialising on top of the player is the one way
streaming can trap them, and it only happens for the chunk they are standing in.
- Split props into collidable (pillars) and decorative (emissive crystals, no
collision). Decoration gives landmarks without giving the horde more geometry
to jam against.

## What removing the walls obliges you to add

- **Spawner clamp goes away.** Spawn on a ring around the player; there is no
bounds to clamp to.
- **Distance culling, or the tail grows forever.** Recycle enemies past ~55 m
and drop pickups past ~70 m. Without this a player who sprints drags every
body and every gem of the run behind them, and the per-frame cost with it.
- **Fog must swallow the floor edge.** No wall marks where the world stops, so
raise fog density until the slab's far edge is gone (0.009 at 360 m worked).
- **Pickup radius has to grow.** Kills land 10-20 m out and the ground behind
you is invisible in first person, so a tight magnet means most kills pay
nothing. Base magnet around 8 m, with an upgrade to extend it.

## Verification

Assert streaming in the smoke scene, not by eye: chunk count equals
`(2*VIEW_RADIUS+1)^2`, teleport the player ~200 m, assert the set of chunk names
changed and the count held, teleport back and assert the original set returned.
That catches both a dead streamer and a non-deterministic seed.
