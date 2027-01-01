"""Choose what a release check tests: the older version on each system that should update itself.

Usage: GH_REPO=owner/name plan.py v1.2.3   (writes the job outputs of release-check.yml)
"""
import json
import os
import subprocess
import sys
import time

# A release whose package carries an updater signature can also update itself.
SIGNATURES = {
    "macos": "_universal.app.tar.gz.sig",
    "windows": "_x64-setup.exe.sig",
    "linux": "_amd64.AppImage.sig",
}


def feed_name(release):
    """The feed that this release's own copies read (src-tauri/src/app_update.rs)."""
    return "prerelease.json" if release["prerelease"] else "stable.json"


def updates_itself(release, system):
    return any(asset["name"].endswith(SIGNATURES[system]) for asset in release["assets"])


def plan(tag, releases, feeds):
    """Return {system: older tag, or "" when no older version can update to `tag`}.

    Raises LookupError when the newest release of its kind is not in its feed: the
    release is out, but installed copies will never hear of it. Raises ValueError when
    that release cannot be tested at all.
    """
    releases = sorted((r for r in releases if r["tag_name"].startswith("v") and not r["draft"]),
                      key=lambda r: r["published_at"], reverse=True)
    position = next((i for i, r in enumerate(releases) if r["tag_name"] == tag), None)
    if position is None:
        raise ValueError(f"{tag} is not a published release")
    release, version = releases[position], tag[1:]
    if not any(r["prerelease"] == release["prerelease"] for r in releases[:position]):
        missing = [system for system in SIGNATURES if not updates_itself(release, system)]
        if missing:
            # Otherwise a renamed file would silently skip every update test.
            raise ValueError(f"{tag} has no signed update for {', '.join(missing)}")
        offered = feeds.get(feed_name(release))
        if offered != version:
            raise LookupError(f"{feed_name(release)} offers {offered}, not {version}")
    return {
        system: next((r["tag_name"] for r in releases[position + 1:]
                      if feeds.get(feed_name(r)) == version and updates_itself(r, system)), "")
        for system in SIGNATURES
    }


def gh(*arguments):
    return subprocess.run(["gh", *arguments], check=True, capture_output=True, text=True).stdout


def read_feeds():
    """{file name: offered version}; stable.json appears with the first stable release."""
    feeds = {}
    for asset in json.loads(gh("release", "view", "update-feed", "--json", "assets"))["assets"]:
        if asset["name"] in ("stable.json", "prerelease.json"):
            feeds[asset["name"]] = json.loads(
                gh("release", "download", "update-feed", "-p", asset["name"], "-O", "-"))["version"]
    return feeds


def main(tag):
    releases = json.loads(gh("api", "repos/{owner}/{repo}/releases?per_page=100"))
    for attempt in range(12):
        try:
            chosen = plan(tag, releases, read_feeds())
            break
        except LookupError as error:
            # GitHub can keep serving the old feed for a moment.
            if attempt == 11:
                sys.exit(f"::error::{error}")
            time.sleep(10)
        except ValueError as error:
            sys.exit(f"::error::{error}")
    with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a", encoding="utf-8") as output:
        for system, older in chosen.items():
            print(f"{system}={older}", file=output)
            print(f"{system}: " + (f"{older} should update itself to {tag}" if older else
                                   f"no older version can update itself to {tag}; testing a new install only"))


if __name__ == "__main__":
    main(sys.argv[1])
