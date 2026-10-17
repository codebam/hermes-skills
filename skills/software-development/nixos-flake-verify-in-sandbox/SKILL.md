---
name: nixos-flake-verify-in-sandbox
description: Use when verifying NixOS flake edits from the sandbox.
version: 1.0.0
metadata:
  hermes:
    tags: [nixos, flake, evaluation, verification, opensandbox, nginx, acme]
    related_skills: [declarative-hermes-config]
---

# Verifying NixOS flake changes from the sandbox

## When to Use

- Any edit to `/persistent/etc/nixos` that has to be checked before the human's
  `nh os switch`, when the session shell is an OpenSandbox container.
- A domain, vhost or certificate change (nginx, ACME, Cloudflare DNS) — the
  shape of "is this still being issued/hosted" questions.
- Backing the repo's `lint` check (deadnix + statix) and `nix fmt`.
- Not for Hermes config changes specifically: `declarative-hermes-config` owns
  those and documents the same eval gate in more depth.

Applies to `codebam/nixos` (`/persistent/etc/nixos`), and to any flake checked
from a Hermes/dsh OpenSandbox container: there is no Nix daemon, `/nix/store` is
mounted read-only, and `osb-work` cannot reach its server (host loopback :8090,
connection refused). `nixos-rebuild build` is impossible — evaluate and lint
instead, and say plainly which checks you ran.

## Lint and format (no daemon writes needed)

The devShell tools are already realized in the mounted store; glob them rather
than building a shell:

```sh
DEADNIX=$(ls -d /nix/store/*-deadnix-*/bin/deadnix | head -1)
STATIX=$(ls -d /nix/store/*-statix-*/bin/statix | head -1)
NIXFMT=$(ls -d /nix/store/*-nixfmt-1*/bin/nixfmt | head -1)

$DEADNIX --fail .          # the flake's lint check
$STATIX check .
$NIXFMT --check path/to/file.nix   # nixfmt is what nixfmt-tree (nix fmt) runs
```

`nix-instantiate --parse` does **not** work here ("remounting /nix/store
writable: Operation not permitted"); the three tools above parse the file, so a
syntax error still shows up. Format only `.nix` — nixfmt-tree leaves markdown
and other files alone.

## Evaluate the real flake (dirty tree, no daemon)

A redirected local store plus an impure path flake evaluates the working tree:

Start EVERY diverted-store nix command in the session with the cache isolated
(`XDG_CACHE_HOME=/tmp/nixcache`, verified: the fetch cache follows it), or the
fetches poison the shared `~/.cache/nix/fetcher-cache-v1.sqlite` (see the
fetch-cache-poisoning bullet under limits — this has leaked into the human's
`nix flake update` and cost a repair):

```sh
cd /persistent/etc/nixos
mkdir -p /tmp/osbstore /tmp/nixcache
export XDG_CACHE_HOME=/tmp/nixcache
nix eval --store /tmp/osbstore --extra-experimental-features 'nix-command flakes' \
  --json --impure --apply 'builtins.attrNames' --expr \
  '(builtins.getFlake (toString /persistent/etc/nixos)).nixosConfigurations'
```

First run downloads the locked inputs (codeload tarballs, a few hundred MB into
/tmp/osbstore); later runs take seconds. Query the options that matter via
`--apply` on `config.services.nginx`, `config.security.acme.certs`,
`config.systemd.services`, … rather than the whole toplevel — see limits below.

`builtins.attrNames` on `config.home-manager.users.<user>.home.activation` only
proves the attribute set evaluates; it does NOT force the entry text. Extract
`.data` (and `.after`) of the entries you changed — that forces the scripts and
every derivation they interpolate (e.g. a `writeText` payload) through
evaluation. Home-manager-scoped options (`services.hermes-agent`) resolve under
`<nixosConfig>.config.home-manager.users.<user>`, not `config.<name>`.

The state/log-split form evaluates too —
`--store 'local?store=/tmp/nixstore&state=/tmp/nixvar&log=/tmp/nixlog'` with
  `--option build-users-group '' --option sandbox false` — useful when a build is
  attempted; keep every eval on the one store you already fetched into, and keep
  the session under `XDG_CACHE_HOME=/tmp/nixcache` so the shared fetch cache
  stays clean.

## Read a generated file without building it

`pkgs.writeText`/`writeTextFile` derivations keep their content in a `text`
attribute, so a generated config can be read at eval time:

```sh
nix eval --store /tmp/osbstore --extra-experimental-features 'nix-command flakes' \
  --raw --impure --expr '(builtins.getFlake (toString /persistent/etc/nixos))
    .nixosConfigurations.nixos-desktop.config.environment.etc."nginx/nginx.conf".source.text'
```

(`config.services.nginx.config` is an empty string in current nixpkgs — use the
`environment.etc` source above.)

## Known limits — report, do not paper over

- **Diverted-store fetches poison the human's shared fetcher cache** (leaked
  twice into the human's `nix flake update`; fixed 2026-10-09 by purging 54 rows).
  Every fetch
  run under `--store 'local?store=/tmp/nixstore&state=/tmp/nixvar&log=/tmp/nixlog'`
  is recorded in `~/.cache/nix/fetcher-cache-v1.sqlite` with its `path` column
  pointing into `/tmp/nixstore`; rows for rev-pinned inputs are `immutable=1`, so
  they never expire. Days later, a real-store fetch that resolves the same input
  rev reuses the row and dies with `path '/tmp/nixstore/<hash>-source' is not in
  the Nix store` — e.g. the human's `nix flake update` or the flake evaluation
  inside `nixos-rebuild`, with no diverted store in sight. End every
  diverted-store session by purging (`sqlite3` CLI is absent — use python):
  `DELETE FROM Cache WHERE path LIKE '/tmp/nixstore/%'` — or isolate the
  session's cache up front with `XDG_CACHE_HOME=/tmp/nixcache` (verified: the
  fetch cache follows XDG_CACHE_HOME, leaving the shared one untouched).
- **No builds.** With `--store <dir>` nix auto-enables the sandbox for a diverted
  store and the container lacks the kernel namespaces; builds fail with
  "Sandboxing is enabled due to using a diverted store…" (and
  `build-users-group nixbld` does not exist). Anything requiring a build is out.
- **Toplevel instantiation trips eval-time IFDs.** `config.system.build.toplevel.drvPath`
  forces `builtins.readFile "${pkgs.agent-browser}/skills/..."` (home/agents.nix)
  and stylix's base16-schemes — real builds of packages that may be on no
  reachable cache. Verify the options you changed and state that the toplevel
  drvPath was not instantiated.
- **`getent hosts <name>` can fail for names that do resolve** (no resolver in the
  container). Check DNS over DoH instead — `Status: 3` is NXDOMAIN:
  `curl -s -H 'accept: application/dns-json' 'https://cloudflare-dns.com/dns-query?name=<name>&type=A'`.
- **"Before" evidence is in the mounted store**: `/nix/store/*-nixos-system-nixos-desktop-*/etc/systemd/system/`
  and `/nix/store/*-nginx.conf` show what the running system still ships.
- GitHub flake-input fetches can hit 429 without a token; retrying later or
  `--override-input <name> path:<local checkout>` works around it.

## Repo rules that still apply

Never `nh os switch`/`nixos-rebuild switch|boot|test` — report and let the human
activate. Say what you built/evaluated to check the change.
