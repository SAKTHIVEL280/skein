#!/bin/bash
# Run the Windows build under Wine, for the test suite:
#   python3 scripts/dev/test_skein.py scripts/dev/skein-wine.sh
# Headless Firefox only makes hidden helper windows, but Wine still needs a
# display for them. Unix paths given with --profile become Windows paths, and
# the suite's customization folder ($XDG_CONFIG_HOME) is passed in through
# skein.customization.dir, since a Windows build looks in %APPDATA%.
# Wine shows a symlink to a file as a plain file and cannot draw a Windows
# title area, so this checks the Windows code paths, not how Windows looks.
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export WINEPREFIX="${SKEIN_WINEPREFIX:-$HOME/.cache/skein-wine-prefix}"
# winemenubuilder off: test copies must never land in the desktop app menu.
export WINEDLLOVERRIDES="mscoree,mshtml=;winedbg.exe=d;winemenubuilder.exe=d"
export WINEDEBUG="${WINEDEBUG:-err+all,fixme-all}"
for ((i=1; i<=$#; i++)); do
  if [ "${!i}" = "--profile" ]; then j=$((i+1)); prof="${!j}"; fi
done
if [ -n "$XDG_CONFIG_HOME" ] && [ -n "$prof" ]; then
  custom="$(winepath -w "$XDG_CONFIG_HOME/skein-customization/custom" 2>/dev/null)"
  printf 'user_pref("skein.customization.dir", %s);\n' "$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$custom")" >> "$prof/user.js"
fi
args=()
while [ $# -gt 0 ]; do
  if [ "$1" = "--profile" ]; then args+=("--profile" "$(winepath -w "$2" 2>/dev/null)"); shift 2; continue; fi
  args+=("$1"); shift
done
exec wine "${SKEIN_EXE:-$ROOT/obj-skein-win/dist/bin/skein.exe}" "${args[@]}"
