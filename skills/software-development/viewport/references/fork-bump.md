# Bumping the smithay fork (and the renderer that follows it)

The fork: `github.com/codebam/smithay`, branch `explicit-sync-scanout`.
The renderer: `github.com/codebam/viewport-vulkan`. The consuming repo pins
both; its `[patch."https://github.com/Smithay/smithay"]` redirects the
renderer's upstream dependency onto the fork, and that redirect only holds
while the renderer's pin and the fork's base name the SAME upstream commit.

## The rebase

1. In the fork clone (`~/Documents/git/smithay`): remotes are `checkout`
   (the cargo checkout, historical), `origin` = codebam fork, `upstream` =
   Smithay/smithay. Fetch upstream, rebase `explicit-sync-scanout` onto
   `upstream/master`.
2. Patches upstream has superseded are DROPPED, not force-fitted:
   `git rebase --skip` per conflicting fork patch whose idea upstream landed
   (this pass: the two virtual-keyboard patches, superseded by upstream's
   "regular input device" rework). The fork's delta shrinks; that is the
   point of rebasing rather than drifting.
3. Verify nothing else was lost: `git range-diff <old-base>..<old-tip>
   <new-base>..<new-tip>` — every kept patch must read `=`. A changed patch
   is a manual decision, not an accident.
4. Push, in this order (the fork's convention): the new branch; a DATED
   snapshot branch of the OLD tip (`explicit-sync-scanout-YYYY-MM-DD`); and a
   SIGNED annotated tag `pre-rebase-<old-tip-sha>` — at the last PUBLISHED
   tip, which may not be your local tip if you never pushed your local
   commits. Sign with the user's key (gpg); verify with `git tag -v`.

## The consumer repo, in lockstep

1. `Cargo.toml`: BOTH the `[dependencies]` smithay rev AND the `[patch]`
   table entry move to the new fork rev — **moving only one is the classic
   trap**: cargo then keeps two smithay instances in `Cargo.lock` (one
   `file:///` clone from the stale patch, one github), the feature union
   splits (backend_vulkan "missing"), trait identity mismatches explode into
   ~54 bogus errors, and `cargo update -p smithay` cannot merge them.
   After fixing both: `cargo update -p smithay` then
   `cargo update -p viewport-vulkan` — the latter drops the ghost instance.
   Confirm: one `name = "smithay"` block, zero `file:///home` refs, dep
   refs collapse to the short `"smithay"` form.
2. `flake.nix` `outputHashes`: add the new rev's key+hash; get the hash
   from `nix flake prefetch 'git+https://github.com/codebam/smithay.git?rev=<rev>'`
   (validate the tool once by prefetching the OLD rev and matching its
   known hash). Key format: `git+<url>?rev=<rev>#<rev>` (the rev twice).
   The nix sandbox cannot fetch `file://` git sources — the fork must be
   pushed before `nix build` can vendor it; a `file://` pin builds with
   cargo but fails at nix vendoring.
3. Renderer lockstep: in `~/Documents/git/viewport-vulkan`, move its smithay
   `rev` to the fork's new BASE (the upstream commit, not the fork tip),
   `cargo check` + `cargo clippy --all-targets` + `cargo test` (97 tests,
   headless), commit `smithay: follow master to <base>` (SIGNED — that repo
   signs; the Viewport repo does not) with a body naming the delta size and
   what moved (or didn't) in its API, push, then bump the consumer's
   viewport-vulkan rev + flake outputHashes key (same prefetch trick).
4. Changelog: the bump is a `Changed` entry naming the new base, what was
   dropped and why, and the new patch count; the renderer pin sentence
   ("follows to the same upstream commit") rides along.

## Verifying the bump

- `cargo check --workspace` under the devshell — clean; then the repo's own
  `cargo test --workspace` with `TMPDIR=/tmp` (the scratch TMPDIR overflows
  SUN_LEN and fails 3 socket tests — environmental, not yours).
- New upstream API the bump surfaces gets consumed, not ignored: this pass,
  `TextInputActivation` (implement it — the OSK read wants it) and the
  virtual-keyboard rework (delete the repo's now-dead pairing helpers AND
  their unit tests; virtual keys now ride `process_input_event::<VirtualKeyboardBackend>`,
  the type parameter annotated the way the libei path does).
- The keymap-restore shape: a seat's keymap cannot be read back out for
  `add_keyboard`; keep the applied config (the repo's `keyboard_config`) and
  re-apply it (`replace_keyboard` in `state/config_apply.rs`) when a virtual
  keyboard's device goes — don't try to save the pre-vk keymap string.
- fmt: `cargo fmt` before committing (a hand-written line will fail
  `fmt --check`); warnings are not acceptable (delete dead code the rework
  orphaned, annotate elided lifetimes in extracted helpers).
