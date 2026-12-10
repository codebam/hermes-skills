---
name: declarative-hermes-config
description: "Use when changing Hermes Agent config on this host."
version: 1.0.0
metadata:
  hermes:
    tags: [hermes, nixos, home-manager, declarative-config, model, reasoning]
---

# Declarative Hermes config (NixOS flake hosts)

Any request to change how Hermes Agent behaves on this machine — default
model/provider, reasoning effort, toolsets, MCP servers, plugins, gateway,
skin — is a Nix edit in `/persistent/etc/nixos` plus a human-run switch.
`hermes config set` and editing `$HERMES_HOME/config.yaml` by hand are dead
ends: that file is generated from the flake on every activation, and the
Nix keys replace the same keys on disk. When the misbehaviour is a bug
upstream already fixed, the edit is a pin bump: procedure and pitfalls
below.

The repo's `AGENTS.md` carries the hard rules for any change (never
switch/boot/test the system, verify with a build, format and lint, secrets
stay in SOPS). This skill is the Hermes-specific path through them.

## Procedure

1. **Confirm the managed path before editing anything.** Address
   `/persistent/etc/nixos/...` directly with `patch`/`write_file` — `/etc/nixos`
   is refused as a sensitive system path. `home/hermes.nix`
   holds `services.hermes-agent.settings`; `home/agents.nix` contributes
   `services.hermes-agent.settings.providers`. The `settings` option is a
   free-form attrset (type check is `builtins.isAttrs`, merge is
   `lib.recursiveUpdate` across modules), serialized with `builtins.toJSON`
   and deep-merged into `config.yaml` at activation — keys you set replace
   the same keys on disk, runtime-written keys you did not set survive, and
   nothing is ever deleted (removals need an activation-time prune; see
   Pitfalls).
2. **Never guess a key name or model id.** The flake pins
   `github:NousResearch/hermes-agent/<rev>` — a release tag normally, a full
   main commit SHA when a bump carried an upstream fix; read that exact
   revision (`references/reading-hermes-source.md` has the fetch-and-grep
   recipe) and take the key from the code, not from docs (docs track main)
   or memory.
3. **Edit with a why-comment.** House style: comments explain the reason a
   value is pinned, not what it is. One concern per change; do not refactor
   neighbouring settings.
