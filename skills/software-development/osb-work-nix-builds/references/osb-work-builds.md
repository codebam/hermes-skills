# osb-work `nix` sandbox: probe recipes and depth

Depth for `osb-work-nix-builds` (SKILL.md covers launch, setup, and rules).

## Reading progress from store state (ground truth)

- **In flight**: `ls -lt /nix/store/*.lock` — one lock per building derivation,
  removed on success; newest mtimes = the current frontier. Locks left behind
  by a SIGKILLed build linger forever: an old-mtime lock beside a completed
  output is stale, not in-progress.
- **Live writes**: `ls -lt /nix/var/nix/builds/` — `nix-<pid>-<hash>` scratch
  dirs (this is where builds work, not under `/tmp`). Sample total size with
  `du -s` twice ~15 s apart; growth = progress.
- **Done**: `ls -d /nix/store/*-<pkg>-<ver>` hits that are not `.drv`/`.lock`
  (e.g. check the exact big items: firefox, AppImages, mesa variants).
- **Remaining count**: `nix build --dry-run ...` prints "these N derivations
  will be built"; compare N with the launch-time count for true progress. Safe
  to run while the build is going.
- **Host process view**: the container's compilers are ordinary host
  processes — `ps -eo etimes,pcpu,comm` (keep to `comm`; `args` on
  conmon/podman lines floods the output beyond capture).

## Wrapper-log parsing pitfalls

- The log is `\r`-separated progress output: one physical line can hold the
  whole build. Run `tr '\r' '\n' < log` before grepping — and still never
  read it with a line-based `tail`: the `these N derivations will be built:`
  drv list is ONE real line that can exceed half a megabyte, so a plain
  `tail -N` can flood the context in a single read. Read byte-limited
  (`tail -c 300`) or grep-filtered (`grep -o "building '[^']*'"`).
- Count occurrences with `grep -o ... | wc -l`; `grep -c` counts lines and will
  report `1` for a whole build's worth of `building '...'` updates.
- A frozen log while `du` on the builds dir grows = buffering, not a stall;
  never restart a build for a quiet log alone.

## CPU-throttle test (measure, don't read cgroup files)

A single cgroup read misleads (`cpu.max = "100000 100000"` is not the effective
build limit). Fixed workload plus a `/sys/fs/cgroup/cpu.stat` delta:

```sh
grep usage_usec /sys/fs/cgroup/cpu.stat
for i in 1 2 3 4 5 6 7 8; do yes > /dev/null & done
sleep 5; kill %1 %2 %3 %4 %5 %6 %7 %8
grep usage_usec /sys/fs/cgroup/cpu.stat
```

usage_usec delta / 5 s ≈ usable cores; `nr_throttled` / `throttled_usec` are the
direct throttle counters.

## The memory cap (the silent build killer)

Unlike `cpu.max`, `memory.max` in this container is a real hard cap and it
defaults to 2 GiB — enough to SIGKILL rustc/cargo and big evals with confusing
symptoms (`rustc was terminated by a deadly signal`, bare `Killed`, an eval
reported "FAILED" with no error at all). Check it first for any signal-9 death:

```sh
cat /sys/fs/cgroup/memory.max        # 2147483648 = still at the default
```

Raise it live from the HOST (podman is not available inside):

```sh
podman ps --format '{{.Names}}'      # sandbox-<uuid>
podman update --memory 16g sandbox-<uuid>   # add --cpus <n> in the same update for an explicit CPU quota
```

Re-read the cgroup file inside to confirm. The raise lasts for the container's
lifetime — a recreated sandbox is back at 2 GiB, so re-check when the old
symptoms return.

## Orphaned builds after a killed wrapper

Killing the tracked wrapper — or the `osb-work exec` client — does NOT stop
what it launched inside: the build keeps running, keeps store locks, and the
next build blocks on "waiting for lock" indefinitely. Stop it from inside —
census /proc (no `ps` in the image):

```sh
for p in /proc/[0-9]*; do
  c=$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null) || continue
  case "$c" in *nix*) echo "${p#/proc/} $c";; esac
done
```

Match candidates to `/nix/var/nix/builds/nix-<pid>-…` scratch dirs, then
`kill -9` the top pid and sweep its children; the blocked build proceeds as
soon as the lock frees.

Stopping a build you started (or a leftover from an earlier session) — the
full loop:

