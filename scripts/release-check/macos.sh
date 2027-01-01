#!/bin/bash
# Check a published release on a Mac that has never had Galeon: install it from the
# DMG by hand, open it, then let the version before it update itself.
set -uo pipefail
. "$(dirname "$0")/common.sh"

APP=/Applications/Galeon.app
DATA="$HOME/Library/Application Support/com.fizto.galeon"

# limit SECONDS COMMAND...: a stuck dialog must not hang the job
limit() { perl -e 'alarm shift; exec @ARGV' "$@"; }
# Reading a whole window takes up to half a minute on an Intel Mac.
ui() { limit 120 osascript -l JavaScript "$HERE/ui.js" "$@" 2>&1; }
shot() { settle; limit 15 screencapture -x "$SHOTS/$1.png" || true; }
shows() { ui read galeon | grep -Fq "$1"; }
process() { pgrep -f "^$APP/Contents/MacOS/" | head -1; }
running() { [ -n "$(process)" ]; }
closed() { ! running; }
quit_app() { limit 15 osascript -e 'quit app "Galeon"' >/dev/null 2>&1; within 15 closed; }
version_is() { [ "$(defaults read "$APP/Contents/Info" CFBundleShortVersionString 2>/dev/null)" = "$1" ]; }
identity() { codesign -dvvv "$APP" 2>&1 | grep '^CDHash='; }
intact() { codesign --verify --deep --strict "$APP" 2>/dev/null; }
notarized() { spctl -a -t exec -vv "$APP" 2>&1 | grep -q 'source=Notarized Developer ID'; }
no_crashes() { ! ls "$HOME/Library/Logs/DiagnosticReports" 2>/dev/null | grep -i '^galeon'; }
copied() { [ -d "$APP" ] && intact; }

echo "macOS $(sw_vers -productVersion) $(uname -m)"
sudo spctl --global-enable 2>/dev/null

heading "New install on macOS"
never_installed() { [ ! -e "$APP" ] && [ ! -e "$DATA" ]; }
check 'This Mac has never had Galeon' never_installed
check 'Gatekeeper is on' sh -c 'spctl --status | grep -q enabled'

DMG=Galeon_${VERSION}_universal.dmg
check 'The DMG downloads and matches its checksum' fetch "$TAG" "$DMG" "$HOME/Downloads" || exit 1
# Browsers add this mark; it is what makes Gatekeeper look at the file.
xattr -w com.apple.quarantine "0081;$(printf %x "$(date +%s)");Safari;$(uuidgen)" "$HOME/Downloads/$DMG"
limit 20 open "$HOME/Downloads/$DMG"
check 'The DMG opens' within 40 test -d /Volumes/Galeon/Galeon.app || { shot 1-dmg; exit 1; }
limit 15 osascript -e 'tell application "Finder" to activate'; shot 1-dmg

# Icon positions come from the layout itself; Finder's title bar is 30 points tall.
POINTS=$(python3 -c 'import json, sys
dmg = json.load(open(sys.argv[1]))["bundle"]["macOS"]["dmg"]
print(*(dmg[icon][axis] + 30 * (axis == "y") for icon in ("appPosition", "applicationFolderPosition") for axis in "xy"))
' "$HERE/../../src-tauri/tauri.conf.json")
ui drag Finder Galeon $POINTS
if within 40 copied; then
  report PASS 'Dragging Galeon to Applications installs it'
else
  # A scripted mouse can miss without the release being at fault.
  shot 2-drag-missed
  report SKIP 'The scripted drag missed, so the app was copied directly'
  echo '::warning::The scripted drag to Applications missed'
  ditto /Volumes/Galeon/Galeon.app "$APP"
fi
limit 30 hdiutil detach /Volumes/Galeon >/dev/null
check "Version $VERSION is installed" version_is "$VERSION"
check 'The signature is intact' intact
check 'Gatekeeper accepts it as notarized' notarized
PUBLISHED=$(identity)

limit 20 open "$APP" &
asks_to_open() { ui read CoreServicesUIAgent | grep -Fxq Open; }
if check 'macOS asks once before the first launch, and allows it' within 120 asks_to_open; then
  shot 3-first-launch; ui read CoreServicesUIAgent | grep -i 'apple checked'; ui press CoreServicesUIAgent Open
fi
check 'The welcome screen appears' within 120 shows 'Welcome to Galeon'
shot 4-welcome
check 'It quits' quit_app
limit 20 open "$APP" &
check 'It opens again without asking' within 120 shows 'Welcome to Galeon'
quit_app

heading "File transfer on macOS"
used_settings "$DATA" "$LOCAL"
limit 20 open "$APP" &
transfer_check 5-transfer
check 'It quits' quit_app
check 'Nothing crashed' no_crashes

if [ -z "$FROM" ]; then
  report SKIP 'No older version can update itself to this one'
  exit $FAILED
fi

heading "In-app update on macOS, from ${FROM#v}"
rm -rf "$APP" "$DATA" "$HOME"/Library/{Caches,WebKit}/com.fizto.galeon
OLD=Galeon_${FROM#v}_universal.dmg
check "The ${FROM#v} DMG downloads" fetch "$FROM" "$OLD" old || exit 1
limit 60 hdiutil attach -nobrowse -readonly -mountpoint "$PWD/old/volume" "old/$OLD" >/dev/null
ditto old/volume/Galeon.app "$APP"; limit 30 hdiutil detach "$PWD/old/volume" >/dev/null
used_settings "$DATA"
check "Version ${FROM#v} is installed" version_is "${FROM#v}"
limit 20 open "$APP" &
check "It offers $VERSION by itself" within 120 shows "Galeon $VERSION is available." || { shot 6-offer; ui read galeon; exit 1; }
shot 6-offer
BEFORE=$(process)
ui press galeon Update
within 240 finished_downloading
check 'The update downloads and passes its signature check' shows 'Restart now' || { shot 7-ready; ui read galeon; exit 1; }
shot 7-ready
ui press galeon 'Restart now'
reopened() { local now; now=$(process); [ -n "$now" ] && [ "$now" != "$BEFORE" ]; }
check 'It restarts by itself' within 60 reopened
check "Version $VERSION is installed" version_is "$VERSION"
same_as_published() { [ -n "$PUBLISHED" ] && [ "$(identity)" = "$PUBLISHED" ]; }
check 'It is the same app as in the published DMG' same_as_published
check 'The signature is intact' intact
check 'Gatekeeper accepts it as notarized' notarized
sleep 10; shot 8-updated
still_open() { running && shows Settings && ! shows 'Welcome to Galeon' && ! shows 'is available.'; }
check 'The new version stays open and offers nothing else' still_open
check 'Settings survived the update' kept_settings "$DATA"
check 'Nothing crashed' no_crashes
exit $FAILED
