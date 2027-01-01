#!/bin/bash
# Check a published release on a fresh Linux machine: install the .deb, open the
# AppImage, then let the version before it update itself. Needs a D-Bus session.
set -uo pipefail
. "$(dirname "$0")/common.sh"

DATA="$HOME/.config/com.fizto.galeon"
APP="$HOME/Applications/Galeon.AppImage"
export DISPLAY=:99
Xvfb :99 -screen 0 1400x900x24 >/dev/null 2>&1 &
within 10 xdotool getdisplaygeometry >/dev/null 2>&1
openbox >/dev/null 2>&1 &

ui() { timeout 30 /usr/bin/python3 "$HERE/ui.py" "$@" 2>&1; }
shot() { settle; import -window root "$SHOTS/$1.png" || true; }
shows() { ui read galeon | grep -Fq "$1"; }
process() { pgrep -x galeon | head -1; }
running() { [ -n "$(process)" ]; }
closed() { ! running; }
close_app() { pkill -x galeon; within 15 closed; sleep 1; }
apt() { sudo apt-get -qqy "$@" > apt.out 2>&1 || { cat apt.out; return 1; }; }
digest() { sha256sum "$1" | cut -d' ' -f1; }
no_crashes() { ! grep -HiE 'panicked|segmentation fault|core dumped' ./*.log; }

(. /etc/os-release; echo "$PRETTY_NAME $(uname -m)")  # a subshell: it also sets VERSION

heading "New install on Linux"
DEB=Galeon_${VERSION}_amd64.deb
IMAGE=Galeon_${VERSION}_amd64.AppImage
check 'The .deb downloads and matches its checksum' fetch "$TAG" "$DEB" new || exit 1
check 'The .deb installs with apt' apt install "$PWD/new/$DEB"
galeon > deb.log 2>&1 &
check 'The .deb opens to the welcome screen' within 60 shows 'Welcome to Galeon'
shot 1-deb; close_app
check 'The .deb uninstalls' apt remove galeon
rm -rf "$DATA" "$HOME/.local/share/com.fizto.galeon" "$HOME/.cache/com.fizto.galeon"

check 'The AppImage downloads and matches its checksum' fetch "$TAG" "$IMAGE" new || exit 1
mkdir -p "$(dirname "$APP")"; cp "new/$IMAGE" "$APP"; chmod +x "$APP"
"$APP" > appimage.log 2>&1 &
check 'The AppImage opens to the welcome screen' within 60 shows 'Welcome to Galeon'
shot 2-appimage; close_app

heading "File transfer on Linux"
used_settings "$DATA" "$LOCAL"
"$APP" > transfer.log 2>&1 &
transfer_check 3-transfer; close_app
check 'Nothing crashed' no_crashes

if [ -z "$FROM" ]; then
  report SKIP 'No older version can update itself to this one'
  exit $FAILED
fi

heading "In-app update on Linux, from ${FROM#v}"
OLD=Galeon_${FROM#v}_amd64.AppImage
check "The ${FROM#v} AppImage downloads" fetch "$FROM" "$OLD" old || exit 1
rm -rf "$DATA" "$HOME/.local/share/com.fizto.galeon" "$HOME/.cache/com.fizto.galeon"
used_settings "$DATA"
cp "old/$OLD" "$APP"; chmod +x "$APP"
"$APP" > update.log 2>&1 &
check "It offers $VERSION by itself" within 60 shows "Galeon $VERSION is available." || { shot 4-offer; ui read galeon; cat update.log; exit 1; }
shot 4-offer
BEFORE=$(process)
ui press galeon Update
within 240 finished_downloading
check 'The update downloads and passes its signature check' shows 'Restart now' || { shot 5-ready; ui read galeon; cat update.log; exit 1; }
shot 5-ready
same_as_published() { [ "$(digest "$APP")" = "$(digest "new/$IMAGE")" ]; }
check 'The file is now the published AppImage' same_as_published
check 'It can still be opened' test -x "$APP"
ui press galeon 'Restart now'
reopened() { local now; now=$(process); [ -n "$now" ] && [ "$now" != "$BEFORE" ]; }
check 'It restarts by itself' within 60 reopened
sleep 10; shot 6-updated
still_open() { running && shows Settings && ! shows 'Welcome to Galeon' && ! shows 'is available.'; }
check 'The new version stays open and offers nothing else' still_open
check 'Settings survived the update' kept_settings "$DATA"
check 'Nothing crashed' no_crashes
close_app
exit $FAILED
