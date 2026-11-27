---
name: sandbox-git-operations
description: "Use when committing or pushing: hooks, gates, splits."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [git, sandbox, commit-signing, ssh, opensandbox]
    related_skills: [github-pr-workflow, github-auth]
---

# Git operations from an agent session

Commits and pushes now run on the host shell: the OpenSandbox terminal backend
was removed. The signing constraints below still hold (interactive pinentry
cannot be answered from an agent turn), but the container-only `/nix/store`
ownership problems no longer apply — if a `git` command fails with them, you
are looking at historical notes, not the current environment.

## When to Use

- Running `git commit` / `git push` from the sandboxed terminal — or on the host for a repo that gates commits with its own pre-commit hook.
- A git command hangs with no output, or a push fails with an ssh config permission error.
- A mixed working tree needs splitting into thematic commits.

## Commits: signing will hang, not fail

- **Check the repo config first**: `git config --get commit.gpgsign`. With `true`, even a plain
  `git commit` (no `-S`) invokes GPG and **waits indefinitely** when pinentry is unreachable —
  a commit that "timed out" was usually still running, not failed.
- **Probe signing capability once up front** when `commit.gpgsign` is set:
  `printf x | timeout 10 gpg --clearsign >/dev/null`. Exit 124 means pinentry is
  unreachable, so land the whole series with `--no-gpg-sign` and say so in the report —
  one 10s probe beats discovering it inside a 30s commit timeout, per commit.
- **Recognise a lost signing attempt**: `[GNUPG:] PINENTRY_LAUNCHED …` then `gpg: signing
  failed: Timeout` and `fatal: failed to write commit object` (exit 128), with the changes
  still staged. Pinentry opened on a terminal nobody can see; this happens on the host shell
  too, so a non-sandboxed session is no more likely to sign — retry once bounded, then commit
  with `--no-gpg-sign`. With no pinentry installed at all it fails *immediately* instead of
  hanging (`error: gpg failed to sign the data` plus a `[GNUPG:] KEY_CONSIDERED` line), which
  is the same conclusion reached faster — do not read the fast failure as a corrupt key.
- **Merge commits sign and gate too.** `git merge` under `commit.gpgsign` hangs
  at pinentry exactly like a commit, and a repo's pre-commit hook runs on the
  merge commit as well: a merge train lands each branch with
  `git -c commit.gpgsign=false merge --no-ff --no-verify <branch>`, the gate
  having been run deliberately as below. A merge whose commit was refused
  leaves the merge PENDING — `MERGE_HEAD` present, status says "you are still
  merging" — and the conclusion is `git commit --no-verify`, never a re-run of
  the merge. Never pipe a commit or merge
  into a truncating filter, and never pass `-q`: the pipeline's exit code is the
  filter's, and `-q` swallows the refusal's message, so either way the train
  rolls on over an uncommitted tree — read
  `git log -1` after each one instead.
- Bound every commit: `timeout 30 git commit …`. A killed attempt leaves the changes STAGED
  with no commit — re-run the commit; do not re-stage or conclude git is broken. If a stale
  process is suspected, check `ps` and `.git/index.lock` before retrying. If the repo has its
  own pre-commit gate, the kill may have hit the GATE mid-compile, not a hang — check
  `git log -1`, then see the gate section below.
- **When Sean says he can't authorize signing** (not at the machine, YubiKey PIN cache cold),
  go straight to `--no-gpg-sign` — do not retry signing paths. Verify what landed with
  `git log --format='%h %G? %s' -1`: `G` = good signature, `N` = unsigned, `E` = signed but
  unverifiable here (no public key in the sandbox) — never report `E` as unsigned. Check
  the history's
  signing state up front (`git log --format='%h %G? %s' -5`): when prior commits are `G`, say
  plainly that the new one is unsigned so he can re-sign it later
  (`git commit --amend --no-edit -S` from a session with the key at hand).

## Pushes: container-only ssh workaround (historical)

