# Triage: a flake update breaks a nixpkgs-packaged tool

Shape of the bug: the new nixpkgs rev passes a build flag (meson option, cargo feature, configure switch) for every version of a versioned package set, but the flag only exists in the newest source version — older pinned versions fail with e.g. `meson.build:<n>:0: ERROR: Unknown option: "<flag>"`. The package expression that emits it lives under `pkgs/tools/package-management/<pkg>/` (one file per version, shared `common-*.nix`).

## 1. Reproduce from the locked flake

```sh
# The drv that failed (hash comes from the rebuild output)
nix log /nix/store/<hash>-<name>.drv

# Locked nixpkgs source path — works with an uncommitted flake.lock
np=$(nix eval --raw '.#nixosConfigurations.<host>.pkgs.path' 2>/dev/null)

# What the update changed
cd /persistent/etc/nixos && git diff flake.lock | grep -E 'rev|lastModified'

# Same file at any rev, no checkout needed — diff old vs new rev to spot the
# added flag
curl -sL "https://raw.githubusercontent.com/NixOS/nixpkgs/<rev>/<pkgs/path>" | grep -n '<flag>'

# Does the package's own source even declare the option at the pinned tag?
curl -sL "https://git.lix.systems/lix-project/lix/raw/tag/<version>/meson.options" | grep -n '<flag>'
```

Reproduction bar: eval the config attribute for its `.drvPath` and match it against the drv in the user's error output — the same store path proves you reproduced their failure.

## 2. Is the fix in the branch the flake tracks?

```sh
curl -sL "https://raw.githubusercontent.com/NixOS/nixpkgs/nixos-unstable/<pkgs/path>" | grep -n '<flag>'
curl -s https://api.github.com/repos/NixOS/nixpkgs/commits/nixos-unstable | grep -m1 '"date"'   # branch head, timestamped

# Commits touching the path = regression commit and fix commit (unauthenticated: 60 req/h)
curl -s "https://api.github.com/repos/NixOS/nixpkgs/commits?path=<pkgs/path>&per_page=12" \
  | grep -E '"sha"|"date"|"message"'
```

- The commits-for-path API lists the DEFAULT branch (master). A fix on master is not a fix in `nixos-unstable`: that branch is a promotion branch and can sit on the broken rev for days. Compare the branch head's date with the fix commit's date before telling the user another `nix flake update` clears it; state the head you observed and when (the user audits present-tense claims).
- No fix upstream → the override below is the only path. Fix pending on master → offer wait-or-override and let the user choose (overrides only when asked — see Standing preferences).

## 3. Scope-level override (committed shape)

Overriding only `nix.package` is not enough: scope consumers (`nix-eval-jobs`, `colmena`, `nixpkgs-review`, `nix-fast-build`) are built against `self.lix`, so the broken derivation stays in the closure. Override the whole scope AND replace `pkgs.lixPackageSets` so both `nix.package` and anything else reading the set get the patched instance — `makeScopeWithSplicing'` results carry `overrideScope`, and the outer set is a `makeExtensible`. Build the patched scope from `prev`: the overlay redefines `pkgs.lixPackageSets`, so constructing it from `pkgs` is a self-reference.

```nix
{ pkgs, ... }:
let
  # Drop the flag the pinned version does not declare (upstream's fix for this
  # class is a version guard around it; mirror it locally, drop the override
  # once the nixpkgs input passes the upstream fix commit).
  dropMimalloc =
    lixScope:
    lixScope.overrideScope (_lixFinal: lixPrev: {
      lix = lixPrev.lix.overrideAttrs (old: {
        # guard with isString: mesonFlags entries may be nested lists
        mesonFlags = builtins.filter (
          f: !(builtins.isString f && pkgs.lib.hasPrefix "-Dmimalloc" f)
        ) (old.mesonFlags or [ ]);
      });
    });
in
{
  nixpkgs.overlays = [
    (_final: prev:
      let
        lixPackageSets = prev.lixPackageSets.extend (_: _: {
          lix_2_95 = dropMimalloc prev.lixPackageSets.lix_2_95;
        });
      in
      {
        inherit lixPackageSets;

        inherit (lixPackageSets.latest)
          nixpkgs-review
          nix-eval-jobs
          nix-fast-build
          colmena
          ;
      })
  ];

  nix.package = pkgs.lixPackageSets.latest.lix;
}
```

