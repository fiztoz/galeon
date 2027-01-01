#!/bin/bash
# Start a throwaway S3 server for the transfer check, and make the file to send. rclone
# serves a plain folder, so an upload can be compared without asking Galeon. Runs on all
# three systems (Git Bash on Windows) until the machine is thrown away.
set -euo pipefail

VERSION=v1.76.1
PROGRAM=rclone
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) BUILD=osx-arm64 SHA256=f8a11796fca19cf93e8f2ea9975c63ce976b48975af3f3ccf734441479eac292 ;;
  Darwin-x86_64) BUILD=osx-amd64 SHA256=e87e6578a46f1f4fc6c47f06cc998b738c6ef4499ead8409f1a85fef63386213 ;;
  Linux-x86_64) BUILD=linux-amd64 SHA256=76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31 ;;
  MINGW*-x86_64) BUILD=windows-amd64 SHA256=dd427474e0cdb8bf1461c742340c893f153ec7bede92e5c1c80659248ec1dfa8 PROGRAM=rclone.exe ;;
  *) echo "No storage server for $(uname -sm)" >&2; exit 1 ;;
esac

mkdir -p storage/server/galeon-test storage/local
cd storage
curl -fsSL --retry 3 -O "https://github.com/rclone/rclone/releases/download/$VERSION/rclone-$VERSION-$BUILD.zip"
# Git Bash has sha256sum but not shasum or unzip; older Macs have only shasum.
echo "$SHA256  rclone-$VERSION-$BUILD.zip" | $(command -v sha256sum || echo shasum -a 256) -c -
if command -v unzip >/dev/null; then
  unzip -qoj "rclone-$VERSION-$BUILD.zip" "*/$PROGRAM"
else
  "$SYSTEMROOT/System32/tar.exe" --strip-components=1 -xf "rclone-$VERSION-$BUILD.zip"
fi

# Big enough for Galeon to send and fetch it in several 8 MB parts.
head -c 20971520 /dev/urandom > local/galeon-transfer.bin

# The same test-only keys as scripts/dev-minio.sh.
"./$PROGRAM" serve s3 --auth-key galeon,galeon-dev-secret --addr 127.0.0.1:9000 server > server.log 2>&1 &
# Any answer will do: without keys it is a refusal.
curl -sS -o /dev/null --retry 15 --retry-delay 1 --retry-connrefused http://127.0.0.1:9000/ || { cat server.log; exit 1; }
echo 'S3 server ready on http://127.0.0.1:9000'
