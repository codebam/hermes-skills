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
document once into the ACTIVE profile (whichever boots first while the file
exists), writing each section into the entry of the same id, then renames it
`settings.yaml.imported`. Routes and settings then live in
`~/.dsh/profiles/<profile>/cordis.patch.yml`. Repo activation rewrites
`~/.dsh/settings.yaml` from `dshSettings`, so a switch re-arms the import —
the designed cycle, not data loss. The write needs a writable patch: a store
symlink cannot take it, and the section silently stays only in the renamed
file. Audit trail when verifying: the `.imported` file's mtime, the profile's
`cordis.patch.yml`, and `dsh --profile <name> --dump-config`.

## Provider routes in a managed profile patch

Profiles whose `cordis.patch.yml` is a home-manager symlink must carry the
routes in the patch content, rendered from the same `dshSettings` document
so the two cannot drift:

```nix
dshProfilePatch = pkgs.runCommand "dsh-profile-patch.yml" { nativeBuildInputs = [ pkgs.yq-go ]; } ''
  cat ${pkgs.writeText "dsh-profile-patch-core.yml" dshProfilePatchCore} > $out
  {
    printf '%s\n' \
      '- id: llm-pi-ai' \
      "  name: '@deepseek-ai/dsh-llm-pi-ai'" \
      '  config:'
    ${pkgs.yq-go}/bin/yq '.llm-pi-ai' ${dshSettings} | ${pkgs.gnused}/bin/sed 's/^/    /'
  } >> $out
'';
```

Ship it with `home.file."<path>".source = dshProfilePatch;` — `.text` takes a
Nix string and cannot take a derivation. Use `cat > $out`, never
`cp store-file $out`: `cp` preserves the store's 0444 mode and the next
append dies with "Permission denied".

Check the composed row, not the file: `dsh --profile dsh-tui --dump-config`
must show `- id: llm-pi-ai` with its `providers`. In the TUI, `/model`
renders provider tabs in terminal width order and clips the rest — `Tab`
cycles them, so a short tab strip is not evidence of a missing provider.

## Verification recipes

- `dsh --dump-config` — composes the full config without booting; find the
  row for the declaration you changed.
- Realise the launcher derivations (a host `nix build` after review) and read
  the generated scripts.
- Loader simulation on the host: source the built loader with the real
  `/run/secrets` present; assert both refs are non-empty and distinct —
  print lengths only, never values.
