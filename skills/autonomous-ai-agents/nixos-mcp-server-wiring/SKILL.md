---
name: nixos-mcp-server-wiring
description: Use when adding an MCP server to the NixOS Hermes config.
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [nixos, hermes, mcp, sops, npm, packaging]
    related_skills: [declarative-hermes-config, nixos-flake-verify-in-sandbox]
---

# Wiring a new MCP server into Hermes via the NixOS repo

Worked example: google-calendar (nixos commit fc7fe75, 2026-09-28). Repo:
/persistent/etc/nixos. Read the current files there before copying shapes from
this skill; comments there carry the why.

## When to Use

- "Set it up as a nixos service in /persistent/etc/nixos" for an MCP server:
  packaging, credentials, registration.
- Adding any local tool to Hermes' mcpServers, especially npm-packaged ones.
- Not for remote-URL servers with plain headers (nothing to package).

## Steps

1. **Package** (local servers): `pkgs/<name>.nix`, then a
   `pkgs/<name> = pkgs.callPackage ./<name>.nix { };` entry in
   `pkgs/default.nix` (read by both the overlay and the flake's packages
   output).
2. **Secret** (if the server needs credentials): add
   `<kebab-name> = { owner = "codebam"; group = "users"; };` to the secrets
   attrset in `desktop/configuration/sops.nix` (mounts at
   /run/secrets/<kebab-name>), then add the value:
   ```sh
   cd /persistent/etc/nixos
   SOPS_AGE_KEY_FILE=/etc/nixos/secrets/identities/yubikey-5c.txt \
     sops set secrets/secrets.yaml '["<kebab-name>"]' "$(jq -Rs . < /path/to/credential.json)"
   ```
   Verify without printing values: `sops -d --extract '["<kebab-name>"]'
   secrets/secrets.yaml | python3 ...` (parse and print field names/lengths
   only).
3. **Launcher**: `home/<name>.nix` returning `{ launcher; name; }` — a
   `writeShellScript` that exports the env var from /run/secrets/<kebab-name>
   with a runtime `[ -r ... ]` fallback to a user-home copy, then
   `exec <bin> "$@"`; wrap in `builtins.toString (pkgs.writeShellScript ...)`.
4. **Register**: in `home/hermes.nix` — `let <x>Mcp = import ./<name>.nix
   { inherit config pkgs; };` and inside
   `services.hermes-agent.mcpServers`: `<x>Mcp.name = { command =
   <x>Mcp.launcher; };`.

## npm CLI packaging (install-only, zvec-grep pattern)

- `src = fetchzip { url =
  "https://registry.npmjs.org/<pkg>/-/<name>-<ver>.tgz"; }` — the published
  tarball ships the compiled build/ and NO lockfile.
- Vendor the lockfile: `packageLock = fetchurl { url =
  "https://raw.githubusercontent.com/<owner>/<repo>/v<ver>/package-lock.json";
  }` + `postPatch = ''cp ${finalAttrs.packageLock} package-lock.json''`
  (buildNpmPackage forwards postPatch to fetchNpmDeps).
- `dontNpmBuild = true` (no sources/scripts in the tarball);
  `npmFlags = [ "--ignore-scripts" ]; npmRebuildFlags = [ "--ignore-scripts" ];`.
- Self-contained bin (npm's bin is a symlink onto an env-node shebang):
  `rm -f "$out/bin/<bin>"` then `makeWrapper ${lib.getExe' nodejs "node"}
  "$out/bin/<bin>" --add-flags "$out/lib/node_modules/<scope>/<pkg>/build/index.js"`.
- Hashes (Lix lacks `nix hash convert`): `nix store prefetch-file --json
  [--unpack] <url> | jq -r .hash` gives SRI. npmDepsHash: run
  `nix build --no-link --print-out-paths nixpkgs#prefetch-npm-deps`, then its
  `bin/prefetch-npm-deps <lockfile>` prints the hash.

## Verification gates

- `git add` every new file FIRST: flakes only see tracked files (`nix build
  .#x` otherwise fails with "No such file").
- `nix build --out-link /tmp/<name>-result .#<attr>` — a real build.
- Eval the rows: `nix eval
  .#nixosConfigurations.nixos-desktop.config.home-manager.users.codebam.services.hermes-agent.mcpServers
  --json | jq -r 'keys[]'`.
- Launcher byte-match: write a throwaway expr file that rebuilds the same
  `writeShellScript` from the flake's pkgs
  (`(builtins.getFlake "/persistent/etc/nixos").nixosConfigurations.nixos-desktop.pkgs`),
  `nix build --impure -f /tmp/check.nix`; an output path equal to the
  evaluated `.command` proves the config references exactly what builds.
- Lint/format: `deadnix --fail .` / `statix check .` / `nixfmt` (binaries
  under /nix/store globs); nixfmt is the repo formatter.
- If `nix store ping` fails, this shell lacks the daemon: fall back to
  skill nixos-flake-verify-in-sandbox (eval + lint only, no builds).

## Handover (never activate yourself)

Commit (gpgsign auto-signs). Then the human runs `nh os switch`, then
quit/relaunchs Hermes Desktop — the app restart is what respawns stdio MCPs
and registers `mcp__<name>__*`. Restarting only the gateway does NOT pick up
new stdio MCP servers.

## OAuth servers (one-time auth)

`setsid nohup env <session-vars> GOOGLE_OAUTH_CREDENTIALS=<file> <bin> auth >
/tmp/auth.log 2>&1 &`, then read the URL from the log. To auto-open the
browser, forward the desktop session's WAYLAND_DISPLAY/DISPLAY/
DBUS_SESSION_BUS_ADDRESS from a running chromium's `/proc/<pid>/environ` (the
session shell has none). Tokens land in ~/.config/<name>/tokens.json (600).
For Google, keep the OAuth app PUBLISHED, not Testing (7-day refresh expiry).
