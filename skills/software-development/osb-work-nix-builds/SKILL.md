---
name: osb-work-nix-builds
description: Use when running Nix builds in the osb-work sandbox.
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [nixos, builds, osb-work, opensandbox, caches, monitoring]
    related_skills: [nixos-flake-verify-in-sandbox, declarative-hermes-config]
---

# Nix builds in the osb-work sandbox

## When to Use

- A `/persistent/etc/nixos` change needs a real build, not just evaluation —
  agent builds belong in `osb-work` (the repo's contract), never on the host
  daemon for a changed tree.
- Watching a long closure build (deck/laptop toplevel, home closure) and having
  to tell progress from a quiet log.
- Getting sandbox-built artifacts into the store the machines pull from.
- Not for eval/lint-only checks from the session container — the user-owned
  `nixos-flake-verify-in-sandbox` skill owns that path (it also documents when
  the host-shell fallback makes `osb-work` reachable at all).

## Launch and one-time setup

Real build; `/workspace` is the repo bind mount:

```sh
osb-work exec nix --timeout 7h -- bash -lc 'cd /workspace && time nix build \
  --no-link --print-out-paths ".#nixosConfigurations.<host>.config.system.build.toplevel"'
```

It is a real single-user nix (no daemon) with a private, writable store.

Sandbox lifecycle: `osb-work list` / `osb-work id nix` to check for one;
`osb-work start nix --dir /persistent/etc/nixos --timeout 8h` (re)creates one
bound to the repo at `/workspace`.

Gate expensive builds on the cheap check: chain them in ONE background
command — `nix build --no-link .#checks.x86_64-linux.lint && echo LINT_OK &&
nix build --no-link --print-out-paths …toplevel` — so a lint failure (seconds
once its tools are cached) spares the multi-hour build, and the phase markers
(`LINT_OK`, `DESKTOP_OK`) keep byte-limited log reads meaningful. If the
cache config is missing, append once to the sandbox's `/etc/nix/nix.conf`:

```sh
printf '%s\n' \
  'substituters = https://nyx-cache.chaotic.cx/ https://cache.nixos.org/' \
  'trusted-public-keys = cache.nixos.org-1:<key> nyx-cache.chaotic.cx:<key>' \
  'experimental-features = nix-command flakes' >> /etc/nix/nix.conf
nix show-config | grep -E 'substituters|experimental'
```

Key values are the same public keys the repo's host configs already trust
(`modules/system/nix.nix`); public cache keys are not secrets. List the
builder's own cache there too when the machines pull from it (FQDN + key in
that same file, e.g. the desktop's `:5000`) — flake inputs and paths then
land from the builder instead of the open internet. Single-user nix reads
the file immediately — no restart. Prove substitution works by realizing
one known cached derivation and watching it finish in seconds.

Set build parallelism in the same file: `cores = 16` and `max-jobs = auto`.
A `cores` of 0 (or unset) pins `NIX_BUILD_CORES=1` and every build runs serial —
the difference between minutes and hours on a big closure, so fix it before
accepting a slow ETA.

## Store model (the thing that confuses every result)

- The sandbox store is isolated from the host store and from the machines:
  nothing transfers implicitly. The deck/laptop pull only from the host store
  (nix-serve `nixos-desktop:5000`). Before promising a fast switch "because
  it's built", check the paths exist in the store that serves the target host.
- The sandbox and host run on the same cores, unthrottled — a host build is not
  faster per derivation; the reason to get artifacts onto the host is
  deployability, not throughput. Measure before accepting "build outside the
  container" as a speedup (test in references/).
- Moving results out is explicit and TRUST-GATED: `nix-store --export` inside
  the sandbox to a file under the shared workspace, but the import side must run
  as a trusted user — a plain-user `nix-store --import` on this host is refused
  for unsigned sandbox paths ("lacks a signature by a trusted key"). Working
  routes: import on the TARGET machine as root inside its elevated deploy chain,
  or elevate on the host itself. Full transfer + remote-switch recipe —
  including the delta re-ship that repairs a failed activation without moving
  the full closure again — in `references/osb-work-builds.md`.

## Targeted builds: verify the changed derivations, not the closure

Building the whole home/system closure to check a wrapper or script edit is
hours of unrelated rust/python/firefox compiles. Build only what the change
touches:

- Any build/eval chain materializes the graph's `.drv` files into the store
  (`/nix/store/*-<name>*.drv`) — mine them for the changed pieces and
  `nix-store --realise <drv>`: it builds exactly that output and prints its
  path, which you then read (generated wrapper scripts, configs).
- `nix build <drv>` only "builds" the .drv file itself (already a store
  file); `nix build <output-path>` fails with "no substituter can build it"
  (no deriver registered). `nix-store --realise` is the form that works.
- `nix eval --json` on an attr set (e.g. `…home.packages`) lists output
  paths for choosing targets.
- A home-manager `systemd.user.services.<name>` has no `.unit` attribute,
  and there is no `systemd.user.units` set to reach for:
  `nix eval …systemd.user.services.<name> --apply builtins.attrNames`
  returns `[ Install Service Unit ]`, and that eval IS the schema check —
  a bad option name fails it. Verify the rendered unit through the real
  toplevel build instead of hunting for a unit-file derivation.
- Testing a generated script against host-only resources (e.g. the real
  `/run/secrets`) needs its EXACT text out of the sandbox: reading it through
  the exec stream drops newlines (an 18-line script arrives as 3 and fails to
  source), so pipe `base64 /nix/store/…-<name>` out and `base64 -d` on the
  host, then `bash -n` the file before running it.
- Start a full closure only when the task needs it or for deliberate
  switch-warmup, and state its scope and rough duration when you start it —
  a casual "belt-and-braces" closure runs for hours and competes with the
  human's machine.

The realisation recipe and the stop-a-build loop are in
`references/osb-work-builds.md`.

## Monitoring long builds

- The wrapper log is NOT a liveness signal: it can freeze for tens of minutes
  while compiles continue, so a heartbeat's "no new output" means nothing.
  Probe store state instead — lock files, build-scratch growth, output
  existence, `nix build --dry-run` remaining count.
- One-time setup and launch run through `osb-work exec nix`; long builds run as
  a background process whose wrapper log lands at
  `~/.hermes/cache/scratch/hermes_bg_proc_<session_id>.log` — read it for
  history, never for liveness.
- The sandbox shell is UTC, the host is America/New_York — convert before
  comparing timestamps across the two.

Concrete probe recipes (lock semantics, scratch-dir sampling, log parsing
pitfalls, throttle test, image command quirks, chaotic/nyx leaf fixes) are in
`references/osb-work-builds.md`.

## Troubleshooting

- Sandbox fails to start after heavy store churn: check for stale podman
  extraction tempdirs under the user's containers-storage overlay whose UID
  falls outside the mapped range, rename the `tempdirs` dir aside
  same-filesystem (a cross-subvolume move silently degrades to a huge copy) and
  let podman recreate it. `podman unshare rm` and `run0` are dead ends
  non-interactively.
- Builds dying with signal 9 (`rustc was terminated by a deadly signal`, a bare
  `Killed`, or an eval reported "FAILED" with no error) are usually the
  container memory cap, not the tree: check `cat /sys/fs/cgroup/memory.max`
  inside (default 2 GiB) and raise it live from the host with
  `podman update --memory 16g sandbox-<uuid>`. The raise lasts until the
  container is recreated.
- A killed wrapper/client does not kill the work inside the container: the
  orphan keeps store locks and the next build blocks on "waiting for lock"
  indefinitely — and a client-side kill (the background-process wrapper, the
  `osb-work exec` client) stops nothing at all inside. Stop builds from
  inside: census `/proc/[0-9]*/cmdline` (no `ps` in the image), `kill -KILL`
  the nix process and its builders, then re-scan — TERM alone may leave the
  build alive, and a long-lived sandbox can hold chains from EARLIER
  sessions, so enumerate ALL matches before reporting "stopped" (store
  counts still inching up after the kill are the tell). Stop-loop recipe in
  `references/osb-work-builds.md`.
- `nix build` on a `system.build.*` attribute that is a STRING (lanzaboote's
  `installBootLoader` = `"…/lzbt/bin/lzbt"`) fails with "not the right
  placeholder for this derivation output" — a new-CLI string-goal limitation,
  not a tree fault (`nix eval --raw` prints it; `nixos-rebuild` consumes it
  fine). Do not report it as a tree failure; check the real consumer instead.
- A remote `nixos-rebuild switch` that dies at an activation step (status 4)
  can leave the target half-switched — new toplevel already at
  `/run/current-system`, one failed unit, `degraded`. That is recoverable in
  place: guard the failing step in the config, rebuild, delta re-ship, re-run
  the same elevated chain — recipe and the activation-guard class in
  `references/osb-work-builds.md`.
- `nix build .#checks.x86_64-linux.lint` failing with exit 123 and
  `./<path>: not formatted` is nixfmt drift, and it may be PRE-EXISTING in a
  file the change never touched — reproduce with `nix fmt`, read that file's
  diff, and when the drift blocks the gate, land the format fix as its own
  commit (the one case where unrelated formatting is fixed rather than
  reverted; check `git log -S` / `git show HEAD:<file>` before blaming the
  change).

## Reporting

Build and report; activation is the human's call. Say what was built or
probed, and state observation times on live-state claims — the user audits
present-tense claims against current state.

Committing is independent of a running build: a flake build snapshots the
source at evaluation time, so a signed commit landed mid-build neither
disturbs the chain nor changes its result (a later step in the same chain
re-snapshots the now-clean tree — same content). When the human asks to
commit while a long build is still going, commit the verified state and let
the build finish.

When the user directs an actual deployment, prepare everything so activation
costs the human exactly ONE privileged action (their password at one prompt):
stage all artifacts first as the normal user, then fold every root-needing step
into a single elevated script. Never split elevation across multiple prompts.
