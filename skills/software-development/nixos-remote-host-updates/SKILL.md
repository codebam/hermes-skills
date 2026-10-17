---
name: nixos-remote-host-updates
description: "Use when updating a NixOS host via another host's cache."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [nixos, deployment, binary-cache, substituters, tailnet, steamdeck]
    related_skills: [nixos-flake-verify-in-sandbox, tailscale-serve-funnel, viewport]
---

# Updating another NixOS host through a builder's binary cache

## When to Use

- Updating a second NixOS machine (Steam Deck, laptop) from this host when
  the target must NOT compile: the desktop is the builder and serves its
  store, the target substitutes.
- Any "the rebuild started compiling everything" or "the cache looks empty"
  report on a host that is supposed to substitute.
- Handing the user a script or one-liner that applies a system update on
  another machine.

`nixos-flake-verify-in-sandbox` covers checking flake edits when there is no
Nix daemon at all; this skill covers getting an already-BUILT system onto a
second host.

## The model

`/persistent/etc/nixos` gives the other hosts `extra-substituters =
http://<desktop>:5000` (nix-serve over the tailnet) plus the matching
`extra-trusted-public-keys`, and the Deck lists the desktop in
`buildMachines`. An update is: builder builds → cache serves → target
substitutes → target activates. Nothing on the target compiles.

## Step 1 — make the names nix can resolve

Nix's resolver does NOT apply the MagicDNS search domain from `resolv.conf`,
though `curl` and `getent` do. A bare tailnet name therefore resolves for
shell tools and TIMES OUT (5s) for nix; `.local` is mDNS and only answers on
the LAN. Use the tailnet FQDN (`<node>.tail7d7a2.ts.net`) in both
`extra-substituters` and `buildMachines.hostName`.

Isolate resolution on the target with one command:

```sh
nix path-info --store http://<fqdn>:5000 /nix/store/<a-path-the-cache-has>
```

Compare short name, FQDN, and tailnet IP. If only the short name fails, it is
resolution and nothing else.

Why this matters more than it looks: `fallback = true` drops an unreachable
substituter SILENTLY. The rebuild then plans to build the whole system
locally (1192 derivations on the Deck) with no error naming the cache — it
reads exactly like a cache with nothing in it.

## Step 2 — build on the builder, from a CLEAN tree at the target's revision

- Work from a worktree checked out at the exact revision the target will
  pull. A build from a dirty tree yields a DIFFERENT system (different
  inputs) that the target can never substitute — and the mistake is
  invisible until the target starts compiling.
- "The target's revision" is the target's own checkout: the Deck keeps a
  codebam-owned git clone at `/persistent/etc/nixos` (remote = GitHub).
  Sync is builder pushes, target `git pull`s; check out the worktree at the
  commit that pull lands on (compare `git rev-parse HEAD` on both sides).
- `git worktree prune` before `git worktree add <dir>` when the directory
  was deleted by hand — otherwise the add fails "missing but already
  registered", the paired `cd` fails with it, and the next command runs
  from the PREVIOUS cwd (the dirty tree, the exact mismatch this step
exists to prevent). Chain worktree + build with `&&` or `set -e`; a build
  that started from the wrong directory looks like success until the
  target compiles.
- `nixos-rebuild build --flake <worktree>#<host>` produces
  `/nix/store/<hash>-nixos-system-<host>-<version>`; that path is what gets
  shipped. Expect many minutes even mostly cached, and run it backgrounded
  with a completion notify — piping through `| tail` buffers everything, so
  a quiet log is not a stall.

## Step 3 — check the target's own eval matches what was built

On the target:

```sh
nix eval --raw .#nixosConfigurations.<host>.config.system.build.toplevel
```

It must equal the builder's path. A mismatch means the two sides disagree on
a revision — fix that before transferring anything.

## Step 4 — fetch to the target, CDN first

