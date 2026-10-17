---
name: dsh-tool-plugins
description: "Use when building or mounting a dsh tool plugin."
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [dsh, deepseek-harness, plugins, tools, cordis, nixos]
    related_skills: [dsh-config, hermes-terminal-backend-plugins, viewport]
---

# dsh tool plugins — building, mounting, packaging

## When to Use

- Building a new dsh tool that lets the harness drive something on this
  machine (a service, a CLI, a session) — scaffold, tool semantics, tests.
- Mounting a tool plugin into a dsh profile, or verifying it composed.
- Packaging a plugin for the NixOS agents config.

A dsh tool plugin is an ESM package that registers tools with the harness.
`~/Documents/git/dsh-tool-nu` is the reference scaffold; `dsh-tool-viewport`
is the second instance (drives a compositor session end to end). Read one of
them before starting a new one; this skill carries the rules that are not
obvious from the code.

## Repo shape

- `index.mjs` (defineTool + wiring) + `src/*.mjs` (one concern per file) +
  `test/*.test.mjs` (`node --test`) + `scripts/link-dsh-peers.mjs` +
  `packaging/` + `examples/mount.yml` + `README.md`.
- `link-dsh-peers.mjs` symlinks `node_modules` to the INSTALLED dsh's
  peers — never vendor or bundle the dsh runtime; the tool must run against
  the same harness build the user runs.

## Tool semantics that matter

- The runner validates call args against the tool schema BEFORE the handler;
  an invalid call never reaches your executor. Test schemas, not
  "reject invalid args" handlers — that path is impossible by design.
- schemastery fields are optional by default. Mark required (or default in
  code) every field the executor assumes.
- `presentCall` renders the call card and is for schema-valid calls only;
  the executor returns the result content blocks.
- Images: return them as model attachments (`ImageBlock` + the save helper)
  — on text-only models the transcript shows a loud "[image omitted …]"
  projection but the attachment still delivers; do not chase the
  projection and do not fear it.
- When the tool drives a trusted local service, its `executable` must be
  the SAME build the session runs; a differently-built binary is refused
  (same-UID included).
- Multi-step CLI work: assemble the whole sequence as ONE shell script and
  run it in a single tool call — per-step shelling burns turns.
- Add explicit config knobs (e.g. a `runtimeDir` option) for anything the
  tool would otherwise infer from the interactive session env, so it also
  works under headless/cron runs.

## Mounting and verifying

- Mount via a patch overlay yml (`dsh --profile <p> --patch tool.yml "…"`)
  or a profile patch row; the patch row names the package and tool entry.
- Verify composition WITHOUT booting: `dsh --profile <p> --patch tool.yml
  --dump-config` must contain the tool row before you run anything.
- End-to-end proof: `dsh --profile headless --patch tool.yml "<prompt that
  forces the tool>"` and read what the model reports back — a real
  invocation, not just unit tests.
- Harnesses must point the tool at a THROWAWAY instance of the service and
  scrub discovery env vars (e.g. `VIEWPORT_SOCKET`) that would silently
  redirect it to the user's live one; delete them in the harness before
  spawning.

## Packaging (NixOS)

- Mirror dsh-tool-nu's `packaging/`: the repo carries
  `packaging/nixos/<tool>.nix` plus snippet files for the agents config;
  the NixOS side adds a pkgs derivation, a profile-patch row, and a
  `node_modules` symlink to the shared dsh peers path.
- Validate the derivation actually builds before reporting done — writing
  the .nix files is not verification. The shared peers dir can lag the
  harness (it may resolve `@deepseek-ai/*` to an older dsh); that still
  loads — the reference plugins run on it for months. To validate the
  packaged layout without a rebuild, hand-install it exactly as the
  activation block would (`profiles/<name>/` copy + `node_modules`
  symlink), then compose and boot against it: `dsh headless --patch
  <overlay> --dump-config` must show the row, and one headless prompt
  must actually invoke the tool.

Config/keys/routes live in the `dsh-config` skill; this one is about the
plugin code and its mounting.
