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
- Commits in this repo are GPG-signed. A `gpg failed to sign the data: Bad
  PIN` failure writes no commit object, so the tree is untouched — ask the
  user to unlock the key and rerun the same commit command; never switch
  signing off to get past it.
- `nixos-rebuild build --flake <worktree>#<host>` produces
  `/nix/store/<hash>-nixos-system-<host>-<version>`; that path is what gets
  shipped. Expect many minutes even mostly cached, and run it backgrounded
  with a completion notify — piping through `| tail` buffers everything, so
  a quiet log is not a stall.
- When triggering a long build on a remote builder whose login shell is
  nushell (e.g. `nixos-server`), pipe the setup script via `ssh <builder>
  'bash -s'` (avoids nushell parsing `&&` / redirections) and launch the
  build in a `systemd-run --user` transient unit with `--out-link
  /tmp/<host>-cache` and `StandardOutput`/`StandardError=append:/tmp/<unit>.log`
  so the build survives tool timeouts and stays GC-rooted for `nix-serve`.
- Evaluate before building: `nix eval --raw
  .#nixosConfigurations.<host>.config.system.build.toplevel` from the
  worktree takes ~30 s and fails loudly on a revision that does not
  evaluate (a removed option, an attribute that moved into a scope). A lock
  bump that cannot evaluate wastes the whole build, and the fix must be
  committed and pushed before the target can pull the same revision — the
  migration procedures are in `nixos-flake-maintenance`.
- When one derivation is known-broken, `nix build --keep-going
  .#nixosConfigurations.<host>.config.system.build.toplevel` builds and
  caches everything that does not depend on it, so the fixed build
  afterwards only fills the gap. Use it instead of letting one package
  block hours of otherwise-cachable work.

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

Then split the fetch. Whatever `cache.nixos.org` has comes down the CDN;
only the custom/overridden paths (the flake's own packages, `nixpkgs.nix`
overrides, home-manager JSONs) need the builder's cache. That leg is usually
the slow one, but do not assume the builder's WAN is the ceiling: on a
tailnet the two hosts normally connect directly over the LAN (`tailscale
ping <host>` shows the `192.168.x.y:41641` peer), and the target's Wi-Fi link
then sets the rate — measure it with the checks under "Believe a
measurement" before tuning anything.

```sh
xargs -a /tmp/cdn-avail.txt -n 20 nix copy --from https://cache.nixos.org
nix copy --from http://<fqdn>:5000 <toplevel>
```

Classify in batches, not one call: a real closure is thousands of paths
(3058 missing on one Deck update), and
`xargs -a /tmp/missing.txt -n 50 nix path-info --json --store
https://cache.nixos.org` keeps each invocation under ARG_MAX. The second
`nix copy` then fetches only what the first did not cover.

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
Polkit allows passwordless `wheel` elevation (including `run0` over SSH), but
system activation remains reserved for the human per repo `AGENTS.md` — build,
push, and hand over the exact switch command.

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
- Know which side is slow before settling in to wait. Time a raw stream to
  the target (`dd if=/dev/zero bs=1M count=200 | ssh <host> 'cat > /dev/null'`)
  and read its link (`nmcli -f IN-USE,SSID,CHAN,FREQ,RATE,SIGNAL device wifi
  list`). A target on 5 GHz at 45% signal / 65 Mbit/s moved 1.4 MB/s for both
  ssh and `nix copy` — the CDN was never the bottleneck, and walking the
  target one room closer took the same copy to 11 MB/s. "The cache is slow"
  is a hypothesis until the link is measured; the fix may be the user's to
  make (proximity, Ethernet, power), so say so instead of re-tuning nix.
- Estimate the wait in bytes, not path counts: `nix path-info -S -r --store
  http://<fqdn>:5000 <toplevel>` gives the closure size, summing `narSize`
  over the still-missing set gives what is left, and sampling
  `df -B1 --output=used /nix` over 30 s gives the real rate. `nix copy`
  prints nothing per path when stdout is not a terminal.

## Target-host traps (Steam Deck)

- ssh FROM this desktop can die before connecting with `Bad owner or
  permissions on /nix/store/<hash>-systemd-*/lib/systemd/ssh_config.d/
  20-systemd-ssh-proxy.conf` — the store path is owned by `nobody:nogroup`,
  so ssh's config-permission check fails. Pass `-F /dev/null` to ssh, and
  `GIT_SSH_COMMAND='ssh -F /dev/null'` to any git pull/fetch that talks to
  GitHub from this host.
- `/home` sits on the root subvolume, which is wiped fresh every boot, so a
  tarball or script scp'd to `~` is GONE after a reboot (the store under
  `/nix` survives). `/persistent/etc/nixos` is codebam-owned (the repo
  checkout); do not assume `/persistent` as a whole is root-owned. Re-copy
  anything staged in `$HOME`, or have the user run it before rebooting.
- The login shell is nushell, so the remote command string is parsed by nu
  BEFORE bash sees it: `&&`, `2>&1` and redirections outside the bash
  quoting die with a nu parse error. One-liners fit in `bash -c '...'`; for
  anything longer, write the script locally, `scp` it to `/tmp`, and run
  `ssh <host> 'bash /tmp/x.sh'`. Nested quoting through nu is where the time
  goes, and a script that runs verbatim is also the evidence you can re-run
  when a measurement looks wrong.
- Read the banners before theorising: `unable to download .../nix-cache-info:
  Resolving timed out` and `Could not resolve hostname <x>.local` are the
  Step 1 fault, not a network outage.
- The Deck suspends on its own, and a suspend silently ends a long transfer
  (`tailscale status` then shows `offline, last seen ...` and ssh times
  out). Check `/sys/class/power_supply/BAT*/status` and `A*/online` before
  starting the copy and plug it in; `Not charging` at ~80% with
  `AC online=1` is Valve's charge limit, not a fault.

## Reporting

The user wants a RUNNABLE script on the target, not a list of commands to
paste. Say what you built, the exact store path, what the target was missing,
and that `--max-jobs 0` exited 0. Never claim the target "is updated" — the
switch is the user's; report only the state you verified.

A direct question mid-run ("what is the hold up?") gets the verified failing
check and its one-line cause in the first sentence — the option, package or
cache that blocks — then what you are doing about it. Investigation
narration is not an answer; answer from the evidence you already have and
keep working.

When the ask is permanence ("does this survive a reboot?"): the deliverable
is the config change + build + the ONE activation command on the target,
not the working live workaround. Transient `systemd-run --user` test units
die at reboot and `$HOME` is wiped — say plainly what disappears and what
the switch makes permanent.
