#!/usr/bin/env bash
# Put Skein onto a Firefox ESR checkout:
#   1. copy the overlay tree (skein/ -> engine/), which only adds new files;
#   2. apply patches/*.patch, the (few) edits to upstream files. See PATCHES.md.
# Safe to re-run: already-applied patches are skipped.
# Usage: scripts/apply.sh [path-to-engine]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENGINE="${1:-$ROOT/engine}"

cp -a "$ROOT/skein/browser/." "$ENGINE/browser/"
cp "$ROOT/mozconfigs/$(uname -s | tr 'A-Z' 'a-z' | sed 's/mingw.*/windows/;s/msys.*/windows/').mozconfig" "$ENGINE/mozconfig"

shopt -s nullglob
for patch in "$ROOT"/patches/*.patch; do
  name="$(basename "$patch")"
  if git -C "$ENGINE" apply --reverse --check "$patch" 2>/dev/null; then
    echo "already applied: $name"
  elif git -C "$ENGINE" apply --check "$patch" 2>/dev/null; then
    git -C "$ENGINE" apply "$patch"
    echo "applied: $name"
  else
    echo "FAILED: $name does not apply to $ENGINE (upstream changed?)" >&2
    exit 1
  fi
done
# Error pages carry hard-coded product names in this one locale file; every
# other string goes through the brand terms in browser/branding/skein.
sed -i 's/Firefox/Skein/g' "$ENGINE/browser/locales/en-US/chrome/overrides/appstrings.properties"
# The address bar's local results group is labelled with a Mozilla product name.
sed -i 's/^-firefox-suggest-brand-name = .*/-firefox-suggest-brand-name = Suggestions/' "$ENGINE/toolkit/locales/en-US/toolkit/branding/brandings.ftl"

# One application on Windows: the installer does not add a second "Private
# Browsing" Start menu entry (private browsing is a toggle inside Skein).
sed -i 's/StrCpy \$AddPrivateBrowsingSC "1"/StrCpy $AddPrivateBrowsingSC "0"/' "$ENGINE/browser/installer/windows/nsis/installer.nsi"

# The Windows resource compiler does not track the .ico files it embeds, so a
# new logo never reaches skein.exe / private_browsing.exe in an existing
# objdir. Drop the compiled resources whenever the branding icons are newer.
for objdir in "$ROOT"/obj-skein*; do
  for res in "$objdir"/browser/app/*.res "$objdir"/browser/app/pbproxy/*.res; do
    [ -e "$res" ] || continue
    for ico in "$ROOT"/skein/browser/branding/skein/*.ico; do
      if [ "$ico" -nt "$res" ]; then
        echo "branding changed: rebuilding $(basename "$res")"
        rm -f "$res"
        break
      fi
    done
  done
done

echo "Skein overlay and patches are in place."
