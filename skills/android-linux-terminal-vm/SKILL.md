---
name: android-linux-terminal-vm
description: Use when working on the droid@debian Linux Terminal VM.
version: 1.0.0
author: Hermes Agent
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [android, linux-terminal, debian, home-manager, ssh, tailscale]
    related_skills: [nixos-flake-verify-in-sandbox]
---

# Android Linux Terminal VM (`droid@debian`)

The phone's Linux Terminal app runs its own aarch64 **Debian 13** VM: user `droid`, host `debian`, reached as `ssh droid@debian` over tailscale (MagicDNS resolves; it answers on the tailnet). Passwordless sudo, nix 2.35 with flakes already on via `/etc/nix/nix.conf.d/`. It is **not NixOS** — only the user environment is managed.

## When to Use

- Provisioning, updating, or debugging the phone's Linux Terminal VM (`droid@debian`).
- SSH to or from the VM stops authenticating, or a home-manager switch may have disturbed `~/.ssh`.
- Adding a managed key, a sops entry, or a new tool to the VM's profile.

Provisioning lives in `codebam/nixos` as the standalone target `homeConfigurations."droid@debian"` → `droid/home.nix`. Update flow on the VM:

```
cd ~/nixos && git pull --ff-only && nh home switch
```

Over a non-interactive ssh, prefix `export PATH=$HOME/.nix-profile/bin:$PATH` — the profile is not sourced for remote commands. `nh` finds the flake via `programs.nh.flake`.

## Traps (each one cost real downtime)

- **`authorized_keys` must be a real file, never a store symlink.** sshd StrictModes refuses any path through `/nix/store` (mode 1775, group-writable) —
  `Authentication refused: bad ownership or modes for directory /nix/store`.
  A `home.file.".ssh/authorized_keys"` entry symlinks the keys into the store and locks the VM out on the next switch. The profile installs the file from an activation script (`home.activation.droidAuthorizedKeys`) instead. Diagnose with `sudo journalctl -u ssh`.
- **fish is the login shell.** `ssh droid@debian 'script'` is parsed by fish; compound commands go through `bash -s <<'EOS' … EOS` or `bash -c '…'`.
- **The VM suspends when the Terminal app is backgrounded.** Long remote work must survive disconnects: write a script, launch `setsid --fork script.sh > log 2>&1 < /dev/null`, poll the log. A foreground ssh holds the build and dies with it.
- **NixOS hosts run nushell** — far-side commands like `echo $(hostname)` explode; use plain commands or carefully-quoted `bash -c`.

## Managed keys (both directions)

- VM keypair `~/.ssh/id_ed25519` (fp `SHA256:dHrJQnHiK41Aq2+bb6qO1DqsPMeBeRY3DAaVvONovg8`); public half in the fleet list in `modules/users/default.nix`; private half in `secrets/secrets.yaml` under `droid-ssh-key`. After a VM wipe: restore the key from sops.
- Phone → desktop: profile-written `~/.ssh/config` (`Host nixos-desktop` → user `codebam`); the desktop authorizes the VM key only after its own `nh os switch`.
- Desktop → phone: the activation-installed `authorized_keys` (desktop key).

## Editing `secrets/secrets.yaml` (sops 3.x + age-plugin-yubikey)

```
export SOPS_AGE_KEY_FILE=/etc/nixos/secrets/identities/yubikey-5c.txt
jq -Rs '.' <key-file> > /tmp/v.json        # value must be a JSON-encoded string
sops set --value-file secrets/secrets.yaml '["<name>"]' /tmp/v.json
sops -d --extract '["<name>"]' secrets/secrets.yaml | cmp - <key-file>   # verify bytes
```

`--value-file` is a **boolean** flag — `sops set <file> <index> <value-file-path>`; passing the path positionally gives "Invalid set index format". Rehearse on a throwaway copy in `/tmp` first.

## Verifying format strings / prompts without a shell restart

Starship format strings are fragile through nix escaping: `"\$…"` unescapes to a bare `$(…)`, which starship rejects ("expected variable_name" in the character module). Check with:

```
~/.nix-profile/bin/starship prompt 2>&1 1>/dev/null    # empty = clean
```

and compare the generated `~/.config/starship.toml` against a working host's (the fleet's bytes live in `home/programs.nix`).
