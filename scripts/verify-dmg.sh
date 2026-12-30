#!/usr/bin/env bash
# Check the DMG people download: the installer window is laid out and, for a
# notarized release, Gatekeeper accepts the image itself and not only the app in it.
set -euo pipefail

DMG=${1:?DMG path required}
NOTARIZED=${2:-false}

MOUNT=$(mktemp -d)
trap 'hdiutil detach "$MOUNT" -quiet || true; rmdir "$MOUNT" || true' EXIT
hdiutil attach "$DMG" -readonly -nobrowse -noautoopen -mountpoint "$MOUNT" -quiet

# Finder keeps the background and icon positions in .DS_Store. Tauri leaves it out
# on CI unless TAURI_BUNDLER_DMG_IGNORE_CI is set, and still reports success.
for item in Galeon.app Applications .background/background.png .DS_Store; do
  [ -e "$MOUNT/$item" ] || { echo "The DMG has no $item." >&2; exit 1; }
done

if [ "$NOTARIZED" = true ]; then
  xcrun stapler validate "$DMG" >/dev/null
  spctl --assess --type open --context context:primary-signature "$DMG"
fi
