---
name: dependency-upgrades
description: "Use when upgrading a framework, CMS, or major dependency."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [dependencies, upgrades, npm, changelogs, release-notes]
    related_skills: [sandbox-git-operations, github-pr-workflow, nixos-flake-maintenance]
---

# Dependency upgrades

Moving a project onto a new release of a framework or tool it is built on, where the
vendor ships an updater or a changelog that must be triaged against the codebase.
Most release entries do not touch this project; the job is proving which ones do,
landing them, and leaving the rest alone.

## When to Use

- A request to update or upgrade a framework, CMS, or major dependency to a new
  version, especially one that ships a vendor updater or a long changelog.
- A release-notes triage where the question is "does this release touch us?".
- Not for routine dependency bumps with no triage, lockfile-only refreshes, or
  Nix flake maintenance (see nixos-flake-maintenance).

## Procedure

1. **Read the project's AGENTS.md and skills first.** A vendor-upgradable repo often
   ships its own upgrade skill (e.g. `.agents/skills/upgrading-emdash`); follow that
   procedure, and use this skill for the assessment and landing mechanics it does not
   cover. Respect repo conventions for what the updater's output keeps or drops.
2. **Dry-run the vendor updater** (`npx <updater>@latest --dry-run`) before running it
   for real: it names the package deltas and the release-entry count, which tells you
   the triage size before any file changes.
3. **Run the updater**, then read its generated work order (e.g. `.emdash/UPGRADE.md`)
   in full. It is the complete authored changelog for the crossed packages.
4. **Assess each release entry against the project's actual surfaces.** For every
   entry with a "what should I do?" or config note, grep the repo for the named
   setting, API, or call shape before deciding — the entry applies only if the project
   uses that surface. No `roleMapping` configured means a role-mapping fix needs no
   action; no `where` filters means a query-filter fix needs none.
5. **Do not adopt features the project does not already use.** New opt-ins (flags,
   experimental config) stay unadopted even when the changelog recommends them;
   note them in the report instead. The upgrade commit carries fixes to existing
   behaviour, not new behaviour.
6. **Reconcile updater side effects** with repo policy: updater-installed skill sets
   are often wider than the repo's curated subset (drop the extras), and lockfiles it
   writes are generated output that still must pass the repo's formatter.
7. **Run the full verification suite** — format, typecheck, tests, build — before
   staging anything. Generated artifacts that need a running server (e.g. schema
   type-gen) are usually gitignored; note the failure and move on if so.
8. **Check for pre-existing drift the upgrade makes visible** (see pitfalls) and land
   its fix as its own commit BEFORE the upgrade commits.
9. **Land thematically**: drift fix, package/lockfile bump, refreshed docs/skills as
   separate commits. Per sandbox-git-operations: pre-run the gate per staged tree,
   commit `--no-verify` with the gate green, probe signing up front.
10. **Report honestly**: entries assessed and the surface-matching criterion, what
    was deliberately left unadopted, migration status (or that it could not be
    checked), and remote verification of the push.

## Pitfalls

- Exact-version allowlists drift silently from the lockfile: `allowScripts`,
  `trustedDependencies`, and similar maps key on `name@exact-version`, so a routine
  transitive bump (wrangler pulling a new workerd) leaves the new version outside
  the whitelist and its install script never runs. Diff the lockfile's resolved
  binary-backed packages against the allowlist after any install, not just during
  upgrades.
- Release notes are written for all consumers. An entry saying "to get the same,
  set X" is advice for new projects and a judgement call for existing ones — when
  the flagged option is experimental, the fix it accompanies usually applies without
  it. Take the fix, leave the opt-in.
- Paired packages must move together: when a vendor adapter depends on the exact
  version of its core, upgrading one alone installs two copies of the core and the
  adapter runs against the wrong one. Check the pairing and bump both in one commit.
- Updater-generated JSON (lockfiles, skill lockfiles) rarely matches the repo's
  prettier config. Run the repo's format over them before the pre-commit gate runs,
  or the gate is the first thing that sees the drift and fails on files you never
  reviewed.
- The upgrade makes latent drift someone else's commit introduced (an allowlist
  nobody re-checked). Identifying it as pre-existing is what licenses its own commit
  before the work commits — check `git log -S` to confirm which commit drifted, so
  the message can say what made the previous state wrong.