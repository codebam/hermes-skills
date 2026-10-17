# dsh credentials, routes, and settings — depth

Depth for `dsh-config`; SKILL.md carries the rules, this file the worked
patterns and the evidence trail.

## Adding another key to dsh's environment (the loadDshKey pattern)

- Shared agent keys stay in the shared loader (`loadKey`); dsh extras go in
  the dsh-specific loader (`loadDshKey`), which chains the shared one. Keep
  extras dsh-scoped — other agents read `OPENCODE_API_KEY` only and must not
  silently gain a second subscription.
- Guard the read so hosts without the secret still launch — shape:

```sh
. /nix/store/...-agent-load-env              # the shared loader
if [ -r /run/secrets/<secret-name> ]; then
  OPENCODE_API_KEY_2=$(cat /run/secrets/<secret-name>)
  export OPENCODE_API_KEY_2
fi
```

- A new launch path is not done until it sources the dsh loader: check
  wrappers, systemd ExecStart scripts (services get no interactive env), and
  remote-host wrappers (the loader must exist on that host too).
- After editing, grep the tree for the loader name (`grep -rn loadDshKey
  --include='*.nix'`) and confirm no dsh path still sources bare `loadKey`.

## Credential resolution (dsh-credentials / dsh-credentials-local)

Per operation, first hit wins: launch environment → credential stored
through the credentials service → project `.env` → harness-home `.env`.
Empty string = absent. Launch-env-supplied values are read-only in the
Models UI (edit the secret, not the UI). One reference per route; no pool,
rotation, or failover — when a subscription is spent the route keeps using
it until its `apiKeyEnv` changes.

## Route schema notes (dsh-llm-pi-ai)

- `apiKeyEnv` is one env-name string; re-pointing a route = editing it.
- Catalogs attach by provider key — routes cannot borrow another provider's
  catalog; a mixed-protocol catalog dsh cannot hand-declare is served as
  dedicated single-model routes.
- Opencode-backed routes pair with the `dsh-opencode-session` plugin — check
  the profile's plugin list when opencode requests misbehave.

## "settings.yaml disappeared" — the 0.2.x import cycle

`dsh-settings` `SettingsForms.importLegacyDocument` imports the legacy root
document into the FIRST profile that boots, then renames it
`settings.yaml.imported`. Routes and settings then live in
`~/.dsh/profiles/<profile>/cordis.patch.yml`. Repo activation rewrites
`~/.dsh/settings.yaml` from `dshSettings`, so a switch re-arms the import —
the designed cycle, not data loss. Audit trail when verifying: the
`.imported` file's mtime, the first-booting profile's journal, and the
profile's `cordis.patch.yml`.

## Verification recipes

- `dsh --dump-config` — composes the full config without booting; find the
  row for the declaration you changed.
- Build the launcher derivations (targeted realisation — see
  `osb-work-nix-builds` references) and read the generated scripts.
- Loader simulation on the host: source the built loader with the real
  `/run/secrets` present; assert both refs are non-empty and distinct —
  print lengths only, never values.
