---
name: nixos-xdg-default-apps
description: Use when links or files open in the wrong app on NixOS.
version: 1.0.0
author: Hermes Agent
license: MIT
metadata:
  hermes:
    tags: [nixos, xdg, mimeapps, desktop-entry, portal, default-browser]
    related_skills: [nixos-flake-maintenance]
---

# NixOS XDG default applications

Which app opens a link, a file, or a folder is decided by desktop-file ids in
`mimeapps.list`, not by package names. The repo declares intent in
`/persistent/etc/nixos/home/xdg.nix` (`xdg.mimeApps.defaultApplications` plus
`xdg.desktopEntries.*`) and portal wiring in `modules/system/xdg.nix`
(`xdg.portal.*`).

## When to use

- A link clicked in Ghostty/a terminal/another app opens the wrong browser.
- A file type or folder opens in the wrong program, or the default "drifts"
  after a rebuild while the config still looks right.
- Adding, replacing, or debugging a default handler or a custom desktop entry.

## Procedure

1. **Live ground truth first, before reading any config.**

   ```
   xdg-settings get default-web-browser
   xdg-mime query default x-scheme-handler/http
   xdg-mime query default x-scheme-handler/https
   xdg-mime query default text/html
   echo "BROWSER=${BROWSER:-<unset>}"
   ```

   `BROWSER` set would override everything (xdg-open honours it ahead of
   mimeapps); unset is the normal state here.

2. **Read the declarative intent.** `grep -rn 'mimeApps\|defaultApplications'`
   over the repo — `home/xdg.nix` is the report. Check
   `modules/system/xdg.nix` for `xdg.portal` while you are there.

3. **Compare, then branch.** Live answer == configured id means the handler
   works and the fault is elsewhere (app-level setting, portal, `BROWSER`). If
   they differ, the configured id is not resolving — go to step 4, do not go
   hunting for a "system override".

4. **Prove every id you name is an installed desktop file.** Desktop-file ids
   are not package or attribute names. List the candidates with
   `search_files(pattern='*chrom*', target='files', path=<dir>)` on each
   applications dir, or in one shot:

   ```
   for d in /run/current-system/sw/share/applications \
            /etc/profiles/per-user/$USER/share/applications \
            ~/.nix-profile/share/applications \
            ~/.local/share/applications; do
     echo "-- $d"; ls "$d" 2>/dev/null | grep -iE 'chrom|firefox|terminal'
   done
   readlink -f /etc/profiles/per-user/$USER/share/applications/<id>.desktop
   ```

   `readlink -f` names the owning package, which settles which package ships
   the entry. Easier: run `scripts/probe-default-handler.sh <mime> <id>` — it
   reports whether the id is installed and what actually resolves.

5. **Confirm the mapping with an isolated probe** instead of guessing at
   fallback order: a throwaway `XDG_CONFIG_HOME` holding a one-line
   `mimeapps.list`. Run it twice, bogus id vs candidate id, and the difference
   is the proof. See `scripts/probe-default-handler.sh`.

6. **Fix in the repo and comment the id.** Put a one-line note next to the
   entry saying the id is not the package name, so a later cleanup does not
   "correct" it back.

7. **Rebuild — a live edit cannot stick.** Home-manager writes
   `~/.config/mimeapps.list` and `~/.local/share/applications/mimeapps.list`
   as symlinks into the `home-manager-files` store path (read-only, mode 0444
   targets), so `xdg-settings set ...` cannot make a durable change.

   ```
   sudo nixos-rebuild switch --flake /persistent/etc/nixos#nixos-desktop
   ```

   Pick the attribute by `hostname` (nixos-desktop / nixos-laptop /
   nixos-steamdeck). Home-manager here is a NixOS module, so a `home-manager
   switch` is not the entry point.

8. **Verify after the rebuild**: `xdg-settings get default-web-browser` prints
   the new id, then open a link for real. A config change is not a fix until
   the query agrees.

## Pitfalls

- **Desktop-file id != nixpkgs attribute name.** `chromium` and
  `ungoogled-chromium` both install `chromium-browser.desktop` from upstream;
  there is no `chromium.desktop` anywhere. Resolve the id against the
  applications dirs (step 4) before writing it into `mimeApps`, and re-confirm
  it whenever the browser package changes.
- **A wrong id fails silently.** `mimeapps.list` is written correctly, no
  warning is emitted, and resolution falls through to the remaining installed
  handlers that claim the type — so whatever other browser is installed wins,
  deterministically but arbitrarily. This is why installing Chrome makes a
  broken Chromium default present itself as "Chrome is somehow the default".
- **Trust `xdg-mime query`, not the contents of `mimeapps.list`.** The file is
  an input to resolution; the query is the resolution. A file that reads
  perfectly can still name an id that resolves to nothing.
- **Chrome ships duplicate entry ids** (`com.google.Chrome.desktop` and
  `google-chrome.desktop`) and declares `http`/`https`/`text/html`, so it is a
  ready fallback for any unresolved id. Seeing its id as the winner is a
  symptom of the broken id, not of an override.
- **Two mimeapps.list copies are one file.** Home-manager emits both
  `~/.config/mimeapps.list` and `~/.local/share/applications/mimeapps.list`
  from the same generation; do not chase a "different" second copy.
- **The portal is a second decision point, not the first.** `modules/system/xdg.nix`
  sets `xdg.portal.xdgOpenUsePortal`; before blaming it, check whether
  `xdg-mime query` already returns the wrong handler — if it does, the portal
  is downstream of the fault. Any portal-side preference would live in
  `~/.config/xdg-desktop-portal/` (absent here).
- **Use `xdg-mime`/`xdg-settings` as the authority** (xdg-utils is in the
  system profile); `gio mime` is not guaranteed to be on PATH.
- **`inode/directory` is wired to `term-folder.desktop`**, a home-manager
  `xdg.desktopEntries` entry in `home/xdg.nix` that runs the configured
  `defaultTerminal`. Changing the default terminal never changes that id.