- Census with SINGLE-ARGUMENT patterns (`home.path`, `system.build.toplevel`,
  `checks.x86_64-linux.lint`) — `tr '\0' ' '` keeps args space-separated, but
  a plain `$(cat …)` DROPS the NULs and concatenates the args ("nix build"
  can never match that way; "system.build.toplevel" still can).
- Exclude your own script from the census AND the kill list: skip `$$` and
  `$PPID`, and any cmdline carrying a marker from your script (e.g. its
  `kill -KILL` line) — the census otherwise matches and kills itself. NUL
  warnings on stderr are harmless; `exec 2>/dev/null` silences them.
- TERM alone may not stop a nix build: re-scan after `kill -TERM` and follow
  with `kill -KILL` on the nix process AND orphaned builders
  (`default-builder`, `rustc`, `cargo-*`, `bin/uv`, `source-stdenv`
  cmdlines); scan a third time.
- Enumerate ALL matches before claiming "stopped": a long-lived sandbox can
  run chains from earlier sessions concurrently, sharing the store — counts
  still growing after your kill belong to a chain you have not found yet.
- Proof the user can trust: full census shows only infrastructure (PID 1
  bootstrap, `execd`, `tail -f /dev/null`) and two `ls /nix/store | wc -l`
  samples seconds apart are equal. Completed paths stay — only in-flight
  derivations redo, so stopping is cheap and the cache survives.

## Targeted realisation (skip the full closure)

To verify a wrapper/script edit without the multi-hour closure: mine the
`.drv` files any earlier build/eval chain materialized, realise exactly the
changed piece, read its output:

```sh
ls /nix/store/*<name>*.drv                    # e.g. *dsh-web-serve*.drv
nix-store --realise /nix/store/<hash>-<name>.drv   # prints the output path
cat /nix/store/<out>/bin/<script>             # read the generated script
```

- `nix build <drv>` only "builds" the .drv file itself (already a store
  file); `nix build <output-path>` fails with "no substituter can build it" —
  no deriver is registered in this store's DB. `nix-store --realise` builds
  the output and prints its path.
- `nix eval --json` on an attr set (`…home.packages`) lists output paths for
  choosing targets; it does not itself write .drv files — if a needed .drv is
  absent, nothing instantiated it, so build the enclosing flake output once
  (that chain materializes the graph).

## Image command constraints

The nix sandbox image keeps a minimal userland: `awk`, `sed`, `mount`,
`hostname`, `xargs`, `ps` may be absent, and `find` can lack `-newermt`
(silently returns nothing — never read that as "no activity"). `gzip` is the
only compressor (`zstd`/`xz`/`pigz` missing). Probe with bash builtins, `grep`,
`ls`, `du`, `sort`, `uniq`, `wc`, `head`, `tail`; census processes by scanning
`/proc/[0-9]*/cmdline`.

## Failed leaf in the chaotic/nyx layer

chaotic rebuilds some packages (e.g. the helix-git grammar farm) from its own
vendored sources, skipping patches nixpkgs applies to its own copies. Its
overlays share the repo's `nixpkgs.overlays` stack, so a guarded override in
`modules/system/nixpkgs.nix` — mirror upstream's fix, apply only to the failing
revision, comment when to delete — intercepts the build. Fix at that layer
instead of vendoring more.

## Store transfer & remote switch (sandbox → target machine)

Export side (inside the sandbox):

- `nix-store --export <path>` carries the whole closure; run it as a tracked
  background job writing to the shared workspace — not a foreground call that
  can time out mid-stream. A wrapper that timed out does not prove the export
  died: the work inside keeps running, so before re-exporting check whether
  the file is still growing or already complete (size sanity + the marker
  below).
- Compress with `gzip -1` (the image's only compressor). For scale: a deck
  toplevel closure ≈ 3.2k paths ≈ 24 GiB raw ≈ 12 GiB gzipped.
- VERIFY the artifact before shipping. `rc` after `export | gzip > f` is gzip's,
  not the export's — a broken stream "succeeds" as a tiny file (a 96 KB
  "success" happened). Two cheap checks: size sanity against the closure, and
  the stream end — a complete export finishes with an 8-byte zero marker
  (`tail -c 16 f | od -c` shows trailing `\0`s).

Import side — trust-gated:

- A plain-user import into another multiuser host is REFUSED for unsigned
  sandbox paths ("lacks a signature by a trusted key"). Never plan "export
  here, import as me there".
