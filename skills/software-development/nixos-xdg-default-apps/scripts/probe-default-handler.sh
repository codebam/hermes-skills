#!/usr/bin/env bash
# Which handler would XDG resolve for a mime type, given a desktop-file id?
#
# Isolates mimeapps.list in a throwaway XDG_CONFIG_HOME so the user's real
# config cannot mask the answer, then reports whether the id is even installed.
# Run it twice (bogus id vs candidate id) -- the difference is the proof.
#
#   ./probe-default-handler.sh x-scheme-handler/http chromium.desktop
#   ./probe-default-handler.sh x-scheme-handler/http chromium-browser.desktop
#
# A .desktop file that is not installed cannot win: resolution falls through to
# some other installed app claiming the type, which is how a typo'd id turns
# into "the wrong browser is my default" with no error anywhere.
set -u

if [ $# -ne 2 ]; then
  echo "usage: $0 <mime-type> <desktop-id>" >&2
  exit 2
fi

mime=$1
id=$2
found=

for d in "/run/current-system/sw/share/applications" \
         "/etc/profiles/per-user/${USER}/share/applications" \
         "${HOME}/.nix-profile/share/applications" \
         "${HOME}/.local/share/applications"; do
  [ -d "$d" ] || continue
  [ -e "$d/$id" ] && found="$d/$id"
done

tmp=$(mktemp -d "${TMPDIR:-/tmp}/mimeprobe.XXXXXX") || exit 1
printf '[Default Applications]\n%s=%s\n' "$mime" "$id" > "$tmp/mimeapps.list"
resolved=$(XDG_CONFIG_HOME="$tmp" xdg-mime query default "$mime")
rm -rf "$tmp"

echo "configured: $id"
if [ -n "$found" ]; then
  echo "installed:  yes -> $(readlink -f "$found")"
else
  echo "installed:  NO -- no such .desktop file; this id cannot win"
fi
echo "resolved:   $resolved"

if [ "$resolved" = "$id" ]; then
  exit 0
fi
echo "MISMATCH: '$id' does not win '$mime'; '$resolved' does" >&2
exit 1