4. **Verify what is verifiable in-session** (next section), then commit with
   a short imperative subject, a body carrying the reasoning, and a closing
   `Verified:` paragraph that names exactly what was checked and what was
   left to the switch (house style across this repo's history). Write the
   message to a file and use `git commit -F <file>`: inside a single-quoted
   `-m '...'` argument an apostrophe typed as `''` closes and reopens the
   string, so the quote vanishes and a body full of possessives needs an
   amend. Commits are GPG-signed (`commit.gpgsign = true`); from a host shell they
   sign without a prompt only while gpg-agent's PIN cache is warm. Once the
   cache expires gpg launches a pinentry a non-interactive session cannot
   feed, and the sign dies with `signing failed: Timeout` — the commit does
   NOT land and the file stays staged. So run every signing commit under
   `timeout 60` and never read its outcome through a pipe (`git commit | tail`
   reports the pipe's exit and hides the failure); check `git log` /
   `git status` after. The same shape re-signs an unsigned commit once the
   agent is warm again: `timeout 30 git commit --amend --no-edit -S` rewrites
   it only when signing succeeds, so a timeout leaves the original standing.
   When the agent stays cold, commit `-c commit.gpgsign=false` and report the
   commit as unsigned rather than stalling. Confirm with `git log --format='%G?' -1`
   (`G` is what this repo's history shows; `N` = unsigned). **Scope the commit against pre-staged work:** `git commit` takes the
 ENTIRE index and nothing else — an edit left unstaged commits nothing
 (`no changes added to commit`), and entries staged earlier by other
 sessions ride along. Stage exactly the files this change touched (`git
 add <paths>`), check `git status --short` (first column = index),
 unstage unrelated entries first (`git restore --staged <paths>`), and if
 something unexpected still lands, report it and offer to split rather
 than staying silent.
5. **Hand off the switch** — activation is the human's call: `nh os switch`
   from the repo root. State plainly what you verified and what you did not.

**Restarting the consumers after a switch.** Two components, two mechanisms:

- The **gateway** (`hermes gateway`: Telegram, cron, headless consumers) is a systemd
  *user* unit: `systemctl --user restart hermes-agent.service`. Restart it after any
  switch that changed what it reads at startup — `config.yaml` (MCP launchers, models)
  or the `.env` credentials file.
- The **desktop app** is NOT a systemd unit: it is `hermes-desktop` (the profile
  binary), launched from the user's session shell (here: from viewport on tty1).
  Restart = quit + relaunch that command. `mcp__…` tools register only at app startup,
  so an MCP-launcher change becomes live in an open chat only after an app relaunch; the
  app's `hermes serve` child spawns the MCP bridge processes from the freshly realized
  config. Relaunching loses no conversations — sessions reopen from state.

Order for MCP-/env-affecting changes: switch → restart the user unit → relaunch the app.

**Restoring something the history removed** — a tool, a module, a setting —
is recover-and-adapt, not rewrite: find the last living version in git
(`git log -S`, then `git show <rev>:<path>`), splice it in assert-guarded,
and re-point its bindings at the current options instead of carrying the
retired module's internals. Recipe: `references/restoring-removed-config.md`.

## Upstream bugs: bump the pin, do not patch locally

When the misbehaviour is upstream Hermes — a desktop view, a gateway event,
a transcript read — the fix is a pin bump, not a local patch (the user asks
for exactly that). One input feeds both halves, the agent package and the
desktop package, so one rev moves both.

1. **Pick the rev.** Confirm the fix is on `main` (the tracking issue's state
   and merge date versus the current pin) and take the tip SHA from
   `GET /repos/NousResearch/hermes-agent/commits/main`. Pin the tip *at lock
   time*; main keeps moving, and commits landing while you build are not
   worth a second lock — report the delta instead.
2. **Edit the input to the full SHA** in `flake.nix`
   (`github:NousResearch/hermes-agent/<sha>`; a raw rev is deliberate, and
   `nix flake update` will not drift it), then re-lock only that input:
   `nix flake update hermes-agent`. `git diff flake.lock` must touch only
   that node.
3. **Diff the consumed build surface.** List upstream commits touching `nix/`
   since the old pin (`GET /repos/.../commits?path=nix/&since=<old rev
   date>`). Any local re-call of an upstream `nix/*.nix` file is a standing
   breakage risk: the file's argument list can change with no deprecation, and
   `pkgs.callPackage` cannot supply an argument upstream computes in its own
   `let` block. Read the new argument list against the call in
   `home/hermes.nix`; when upstream has absorbed the defect the re-call
   patched (the Electron headers workaround's reason disappeared once the
   build switched to nixpkgs' own `electron.headers`), delete the override and
   let `programs.hermes-agent.desktop.package` default to the package's
   `hermesDesktop` passthru instead of teaching a dead workaround a new
   argument. Triage procedure: skill `nixos-flake-maintenance`, flake-input
   section.
4. **Verify.** All three host toplevels evaluate against the new lock, then
   build both packages in the osb-work sandbox:

   ```
   osb-work run nix --dir /persistent/etc/nixos --timeout 3600 -- nix build --impure --no-link --print-out-paths --extra-experimental-features 'nix-command flakes' --expr 'let f = builtins.getFlake "/workspace"; hm = f.nixosConfigurations.nixos-desktop.config.home-manager.users.codebam; in [ hm.programs.hermes-agent.package hm.programs.hermes-agent.desktop.package ]'
   ```

   The agent half builds end to end there (sources, uv env, package). The
   desktop renderer's `tsc -b` aborts on the sandbox's memory limit (builder
   exit 134, V8 heap OOM — the sandbox has no memory knob): expected, not a
   signal about the pin. Say so and leave the desktop half to the host build
   the switch runs.
5. **Commit as soon as the change is verified, then hand off.** The human
   runs the switch and wants the commit early; extended mechanism analysis
   belongs in the report's caveats or after the handoff, never in front of
   it.
6. **A bump does not heal stored data.** Fixes that change how rows are
   written or flagged leave already-written rows alone (upstream does not
   backfill). Name which existing sessions keep the old broken state and
   offer the repair as a separate step.

Symptom-to-mechanism for transcript rows, the read/display semantics behind
"Result unavailable", and running the pinned desktop code offline:
`references/desktop-transcript-forensics.md`.

## Capability wiring (web backends, MCP, memory, secrets)

Same rules, different surfaces: web search/extract backends, MCP servers,
and memory flags are `settings` keys in `home/hermes.nix`; credentials flow
through `desktop/configuration/sops.nix`; fleet-shared services are defined
once in `home/agents.nix` and consumed through a shared import file (pattern:
`home/email-mcp.nix`). A credential that a shared service's LAUNCHER needs
(the email bridge's bearer) is exported by the launcher at runtime — a
`[ -r /run/secrets/<name> ]` test around the export, the old fallback left
intact — never through the `.env` template and never as an eval-time
`config.sops.secrets` reference, so a host that does not declare the secret
still evaluates and keeps its fallback. Full checklist — secret→`.env` wiring
(and the shared-launcher variant), backend selection precedence, MCP
registration and probing, memory flags and standing facts:
`references/tool-and-service-wiring.md`.

Three shape-deciding rules:

- **Built-ins beat skills for API capabilities.** Before adding a skill
  around an external API (search, extract, image gen, browser, TTS), grep
  the pinned store's `plugins/` — Hermes ships these as provider plugins
  selected through config keys, and a skill around the same API is a
  redundant worse copy (no caching, no capability routing, no visibility in
  `hermes doctor`).
- **Check the fleet before defining a service twice.** `home/agents.nix`
  registers the other harnesses (opencode, dsh, pi); anything shared — email
  bridge, memory graph, playwright — already has a definition and a naming
  convention there. Hermes renders MCP tools as `mcp__<server>__<tool>`,
  the same shape dsh uses, so guidance text can be shared verbatim.
- **Changing which of a provider's keys Hermes uses is a value swap, not a
  config key.** Numbered env siblings (`VAR_2`, …) seed the credential pool
  in name order and `fill_first` takes the first, so "use the other key"
  means crossing the placeholder values in the `hermes-env` template (the
  pool shape and the other harnesses stay untouched);
  `credential_pool_strategies` picks a rotation strategy, never an order.
  The wiring may already exist from an earlier change — read the template
  comments and `git log -S <secret-name>` before adding anything. Mechanics,
  the fallback-entry choice, and why no `hermes auth reset` is needed:
  `references/tool-and-service-wiring.md`.

## Model and reasoning keys

| Need | Key | Notes |
|---|---|---|
| Startup route | `model.default`, `model.provider`, `model.base_url` | `base_url = ""` clears a stale URL persisted by an earlier default so the provider's built-in endpoint wins. |
| Global effort | `agent.reasoning_effort` | Main loop only; ladder `none/minimal/low/medium/high/xhigh/max/ultra`; unknown value falls back to medium with a warning; `false`/`none`/`disabled` turns thinking off. |
| Per-model effort | `agent.reasoning_overrides.<model-id>` | Beats the global; spelling-tolerant; provider-prefixed keys are the most specific form. |
| Catalog metadata | `model_overrides.<provider>.<model>` | Only for capability data the catalogs get wrong or lack; models.dev and the live model list are consulted first. |

Depth — resolution order, wire clamping per provider, aux-task behaviour,
and the model ids each provider accepts on this box:
`references/model-and-reasoning.md`.

## Verification in-session

- **Format and lint from the host store.** The session container has no Nix
  daemon, but store binaries run:
  `/nix/store/*nixfmt*/bin/nixfmt --check <file>`,
  `/nix/store/*deadnix*/bin/deadnix --fail <file>`,
  `/nix/store/*statix*/bin/statix check <file>`. All three parse the file, so
  a clean run is real syntax evidence. Several nixfmt versions coexist in the
  store — run `--check` on an untouched file first as a control; the
  version that passes there is the one the tree is formatted with.
- **On a host shell the repo's own gates run — prove the artifact through the
  closure, never by mtime.** `nix build .#checks.x86_64-linux.lint` is the
  flake's lint check in one command; `nixos-rebuild build --flake
  .#nixos-desktop` evaluates and builds without activating. `ls -td
  /nix/store/*-<name>` does NOT name the newest artifact — store paths carry
  epoch mtimes, so the sort is arbitrary and readily lists a stale copy;
  prove what the built system ships with `nix-store -qR "$(readlink -f
  result)" | grep <name>`. Then exercise the built script itself: copy it out
  of the store, `sed` any absolute path it reads (`/run/secrets/<name>` → a
  `/tmp` fake), and run both branches (input present → exported; absent →
  fallback intact) before claiming the wiring works.
- **A settings-only change cannot fail option eval** (the type is free-form),
  but a wrong model id or provider still ships a broken default — confirm the
  id against the pinned catalog or `https://models.dev/api.json`.
- **Verify a settings merge with a dirty-tree eval** — evaluation only, no
  build, so it is allowed on a tree the agent just changed:
  `nix eval --impure --json --expr 'let f = builtins.getFlake
  "/persistent/etc/nixos"; in f.nixosConfigurations.nixos-desktop.config
  .home-manager.users.codebam.services.hermes-agent.settings'`. The service
  is a **home-manager** module: `config.services.hermes-agent` does not exist
  at system level (errors `attribute 'hermes-agent' missing`). `systemd.user`
  units live under the same `home-manager.users.<user>` root; the sops
  template stays under system `config.sops.templates."hermes-env"`. The
  rendered JSON shows exactly what lands in config.yaml. **But a selective
  eval is lazy and is not the final gate**: values only forced by the build
  (e.g. a string spliced into an instruction-file derivation, an attribute
  a consumer reads in another module) stay unchecked, and a missing export
  can pass this eval and then fail `nh os switch`. Finish with a full-force
  eval of `...config.system.build.toplevel.drvPath` — it forces the whole
  configuration graph and is what the build actually gates on. On a host
  shell that is evaluation and instantiation only (~1 min, no builders run,
  staying within the no-build-on-agent-touched-trees rule). From the session
  container's redirected store it is NOT completable in-session: the eval
  must realize a from-source bootstrap (mes) that no reachable cache serves —
  with `--option max-jobs 0 --option extra-substituters
  'http://nixos-desktop:5000 https://cache.nixos.org'` it fails fast with
  `unable to start any build` (source tarballs substitute; mes does not).
  When that happens, report the full-force eval as attempted-not-completed
  and leave the gate to the user's `nh os switch`. Evaluation needs a writable store: plain
  `nix eval` in the sandbox dies with `remounting /nix/store writable:
  Operation not permitted`, so this is normally a host-shell/`osb-work` gate.
  A **redirected local store** is the sandbox escape hatch —
  `nix --store 'local?store=/tmp/nixstore&state=/tmp/nixvar&log=/tmp/nixlog'
  --option build-users-group '' --option sandbox false eval --impure ...`
  evaluates the dirty flake here (a `--store /tmp/root` form instead forces
  sandboxing, which the container cannot do), and
  `--option extra-substituters 'http://nixos-desktop:5000'` reaches the
  host's own binary cache over the tailnet. **Stage new files before
  evaluating:** a git flake's source copy omits untracked files, so an eval
  of a fresh module dies with `getting status of '…-source/<file>': No such
  file or directory` until the file is `git add`ed — the failure is the
  copy, not the config. Two flag gotchas in the store's
  Lix (2.95.2): `--impure`, `--no-write-lock-file` and `--override-input` are
  *subcommand* flags (`nix eval --impure …`), not global ones — before the
  subcommand they die with `unrecognised flag`; and there is no
  `--eval-store`, so `builtins.fetchTarball` can still resolve against the
  host's `/nix/store` copy of a source and then report it as "not in the Nix
  store" (fetch the tarball with curl, extract, `nix store add-path` it, and
  import that path instead). Two limits to report rather than
  fight: ~10 flake inputs fetched from GitHub can hit HTTP 429 (override one
  with `--override-input <name> path:<local extract>` when it does), and the
  locked nixpkgs rev's bootstrap toolchain is often on *no* reachable cache,
  so instantiation works while a real build does not. When the eval cannot be
  run at all, report it as not run instead of dressing up parse/lint as one.
- **A plugin's text can be probed byte-exact before any build.** The plugin
  text is a `writeTextFile` derivation input: pull it out with
  `osb-work ... -- base64 -w0 <built>/__init__.py`, diff against a local
  extraction, and/or import the byte-identical copy in the pinned venv
  (`agent.terminal_env_registry.register_provider` plus the real
  `tools.terminal_tool` helpers) to exercise core keying and env semantics
  without a switch. `osb-work start` / `exec` / `stop` keeps one sandbox
  alive when one step's output (a build path) feeds the next. Evaluation
  alone is enough for the text itself: `nix derivation show <src.drv>` lists
  the `writeTextFile` inputDrv, and that drv's `env.__json` (structured
  attrs) carries `text` in full — dump it and diff against the tested
  source; for an interpolated module the only expected delta is the
  `${...}` constants, which the same dump then shows resolved.
- **`hermes doctor` is the non-interactive status surface** — it prints the
  active web search/extract providers, enabled toolsets, and gated features.
  `hermes tools` refuses non-TTY runs, so unlike `hermes config get <section>`
  it is not usable from an agent session.
- **The full build gate (`nixos-rebuild build`, `osb-work`) may be
  unreachable from the session container** (`osb-work`'s server listens on
  the host loopback; `osb-work list` still prints the sandbox catalog in the
  container — a static read, no server call — so it never proves
  reachability; probe with a real `run`/`start` and expect
  connection-refused when the server is out of reach). When it is, do not
  invent a result: report exactly what was verified, name the gap, and leave
  the build to the user's `nh os switch` (which builds). When the session
  runs on the host shell (the sandbox-fallback notice), `osb-work` is
  reachable — build just the changed package in the container store and
  compare it with the host eval's `.drvPath`:

  ```
  osb-work run nix --dir /persistent/etc/nixos --timeout 1200 -- nix build --impure --no-link --print-out-paths --extra-experimental-features 'nix-command flakes' --expr 'let f = builtins.getFlake "/workspace"; hm = f.nixosConfigurations.nixos-desktop.config.home-manager.users.codebam; in builtins.head (builtins.filter (x: x.name == "<pkg>") hm.home.packages)'
  ```

  Identical hashes mean the container built exactly the derivation this
  tree pins; the sandbox store is ephemeral, so the successful build —
  whose checkPhase runs `bash -n` + shellcheck for a
  `writeShellApplication` — is the evidence.
- **A `writeShellApplication`'s composed script is readable without a
  build.** Eval the derivation's `.text` (the same flake → `home.packages`
  → filter-by-name expression) — it returns the whole script: shebang,
  `set -o errexit/nounset/pipefail`, the runtimeInputs PATH, then the
  body. `bash -n` plus shellcheck on that text are the build's own
  checkPhase, so they can run before any store build.
- **An env/credential change is live only when the file AND the process agree.**
  `$HERMES_HOME/.env` is written at activation and read at process start —
  written as a fresh `install` of the module's `environment` attrset plus the
  appended sops template, so a value written into it at runtime (a `/sethome`,
  a `hermes config set`) does not survive the next activation; pin durable
  values in the module (`environment` for non-secrets, the sops template for
  secrets). Verify by comparing its slots against `/run/secrets/<name>` as equality
  booleans (never print values) and the file's mtime against the consumers'
  start times (`systemctl --user show hermes-agent.service -p
  ExecMainStartTimestamp`; the desktop process). File older than the commit that
  changed the template = the switch has not run; file newer than a consumer =
  restart it. Never check `/proc/<pid>/environ` for these values — it is the
  exec-time snapshot, and Hermes loads `.env` in-process (dotenv), so they never
  appear there; `hermes auth list` shows the pool's structure/order only, not
  values. Recipe: `references/tool-and-service-wiring.md`.

## Pitfalls

- **A file-tool write that reports a post-write verification failure may
  have left the target truncated (0 bytes).** On this backend that was a
  bug, not a boundary: the sandbox transport embedded stdin as a heredoc
  the writer never received. `1c251f6` fixes it — the payload is staged
  through the container files API and the command runs with `< file`.
  Its sibling `43b8d84` fixes the READ side: the executor appended a
  newline to every output event, and this SDK already sends blank lines
  with theirs, so every blank line in command output appeared twice —
  `read_file`/`search_files` returned inflated content and shifting line
  numbers, and `patch` baked its doubled view into files while reporting
  "the patch did not persist" (the edit had in fact landed). Until both
  commits are switched in, treat tool-reported file state as suspect:
  settle sizes and content with `awk` / `sed -n l` / `git diff` in the
  container, never blind-retry a failed write, and `git restore` a
  zero-byte target. After the switch the tools are byte-exact and a hash
  failure is a genuine error.
- **`web_extract` on `api.github.com` can drop the `?ref=<tag>` query and
  serve the default branch** — the returned URLs say `ref=main`. A listing
  from main can show files that do not exist at the pinned tag. Use `curl`
  from the container plus `python3/json` to read the API, and check the ref
  you actually got.
- **`/nix/store` copies of the Hermes source may lag the flake pin** (old
  versions sit alongside new ones). Check the version in `pyproject.toml`
  before trusting a copy, and prefer the tagged tarball for anything that
  changed recently.
- **Setting the global effort is a fleet-wide decision, not a per-model
  one.** It applies to the main loop on every route (each route clamps onto
  the levels it accepts) and to fallbacks; auxiliary tasks keep their own
  per-task effort. They are separate keys — pick deliberately.
- **A committed config change does not touch running sessions.** Open
  chats, including a desktop tab, keep their session model until reset or
  replaced by a new session. MCP-tool registration and MCP-launcher paths are read at
  process start, so making a wiring change live for a running consumer means restarting
  it — which consumer and how is the restart note under Procedure.
- **Removing a key from the flake does not remove it from the live
  document.** The activation merge is add/override only, so a key an
  earlier activation wrote — a dropped provider under `providers.*`, say —
  survives every later switch and keeps displaying (desktop picker
  included). Pair every removal with an idempotent activation-time prune:
  `home/agents.nix`'s `dshCrofCleanup` / `hermesCrofCleanup` pattern — `yq
  -i 'del(<dotted path>)'` on the live file, ordered after that harness's
  setup entry (`dshSettings` / `hermesAgentSetup`) and guarded with an
  existence check (`[ -f "$HOME/.hermes/config.yaml" ]`): the prune runs on
  every host that imports the module, but the document only exists where the
  setup entry created it, and `yq -i` errors on a missing file — a missing
  document must not fail the activation (create/clean pairs stay symmetric
  across hosts). The same merge rule
  applies to dsh's `settings.yaml`; `hermes-agent`'s own fragment for this
  host is `/nix/store/*-hermes-config.yaml` — the realized one referenced
  by `hermesAgentSetup` names the tree the last switch actually built.
- **Native memory is off on this host by design, and XERJ is the shared
  memory.** The always-on facts live in `home/hermes.nix`
  (`agent.environment_hint` / `coding_instructions`); durable facts live in
  the XERJ MCP server (`home/xerj.nix` → `mcp__xerj__xerj_memory_*`,
  namespace `default`), not `MEMORY.md` / `USER.md` (both disabled via
  `settings.memory.*`). The older `agent-memory` MCP/provider entries are
  retired and pruned at activation in `home/hermes.nix`.
- **Disable unwanted bundled skills via `settings.skills.disabled`; delete
  legacy/optional copies via `home.activation` with `chmod u+w`.**
  `skills.disabled` hides named skills from `<available_skills>`,
  `skills_list`, `skill_view`, and slash commands, survives bundled skill
  re-syncs, and is replaced whole by Nix on every activation (no drift).
  `hermes-agent` is in `ESSENTIAL_SKILLS` and is silently stripped from
  `disabled` — never promise to disable it. Entries match declared `name` or
  qualified `load_name` (`category/name` ONLY when a same-tier duplicate
  exists; on a host with a single copy `load_name` is bare `name`, so use
  bare `name` to disable across hosts). When deleting legacy/optional skill
  dirs from `$HERMES_HOME/skills/`, older `/nix/store`-synced copies keep
  read-only (`0555`) permissions that make `skill_manage(action='delete')`
  fail with `PermissionError` — remove them idempotently in a
  `home.activation` entry (`chmod u+w` parent + `chmod -R u+w` target before
  `rm -rf`, then `rmdir --ignore-fail-on-non-empty` on emptied categories).
  Full procedure: `references/tool-and-service-wiring.md`.
- **A memory provider is the only way to make recall automatic, and it has
  to be an entry-point package.** `settings.memory.provider` selects one
  external provider by name; a *directory* plugin is discovered under its
  `nix-managed-` symlink, so it can never match that name — install the
  provider through `extraPythonPackages` with a
  `hermes_agent.memory_providers` entry point, built with the venv's own
  interpreter (`services.hermes-agent.package.python.pkgs`). Nothing enforces
  that: `pythonPath` is `lib.makeSearchPath sitePackagesPath
  (python.pkgs.requiredPythonModules extraPythonPackages)`, and nixpkgs'
  `hasPythonModule` keeps only derivations whose `pythonModule` IS the venv's
  interpreter — one built from another family (a `python312Packages` package
  under a 3.14 venv) is dropped from PYTHONPATH silently, the wrapper still
  carries a PYTHONPATH block, and Hermes reports "⚠ Memory provider
  '<name>' is configured but not installed and not in the plugin catalog".
  Prove it with `provider_present(name, HERMES_HOME)` under each build's
  PYTHONPATH, not by reading the wrapper. Providers load
  independently of `memory_enabled`, get `prefetch()` / `queue_prefetch_all()`
  around every turn, and get **no** background-review fork (that nudge is
  gated on the native store), so any review cadence has to ride the
  provider's own prefetch output. Live shape: `home/hermes-agent-memory.nix`.
- **The nix install must seed pm's tool facts, or every launch cries
  "install out of sync".** `pm.check()` runs on every dispatch and compares
  each required package in `pm/lock.json` against
  `$HERMES_HOME/tools/facts.json`; the early return only holds while that
  file does not exist, so the first lazily-installed package (chromium, for
  the browser tool) makes every later launch print "install out of sync
  (ffmpeg …; node …; npm …; ripgrep …) — this nix-managed install must
  rebuild the artifact to fix" — a rebuild that cannot fix it, because the
  nix build ships those tools on the wrapper's PATH and never writes facts.
  Fix it with data, not a patch: symlink each tool into the store as
  `<name>-<version>-<target>` and merge its row (`entry`, `version`,
  `target`, `artifacts` = the lock's sha256 list, `env.PATH`) into
  facts.json at activation, preserving pm's own rows. Verify by running
  `pm.check()` with `HERMES_RUNTIME_DIR` pointed at a copy of the store
  before and after — the seeded copy returns `[]`. Live shape:
  `home/hermes-pm-facts.nix`; keep the activation value a single derivation
  call, since an inline snippet carrying several store paths trips Nix's
  211-character store-name limit through toFile reference naming.
- **A plugin terminal backend that mounts a workspace must be
  session-isolated.** Core keys the container cache by the ambient session
  context (`tools.terminal_tool._resolve_container_task_id` ->
  `_current_session_key()`), and a dispatching turn that lacks it collapses
  to the shared `"default"` slot — a session then runs its commands in
  another workspace's container ("the container has the wrong repo
  mounted"). The lever is plugin-side, not a core patch: declare
  `session_isolated_when_nonpersistent` on the provider and set
  `terminal.container_persistent: false`; core keys by the explicit
  per-turn task id, containers go one-per-session, the env's
  `_session_scoped` marker (docker's precedent) keeps the per-turn teardown
  from reaping them, and `terminal.lifetime_seconds` decides the
  idle-destroy window (session close destroys immediately). Live shape:
  `home/hermes-opensandbox.nix` + `home/hermes.nix`.
- **An empty capability key in generated `config.yaml` is not absence.**
  Selection falls through the availability walk next, and env vars count:
  this host exports `SEARXNG_URL` via `home.nix` sessionVariables, so the
  self-hosted SearXNG is the live search backend with no `web.*_backend` key
  set. State current routing from `hermes doctor` and the per-call provider
  lines in `~/.hermes/logs/agent.log`, never from the empty key.
- **User directory plugins (`extraPlugins`) are opt-in — enable them
  idempotently and gate with `hermes plugins validate`.**
  `services.hermes-agent.extraPlugins` only symlinks
  `$HERMES_HOME/plugins/nix-managed-<name>`; unlike `kind: model-provider`,
  a `kind: standalone` user plugin does not load until its name is listed in
  `plugins.enabled`. Do not set `settings.plugins.enabled` in Nix (list
  merge overwrites the whole array and wipes plugins enabled interactively);
  instead add an idempotent `home.activation` entry after
  `["writeBoundary" "hermesAgentSetup"]` (guarded with `[ -f "$cfg" ]`) that
  appends the name via `yq -i '.plugins.enabled = ((.plugins.enabled // []) | if any_c(. == "<name>") then . else . + ["<name>"] end)' "$cfg"`.
  Validate both the source dir and the built store output with
  `hermes plugins validate <dir>` before committing: it runs `register(ctx)`
  in isolation and enforces manifest declarations (`provides_tools`,
  `provides_hooks`, `provides_middleware`), config schema, built-in tool
  collisions, and public-API-only imports (private `tools.*` imports warn
  and break `plugins.isolation: host`).
- **A key that exists in `secrets.yaml` is not wired.** It must be declared
  under `sops.secrets.<name>` and referenced in the `hermes-env` template by
  the env-var name Hermes actually resolves (read the name from the pinned
  source). Verify the live file by listing names only —
  `cut -d= -f1 ~/.hermes/.env` — never print values.
- **Test a tool that writes or pushes against a throwaway copy of its
  destination.** Copy the destination (a work tree, a repo), strip the
  remote (`git remote remove origin`), run the tool with its override
  pointed at the copy and `--no-push` where offered, and confirm the real
  destination is untouched (`git status`) before reporting. A test run of
  a backup tool must not be able to reach the real repository.

## Handoff shape

The expected deliverable is: change committed, the exact switch command, and
one line each on what was verified versus what was not. New sessions pick up
the new default after the switch; say so rather than implying a live change.
