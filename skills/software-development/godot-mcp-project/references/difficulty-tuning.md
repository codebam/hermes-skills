# Tuning a horde-survivor difficulty curve

Do this by measurement, not by feel. A bot probe plus one print per 15 s of game
time tells you more in two minutes than an hour of guessing.

## The kill-rate ceiling decides everything

A single-target weapon firing every `T` seconds kills at most `1/T` bodies per
second, no matter how much damage it does. If the spawn rate exceeds that, the
board grows without bound and the run becomes an unwinnable grind where the
player survives but cannot progress. Damage upgrades do not move this number;
only multi-target does.

So either the spawn curve stays under the ceiling, or the weapon gains:

- **multishot** — N rays per volley, each at a different target; multiplies the
  ceiling by N.
- **pierce** — one ray continues through K extra bodies; multiplies it by how
  many the horde lines up, which is a lot when it is bunched.

What the base weapon starts with depends on whether it aims itself:

- **Auto-aiming** (the gun picks targets): multishot 2 / pierce 1. Two targets
  per volley is what makes the "covering for you" fantasy work.
- **Aimed** (full-auto down the crosshair): multishot 1 / pierce 2. Extra rays
  fan across the same crosshair a couple of degrees apart and mostly duplicate
  each other, while pierce multiplies every shot through a bunched horde — it
  is the only stat that scales an aimed weapon into a crowd.

Changing the weapon's *targeting* is a rebalance, not a feature swap. Removing
auto-aim cuts kills per second hard (the gun can only hit what is under the
crosshair), so the spawn ramp has to come down and the magazine/pierce have to
go up in the same change — otherwise the run is far harder than the one it
replaced, and it will look like the removal broke the balance.

## The levers, in order of how much they change the feel

| Lever | Shape that works | Why |
|---|---|---|
| Spawn rate | `base + k*t + k2*t^2` | linear alone feels flat; the quadratic term is what turns the late run into a wall |
| Enemy speed | ramp, capped **above the player's walk and below their sprint** | crossing walk speed is the real difficulty gate: kiting stops working and sprint becomes the resource |
| Contact damage | `base * (1 + t/T)` | the only lever that makes a crowd *threatening*; see below |
| Health scale | `1 + t/T` | makes kills slower; pairs with pierce or the ceiling drops |
| Elite introduction | none before ~25 s | a 3x-health body against the starting gun is a wall, not a spike |

**Health and speed alone lengthen a run without making it harder.** If the
player's health pool refills (max-HP cards, regen) faster than a crowd can
drain it, the run just gets longer. Contact-damage scaling is what closes that.

## The opening must be a power fantasy

One-shot the basic enemy for the first minute; put the health scale so it only
overtakes the starting damage around 60-75 s, which is long enough for two
cards. Fast early levels (a gem worth 2 XP against a 12-point first card) do
more for the feel than any enemy stat.

## Probe recipe

A scene that instantiates the real main scene, sets `Engine.time_scale = 5.0`,
and each physics frame:

1. if the tree is paused and the choice overlay is visible **and armed**, emit
   the first card id — otherwise the run freezes on the first level-up. Emitting
   before it arms is silently lost: the coroutine has not reached its `await`
   yet, so the signal fires with no listener and the bot then waits forever;
2. otherwise drive the player the way a person would: point the yaw *and* the
   camera pitch at the nearest enemy (pitch must look **down** at a body's
   chest — a level camera shoots over the horde), hold the fire action, and
   walk toward the nearest pickup. A bot that never turns, never fires or never
   pitches down measures a different game — with an aimed weapon, zero kills;
3. print kills / level / health / live count / spawn rate / health scale every
   15 s of game time.

Read the bot against the weapon, not in the abstract:

- **Auto-aiming weapon** → the bot is a **floor** of human performance. It
  never dodges or kites, and it cannot miss, so if it survives a player will.
- **Aimed weapon** → the bot is an **upper bound**. Its aim is instant and
  perfect; a human's is neither. Tune between the bot's run and a bad one, and
  say which bound you measured when reporting numbers.

## A curve that read well

Aimed weapon, perfect-aim bot — so an upper bound on a human run:

```
 t= 30s   kills=  79  level= 6   15 live
 t= 60s   kills= 197  level= 9   32 live
 t=120s   kills= 595  level=14   50 live
 t=180s   kills=1168  level=17  125 live
 t=240s   kills=1901  level=19  240 live (at the cap)
 t=300s   kills=2915  level=21  alive
```

Empty and forgiving for a minute, crowd builds from ~90 s, pinned at the body
cap from ~3.5 min. Cap the live-body count and let difficulty come from stats
past that point — body count is what costs frame time.