`--option substituters` is IGNORED for an untrusted user ("untrusted
substituter"), but `nix copy --from <uri>` works as that user. Pass the FQDN
explicitly so the fetch does not depend on the name nix cannot resolve.

Measure before transferring:

```sh
nix path-info -r --store http://<fqdn>:5000 <toplevel> > /tmp/closure.txt
while read p; do [ -e "$p" ] || echo "$p"; done < /tmp/closure.txt > /tmp/missing.txt
```

Then split the fetch. Whatever `cache.nixos.org` has comes down the CDN in
minutes; only the custom/overridden paths (the flake's own packages,
`nixpkgs.nix` overrides, home-manager JSONs) need the builder's uplink, which
is usually the slow part — a home WAN link at roughly 1 MB/s.

```sh
xargs -a /tmp/cdn-avail.txt nix copy --from https://cache.nixos.org
nix copy --from http://<fqdn>:5000 <toplevel>
```

**`nix path-info --store <cache> --json <paths>` returns an entry for EVERY
requested path, with `"valid": false` for the ones the cache does not have.**
Filter on `valid`; without it you will report "the CDN has all of them" when
it has a fraction.

On Lix 2.95 (what these hosts run) the JSON is an ARRAY of objects with
`.path`/`.valid` — NOT a map keyed by store path, so `jq '.[$p].valid'`
misclassifies every path without erroring. Classify with
`.[] | select(.valid == true) | .path` and diff that set against the
requested one; treat any path the tool did not confirm as cache-missing
(the safe direction routes it to the builder's cache, which holds the
whole closure). Prove the instrument first: query one path the cache MUST
have and require a positive answer before trusting any zero.

## Step 5 — activate (the human's step)

`nixos-rebuild switch --flake .#<host> --elevate=run0` — or, the house form
these hosts print in their README, `nh os switch` run from the repo root.
Elevation is polkit-gated, so a remote shell cannot complete it — hand it
to the user at the seat. On the Deck, root login over SSH is denied and
`run0` there wants an interactive prompt.

## Verify no compilation happened

```sh
nixos-rebuild build --flake .#<host> --max-jobs 0 --builders ""
```

`--max-jobs 0` makes a local compile impossible. Exit 0 means every path was
present or substitutable — that is the proof the target never built, and it is
the check to report. Also confirm the corrected name reached the generated
config, so the NEXT update needs none of this:

```sh
grep extra-substituters ./result/etc/nix/nix.conf
```

## Believe a measurement only after checking the instrument

The numbers here decide what gets transferred, so a wrong one is expensive —
and a broken instrument's output is indistinguishable from a true negative:

- `nix copy` has NO `--dry-run`. A flag it rejects writes to stderr; grepping
  its output for copied paths then counts 0 lines and reads as "nothing to
  copy". Check the exit status before believing a zero.
- Empty output is not evidence. Confirm the tool exists (`command -v <tool>`)
  before concluding anything from silence — an absent binary with stderr
  suppressed looks exactly like "none found".
- Query a control input that must come back non-zero alongside the suspect
  one; if the control is also zero, the instrument is broken, not the subject.

## Target-host traps (Steam Deck)

- `/home` sits on the root subvolume, which is wiped fresh every boot, so a
  tarball or script scp'd to `~` is GONE after a reboot (the store under
  `/nix` survives). `/persistent/etc/nixos` is codebam-owned (the repo
  checkout); do not assume `/persistent` as a whole is root-owned. Re-copy
  anything staged in `$HOME`, or have the user run it before rebooting.
- The login shell is nushell: wrap anything shell-shaped in `bash -lc '...'`
  or it dies with a nu parse error.
- Read the banners before theorising: `unable to download .../nix-cache-info:
  Resolving timed out` and `Could not resolve hostname <x>.local` are the
  Step 1 fault, not a network outage.

## Reporting

The user wants a RUNNABLE script on the target, not a list of commands to
paste. Say what you built, the exact store path, what the target was missing,
and that `--max-jobs 0` exited 0. Never claim the target "is updated" — the
switch is the user's; report only the state you verified.

When the ask is permanence ("does this survive a reboot?"): the deliverable
is the config change + build + the ONE activation command on the target,
not the working live workaround. Transient `systemd-run --user` test units
die at reboot and `$HOME` is wiped — say plainly what disappears and what
the switch makes permanent.