- Working route: ship the .gz to the TARGET and import as ROOT inside that
  machine's one elevated chain — root accepts unsigned paths there.

The one-elevation remote switch:

- Pre-stage as the normal user: rsync the flake tree to a fixed dir on the
  target (`--delete`; exclude repo scratch dirs), scp the closure .gz and any
  supplemental closure, scp the deploy script (re-copy it after any later
  rsync — `--delete` removes files it does not know).
- Preflight WITHOUT elevation: on the target run
  `nixos-rebuild dry-build --flake <dir>#<host>` — minutes, no password, and it
  proves the switch path healthy before the human commits.
- Remote login shells must never be trusted, and the target's shell can change
  with the very update being delivered: wrap every remote command as
  `bash -c "…"` and keep `$` out of the outer string (fish rejects `$?`;
  nushell errors on `ps -e` / `ls -l` flags). Use `cmd && echo OK || echo
  FAIL` for status, and re-run — not re-diagnose — a probe that starts
  failing right after a switch that replaced the user's shell.
- ONE elevated script does everything root needs: decompress+import each
  archive, `nixos-rebuild switch --flake …`, reboot LAST. Seat-scoped polkit
  means an SSH session cannot silent-elevate — exactly one password prompt is
  the design goal, so never split elevation into several commands.
- Order it so a failure cannot fire anything disruptive: with `set -euo
  pipefail`, import (additive, re-runnable) → switch → reboot means a failed
  switch aborts before the reboot and leaves the target up for repair.
- Do NOT hand-install one-shot or ephemeral systemd units into `/etc` from a
  deploy script. That is out-of-band state the user rejects (a self-removing
  post-boot poweroff timer was scrapped on request before it ever ran), and
  what a later switch does to manually placed units is unclear. Keep the
  deploy chain to import → switch → reboot; if a post-boot or scheduled
  action is genuinely wanted, propose it as a repo-level module and let the
  human decide.

## Repairing a failed switch (delta re-ship)

When the target's first switch fails — typically at an activation step — the
repair is cheap; never re-ship the full closure:

- Read the real error (the switch output, or `journalctl -b` on the target),
  fix the config, and rebuild the toplevel in osb-work — a one-line fix is an
  increment of a couple of minutes.
- rsync the FIXED flake tree to the target before the retry: `nixos-rebuild
  switch --flake <dir>#<host>` evaluates that tree, so a stale tree re-runs
  the old, still-broken config. `--delete` removes the separately-scp'd
  deploy script — re-copy it AFTER the rsync.
- Export only the changed paths and re-run the same elevated chain — the
  remote script reads a fixed archive name, so swap the delta in under that
  name and keep the full archive aside:

```sh
nix-store -qR <new-top> | sort > /tmp/new
nix-store -qR <old-top> | sort > /tmp/old
comm -23 /tmp/new /tmp/old > /tmp/delta
nix-store --export $(cat /tmp/delta) | gzip -1 > delta.gz
```

  A home-manager-only change is ~10 paths / a few hundred KB gzipped; the
  import side is additive, so the delta alone completes the target's store.
- The bootloader image is NOT part of the closure: lzbt assembles the UKI on
  the target at install time from kernel/initrd already in its store
  (`pkgs.lzbt` substitutes from cache.nixos.org), so an unchanged kernel is
  correctly absent from the delta.

What a failed activation leaves behind: the target can be half-switched —
`/run/current-system` already points at the NEW toplevel, the failed unit
stays failed, and `systemctl is-system-running` says `degraded` — and the
designed repair is to re-run the same chain (additive import, re-run of
activation). When watching for the reboot, distinguish a real one from a
network blip: an unreachable window with CONTINUOUS uptime is a blip; a
reboot resets the uptime counter.

The recurring cause of such activation failures: a one-shot cleanup step
(`yq -i 'del(…)'` on a live document like `~/.hermes/config.yaml`) runs
unconditionally, but the document only exists on hosts where the matching
setup entry ran. Everywhere else `yq` dies with `stat …: no such file or
directory` and takes the whole activation down (status 4). Guard every
consumer with an existence check — `[ -f "$HOME/.hermes/config.yaml" ]` —
create/clean step pairs must be symmetric across hosts. After the retry
reboots, verify with `readlink /run/current-system`, `systemctl
is-system-running` (expect `running`), and `systemctl --failed` (expect
empty).