- This applied inside the removed OpenSandbox container; on the host shell the
  system ssh config is normal and `-F /dev/null` is not needed and can lose
  your `IdentityFile` settings. Only reach for it if a container backend
  returns.
- Symptom there: `Bad owner or permissions on /nix/store/…-systemd-…/ssh_config.d/20-systemd-ssh-proxy.conf`
  followed by `fatal: Could not read from remote repository` — the system config `Include`s a
  file whose container-mapped ownership ssh rejects. It is not an auth problem.
- Fix: run fetch/push with a minimal ssh config:
  `GIT_SSH_COMMAND="ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=accept-new" git push`
  — `-F /dev/null` skips system+user config; default identity files in `~/.ssh` are still tried
  (the read-only mount is fine), so no agent is needed.
- Prove transport before debugging anything else: `ssh -F /dev/null -T git@github.com` should
  print "Hi <user>! You've successfully authenticated". `ssh -T` exits 1 even on success —
  grep the message, not the exit code.

## Repos with their own pre-commit gate

- Before treating a slow or timed-out commit as a hang, check for a repo gate: `git config
  core.hooksPath` and read that hook. Gates compile, lint, test, or spin containers — minutes
  of output is the gate running, and a short `timeout` kills it with the commit NOT made
  (`git log -1` tells you either way).
- Pre-run the gate deliberately, then land the commits: `git hook run pre-commit` against the
  staged tree, expect exit 0, then commit with `--no-verify` and state in the report that the
  gate ran green on that exact tree. (`git hook run` no-ops when nothing is staged.)
- A gate red on a pre-existing issue — a dependency advisory in a lockfile — is fixable, not
  a reason to bypass: apply the fix the failure names (e.g. `cargo update -p <crate>`) and
  land it as its own commit (`deps:` prefix in cargo repos) before the work commits.
- Run the gate as a background job with completion notify, never through a short foreground
  timeout.
- Socket-based suites need a short TMPDIR: long scratch paths overflow the unix-socket limit
  (SUN_LEN, 107 bytes) and the failures look like test bugs. Run the gate with
  `TMPDIR=/tmp` — and when the gate runs inside `nix develop` / `nix shell`, set
  it INSIDE the dev-shell command, because nix replaces a pre-set TMPDIR with
  its own scratch dir and the export beforehand silently does nothing. A gate
  whose own steps wrap `nix develop` (a hook that runs `nix develop -c cargo
  test`) cannot receive the export at all — its inner shell belongs to the
  hook. If such a gate goes red on exactly one unix-socket path-length test,
  that is this trap and not a regression: re-run just that test with the
  export inside a dev-shell command to confirm, then report the gate
  green-on-environment rather than red.

## Splitting mixed WIP into thematic commits

- `git reset -q` returns the index to HEAD without touching the worktree; regenerate per-file
  diffs and decide the split (one commit per theme, whole files where a file is single-theme).
- For files carrying several themes, select hunks into a patch by MARKER (a small script
  greps each hunk body for the commit's distinctive symbols) — never by line number, they
  shift. Apply with `git apply --cached <patch>`; files belonging entirely to the commit go
  in with plain `git add`.
- Generate the hunks from `git diff HEAD -- <file>`, not plain `git diff`: once anything
  is staged, `git diff` compares index to worktree and returns nothing, and the marker
  scan silently finds zero hunks. Patch files written programmatically must end in a
  newline after the last context line or `git apply` fails with `corrupt patch at line N`
  where N is the patch's final line.
- After a commit, `git add <mixed file>` stages that file's REMAINING changes automatically —
  the index already holds the earlier hunks, so no re-selection is needed for the next commit.
- Verify before each commit: `git diff --cached --stat` matches the planned file set, plus a
  grep for one expected symbol per commit; write the message to a file and commit with `-F`.
- At the end: `git diff HEAD --stat` is empty for tracked files and
  `git log --format='%h %G? %s'` shows the subjects and signing state.