Leaf-only variant for when nothing else in the closure consumes the package: `pkgs.lixPackageSets.latest.lix.overrideAttrs (old: { mesonFlags = ...; })` — simpler, but scope consumers keep the broken build.

## 4. Verify

Parameterized test expressions go through `--expr '(import … { … })'`, not `--file … --argstr` (the latter can fail with `cannot convert a function to JSON` — the argument is not applied).

```sh
cd /persistent/etc/nixos
nix eval --impure --json --expr 'let
  f = builtins.getFlake "/persistent/etc/nixos";
  cfg = f.nixosConfigurations.<host>;
in {
  lixDrv = cfg.config.nix.package.drvPath;   # must equal the patched drv
  flags = builtins.filter (x: builtins.isString x && builtins.match ".*mimalloc.*" x != null)
    cfg.config.nix.package.mesonFlags;       # must be [ ]
  evalJobsDrv = cfg.pkgs.nix-eval-jobs.drvPath;   # must differ from the unpatched scope's
}'
```

- Old attr's `.drvPath` == the drv in the failure log → reproduced; patched `.drvPath` differs and the flag list is empty → fixed at the leaf; a consumer drv (e.g. `nix-eval-jobs`) changed → the override reaches the closure.
- Then ask Nix what it would do:

```sh
nix build --dry-run --no-link --impure \
  --expr '(builtins.getFlake "/persistent/etc/nixos").nixosConfigurations.<host>.config.nix.package'
```

`will be fetched` = the minimal override reproduced the exact derivation upstream's fix produces and the binary cache already has the output — build/fetch it and run it (`<out>/bin/nix --version`) as the strongest cheap check (this happens when the flag ends up absent from `mesonFlags` exactly as upstream's fix leaves it). `will be built` = a local build is still the only proof; say so instead of implying otherwise.

## 5. Lab: is it my change, or pre-existing?

```sh
git -C /persistent/etc/nixos worktree add --detach /tmp/lab HEAD
cp /persistent/etc/nixos/flake.lock /tmp/lab/flake.lock   # same rev, so both sides see the failure
# eval the same attrs against file path /tmp/lab with and without the edit...
git -C /persistent/etc/nixos worktree remove --force /tmp/lab
```

Known pre-existing trap the lab exposes: forcing a scope attr a repo overlay aliases into top-level `pkgs` (`pkgs.colmena`, `nix-fast-build`, `nixpkgs-review`) hits `infinite recursion encountered` inside nixpkgs' lix scope — its wrappers read their deps back out of the package set that now contains the alias. It recurses on committed HEAD too, and nothing in the config references those attrs; `nix-eval-jobs` is the one that forces cleanly. Never use the recursing attrs as a verification gate.

## 6. Rust build script wants a "system" library

Symptom: after a bump a `buildRustPackage` package fails inside a
dependency's build script, not in its own code — e.g. `AWS_LC_SYS_USE_SYSTEM=1
requires a system-installed AWS-LC, but none was found` from aws-lc-sys,
or a link line with `-l<lib>` that no buildInput provides.

Grep `$np/pkgs/build-support/rust/default-crate-overrides.nix` for the crate
name first: nixpkgs sets that env itself (aws-lc-sys >= 0.42 gets
`buildInputs = [ aws-lc ]` plus `env.AWS_LC_SYS_USE_SYSTEM = 1`). The trap is
that a crate override's `buildInputs`/`nativeBuildInputs` do NOT reach a
cargo (`buildRustPackage`) build — only its `env` does. The build script is
thus told to use a system library that is never in the sandbox, and it panics
before compiling anything. Working packages list the library themselves
(`apt-swarm`, `adguardian`: `aws-lc` in the derivation's buildInputs, not in
the crate override).

Fix at the derivation level, leave the crate override alone:

```nix
pkgs.<pkg>.overrideAttrs (old: {
  buildInputs = (old.buildInputs or [ ]) ++ [ pkgs.<lib> ];
})
```

Then build that single package before rebuilding a system, and read the build
script's own probe output — it names every candidate directory it rejected
and why, which is what distinguishes "library missing" from "library present
but wrong headers". Check the multi-output case first: headers normally live
in `dev`, and a `dev` output nothing has depended on yet does not exist in
the store until something asks for it (`ls -d /nix/store/*-<pkg>-<ver>-dev`).
