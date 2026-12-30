#!/usr/bin/env python3
"""Check that installed copies will accept an update signature.

`tauri build` only warns when the private key does not match the public key in
tauri.conf.json, and the release would then be rejected by every installed copy.
This compares minisign key ids and the signed version; the app itself does the
cryptographic verification.
"""
import base64
import json
import sys
from pathlib import Path


def decode(encoded: str) -> tuple[bytes, list[str]]:
    """The key id, and the text lines, of a base64-wrapped minisign key or signature."""
    lines = base64.b64decode(encoded, validate=True).decode().splitlines()
    # Two algorithm bytes, then the 8-byte key id, in both formats.
    return base64.b64decode(lines[1], validate=True)[2:10], lines


def verify(signature: str, pubkey: str, tag: str) -> None:
    expected, _ = decode(pubkey.strip())
    actual, lines = decode(signature.strip())
    if actual != expected:
        raise ValueError("TAURI_SIGNING_PRIVATE_KEY does not match the updater pubkey in tauri.conf.json.")
    if f"version:{tag.removeprefix('v')}" not in lines[2].removeprefix("trusted comment: ").split("\t"):
        raise ValueError(f"The update is not signed for version {tag}.")


if __name__ == "__main__":
    try:
        if len(sys.argv) != 3:
            raise ValueError("Usage: verify-update-signature.py <archive.sig> <tag>")
        config = json.loads(Path("src-tauri/tauri.conf.json").read_text())
        verify(Path(sys.argv[1]).read_text(), config["plugins"]["updater"]["pubkey"], sys.argv[2])
    except (ValueError, KeyError, IndexError, OSError) as error:
        print(f"Update signature rejected: {error}", file=sys.stderr)
        sys.exit(1)
