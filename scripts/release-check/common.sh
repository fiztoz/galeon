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

# A used copy: past the welcome screen, so it looks for updates when it opens.
used_settings() {
  mkdir -p "$1"
  echo '{"onboardingComplete":true,"theme":"dark","createdAtMs":1,"updatedAtMs":1}' > "$1/app_settings.json"
}
kept_settings() { grep -Eq '"onboardingComplete": *true' "$1/app_settings.json"; }
