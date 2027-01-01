# Shared by macos.sh and linux.sh. Expects TAG, and FROM (empty: no update to test).
# The checks install, replace and delete Galeon and its data, so never run them on
# a computer that someone uses.
if [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo 'Refusing to run: this deletes Galeon and its data. Use the Release check workflow.' >&2
  exit 2
fi

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
RELEASES=${RELEASES:-https://github.com/fiztoz/galeon/releases/download}
VERSION=${TAG#v}
SHOTS=$PWD/screenshots
FAILED=0
mkdir -p "$SHOTS"

report() { echo "$1  $2"; echo "- $1 $2" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; }
heading() { printf '\n### %s\n' "$1"; printf '\n**%s**\n\n' "$1" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; }

# check "what should be true" COMMAND...
check() {
  local label=$1; shift
  if "$@"; then report PASS "$label"; else report FAIL "$label"; echo "::error::$label"; FAILED=1; return 1; fi
}

# within SECONDS COMMAND...: retry until it succeeds
within() {
  local end=$((SECONDS + $1)); shift
  until "$@"; do [ "$SECONDS" -lt "$end" ] || return 1; sleep 1; done
}

# fetch TAG FILE FOLDER: download a public release file and compare its checksum.
# The list names files as "./name", or "*./name" for the Windows installer.
fetch() {
  mkdir -p "$3" && (cd "$3" \
    && curl -fsSL --retry 3 -m 300 -O "$RELEASES/$1/$2" \
    && curl -fsSL --retry 3 -m 60 "$RELEASES/$1/SHA256SUMS" \
      | awk -v file="./$2" '{ sub(/^\*/, "", $2) } $2 == file { print $1 "  " $2 }' | shasum -a 256 -c -)
}

# The words reach the accessibility tree before the window has drawn them.
settle() { sleep 3; }

# Ends as soon as the download is ready or refused; the next check says which.
finished_downloading() { shows 'Restart now' || shows 'Try again'; }

# used_settings DATA [FOLDER]: a used copy, past the welcome screen, so it looks for
# updates when it opens. With FOLDER, those files are listed beside the remote ones.
used_settings() {
  mkdir -p "$1"
  echo '{"onboardingComplete":true,"theme":"dark","createdAtMs":1,"updatedAtMs":1'"${2:+,\"dualPaneEnabled\":true,\"localPanePath\":\"$2\"}"'}' > "$1/app_settings.json"
}

# Send a file to the server from storage.sh and fetch it back, in an open Galeon whose
# local pane shows $LOCAL. Compares the files themselves, not what Galeon says.
LOCAL=$PWD/storage/local
FILE=galeon-transfer.bin
sha256() { shasum -a 256 "$1" 2>/dev/null | cut -d' ' -f1; }
same_file() { [ -n "$(sha256 "$1")" ] && [ "$(sha256 "$1")" = "$(sha256 "$2")" ]; }
transfer() {
  check 'The connection form appears' within 120 shows 'Secret access key' || return
  ui fill galeon s3-region us-east-1 s3-bucket galeon-test s3-endpoint http://127.0.0.1:9000 \
    s3-access-key galeon s3-secret-key galeon-dev-secret
  ui press galeon Connect
  check 'It connects to an S3 server' within 120 shows 'Upload selected' || return
  ui press galeon "Select $FILE"
  ui press galeon 'Upload selected'
  check 'A 20 MB upload arrives unchanged' within 90 same_file "$LOCAL/$FILE" "storage/server/galeon-test/$FILE" || return
  mv "$LOCAL/$FILE" storage/sent.bin
  # Neither pane updates itself. Once both have, only the server still lists the file.
  ui press galeon 'Refresh files' all; settle
  ui press galeon "Select $FILE"
  ui press galeon Download
  check 'Downloading it again gives the same file' within 90 same_file storage/sent.bin "$LOCAL/$FILE"
}
# transfer_check SCREENSHOT
transfer_check() {
  local before=$FAILED; FAILED=0
  transfer; shot "$1"
  [ "$FAILED" = 0 ] || { ui read galeon; tail -20 storage/server.log; }
  [ "$FAILED" = 1 ] || FAILED=$before
}
kept_settings() { grep -Eq '"onboardingComplete": *true' "$1/app_settings.json"; }
