# macOS Release Guide

**CI builds releases from `v*` tags. Ad-hoc signing is the default.** No Apple
account, certificate, or notarization secrets are required for this mode. Public
source and downloadable releases do not require a paid Apple developer account.
With Developer ID and notarization configured, a release also reaches installed
copies through [in-app updates](#in-app-updates).

## Install a downloaded release

1. Download [the newest `.dmg`](https://github.com/fiztoz/galeon/releases/download/latest/Galeon-macOS.dmg),
   or an older one from [Releases](https://github.com/fiztoz/galeon/releases).
2. Open it and drag **Galeon** into **Applications**.
3. Open Galeon. A **notarized** build asks for one confirmation and nothing else.
   For an unnotarized build, try **right-click Galeon → Open** once. If macOS still
   blocks it, after the blocked attempt use **System Settings → Privacy & Security
   → Open Anyway**, only if you trust the download. Managed Macs may forbid this.
4. Later launches of that approved build normally use double-click. A replacement
   build may require approval again.

Ad-hoc signatures verify code integrity but **do not identify a trusted developer**.
They do not make Gatekeeper accept the app and are not notarization. Do not disable
Gatekeeper or bypass a malware/damaged-app warning. See
[Apple's guidance](https://support.apple.com/en-us/102445).

## Release checklist

1. Land the change on `main` through a green CI run. Review outstanding dependency
   findings in the **Dependency security** workflow before shipping an installer.
2. Keep `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` at
   exactly the same version. Commit that version change before tagging.
3. Create and push an annotated tag matching the version, for example:

   ```sh
   git tag -a v1.0.0-alpha.4 -m 'Galeon 1.0.0-alpha.4'
   git push origin v1.0.0-alpha.4
   ```

   Use a new version for a new release; do not move an existing release tag.

   The tag must be **annotated** (`git tag -a`), never lightweight: the release
   workflow refuses a lightweight tag with "Release tags must be annotated," and
   the failed run has to be cleared by deleting and re-pushing the tag before the
   real build starts.
4. `.github/workflows/release.yml` checks out that exact tag, validates all three
   versions, runs unit/frontend/tooling tests, and builds a universal macOS DMG
   plus the Windows NSIS installer and Linux `.deb` / AppImage.
5. CI verifies the macOS app's signature and the DMG's window layout, publishes every artifact plus one
   `SHA256SUMS`, and records the **checked-out commit**, not the workflow dispatch
   commit. Alpha/beta/RC tags become GitHub prereleases and do not replace the
   latest stable release. A notarized build then updates the in-app update feed and the
   [download links](#download-links).
6. Wait for **Check the published release**, the last job of the same run. On fresh
   GitHub machines it downloads the public files, installs and opens Galeon, sends a file
   to a throwaway S3 server and fetches it back, then lets the version before it update
   itself: on macOS (Apple silicon and Intel, through Gatekeeper), Windows and Linux.
   Screenshots are attached to the run.
7. Open one of your own saved connections with the new version. The check covers S3 over
   plain HTTP on the same machine, not TLS, the other protocols or a saved password.

**If the check fails,** the release is already public and installed copies are being
offered it. Read the failed line and its screenshot first:

- *A job was cancelled before its first step*: GitHub had no free machine. Use
  **Re-run failed jobs**.
- *The scripted drag missed*: only a warning. The test copied the app instead.
- *Anything else*: treat the release as broken until you know better, and fix it with a
  new version. Installed copies only ever move forward, so the next release also
  rescues anyone who took this one, as long as its updater still works.

To test a published release again, use **Release check → Run workflow** with its tag.
The scripts in `scripts/release-check/` delete Galeon and its data, so they refuse to
run anywhere but on a GitHub machine.

A manual **Release → Run workflow** rebuilds an **existing** tag. It does not create
a tag or change the repository's visibility. Rebuilding replaces that tag's release
assets, so prefer a new version when the code changes.

## Signing modes

Set the repository **Actions variable** `MACOS_SIGNING_MODE` (not a secret):

```sh
gh variable set MACOS_SIGNING_MODE --body adhoc
```

| Mode | Requirements | Release label |
|---|---|---|
| `adhoc` (also the unset default) | None; CI sets `APPLE_SIGNING_IDENTITY=-` | Ad-hoc signed, not notarized |
| `developer-id` | Developer ID certificate, password, and signing identity | Developer ID signed, not notarized |
| `developer-id` with all notarization secrets | Same plus Apple ID, app-specific password, Team ID, the updater key, and the `update-feed` release | Developer ID signed and notarized, only after validation; offered to installed copies |

Ad-hoc mode does not read Apple secrets or create a signing keychain. Developer ID
mode rejects incomplete signing configuration instead of silently falling back.
An **Apple Development** certificate is not a distribution identity and is rejected
by this release mode.

### Optional Developer ID and notarization setup

Configure these as **GitHub Actions secrets**, never in tracked files or logs:

| Secret | Purpose |
|---|---|
| `APPLE_CERTIFICATE` | Base64-encoded exported Developer ID Application `.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | Password protecting that `.p12` |
| `APPLE_SIGNING_IDENTITY` | Full Developer ID Application identity |
| `APPLE_ID` | Apple account used for notarization |
| `APPLE_PASSWORD` | App-specific password for that account |
| `APPLE_TEAM_ID` | Developer Team ID |
| `TAURI_SIGNING_PRIVATE_KEY` | Private key that signs in-app updates |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password protecting that key |

The first three are required in `developer-id` mode. The three notarization secrets
(`APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`) are optional **as a group**: configure
all or none. With them, both updater secrets are required too. Tauri submits and
staples the app, and a separate step does the same for the DMG around it. CI checks the
stapled ticket and Gatekeeper assessment of both before claiming notarization. Do not paste secrets into CLI command arguments or commit
exported certificates.

One-time setup, in a terminal at the repository root. `gh secret set NAME` prompts for
the value, so nothing secret lands in shell history:

1. In **Keychain Access → login → My Certificates**, right-click the
   **Developer ID Application** certificate, choose **Export**, and save it as a `.p12`
   with a strong password. The certificate must unfold to show its private key.
2. Upload it, then delete the file:

   ```sh
   base64 -i DeveloperID.p12 | gh secret set APPLE_CERTIFICATE
   gh secret set APPLE_CERTIFICATE_PASSWORD
   gh secret set APPLE_SIGNING_IDENTITY   # "Developer ID Application: … (TEAMID)", from: security find-identity -v -p codesigning
   rm DeveloperID.p12
   ```

3. Create an app-specific password at [account.apple.com](https://account.apple.com)
   → **Sign-In and Security**, then:

   ```sh
   gh secret set APPLE_ID
   gh secret set APPLE_PASSWORD           # the app-specific password, not the account's
   gh secret set APPLE_TEAM_ID
   ```

4. Upload the updater key and create the release that holds the feed:

   ```sh
   gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/galeon-updater.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   gh release create update-feed --prerelease --latest=false --title 'Update feed' \
     --notes 'Read by the Galeon app to find new versions. Download Galeon from the v* releases instead.'
   ```

5. Switch the mode: `gh variable set MACOS_SIGNING_MODE --body developer-id`.

Apple can take hours to notarize the first submission from a new account; later ones
usually take minutes. If the first run times out, re-run its failed jobs.

## In-app updates

The macOS app, the Windows installer and the Linux AppImage update themselves; a `.deb`
belongs to the package manager and does not. The app reads one of two JSON files from the
fixed `update-feed` release:

| File | Read by | Points at |
|---|---|---|
| `prerelease.json` | alpha / beta / RC builds | The newest release of any kind |
| `stable.json` | stable builds | The newest stable release |

The release workflow rewrites them as its last step, and only when the macOS build is
notarized. One file names the packages for every platform, so they all move together.
Rebuilding an older tag leaves them alone. GitHub's `releases/latest` URL is not used
because it skips prereleases.

- **Back up the updater key and its password** somewhere other than this machine and
  GitHub, which never shows a secret again. The matching public key is
  `plugins.updater.pubkey` in `tauri.conf.json`. If the private key is lost, installed
  copies reject every later release and each user has to download the app by hand once.
- **To withdraw a bad release, publish a fixed one with a higher version.** The updater
  never installs a lower version. To stop new installs meanwhile, delete the file from
  the feed: `gh release delete-asset update-feed prerelease.json`.
- The feed URLs are compiled into the app. Keep the `update-feed` release, its file
  names, and the repository path.
- Copies without an updater need one manual download: 1.0.0-alpha.11 and earlier on
  macOS, 1.0.0-alpha.14 and earlier on Windows and Linux.
- On Windows the update is downloaded first and installed on **Restart now**, because
  running the installer closes the app. An AppImage is replaced in place and keeps its
  file name, even when that name contains the old version.

## Download links

The README links to fixed file names on the `latest` release, so they never change:
`Galeon-macOS.dmg`, `Galeon-Windows-x64.exe`, `Galeon-Linux-x64.AppImage`,
`Galeon-Linux-x64.deb` and a `SHA256SUMS` for those names.

`.github/workflows/download-links.yml` copies them there after every notarized release,
then downloads each public link and checks it. It picks the newest stable release, or the
newest prerelease while there is no stable one. It creates the `latest` release if it is
missing.

- **After withdrawing a release,** delete it or turn it back into a draft, then use
  **Download links → Run workflow**. The links go back to the newest release left.
- Other sites link to these addresses. Keep the `latest` release and its file names.

## GitHub repository safeguards

Completed when the repository went public (verified 2026-09-09):

- Dependabot alerts and security-fix PRs are on; `.github/dependabot.yml` schedules
  weekly Actions, Cargo, and Bun updates on the default branch (minor/patch grouped,
  majors solo).
- Release workflow permissions default to `contents: read`. Only the isolated
  publication and download-link jobs request `contents: write`, with no source checkout
  or dependency execution in a write-capable job.
- CI runs the clean, redacted Gitleaks history scan. `.gitignore` prevents
  common accidental additions but is not a substitute for scanning/review.
- Private vulnerability reporting is on, as promised in `SECURITY.md`.
- Secret scanning is on (zero open alerts); push protection where available, without
  opting into paid features unintentionally.
- Protection for `main`: required CI checks, no force pushes/deletion, and PR-based
  changes. A solo maintainer can require zero approving reviews while still requiring
  green checks. Required check names: `Lint (fmt + types)`, `Rust suite (Linux + MinIO
  e2e)`, `Rust suite (macOS)`, `Frontend build`, and `Secret scan (history)`.
- `v*` tags are protected against unauthorized creation, updates, and deletion. The workflow
  also requires annotated tags whose commits are already on `main`, but repository
  rules protect the workflow itself from modification by an untrusted tag writer.
- Approval for **all external contributors'** fork workflows.
- Full-SHA pinning is enforced (`sha_pinning_required`); every workflow reference is
  a pinned SHA, so no older tag-based reference remains to be blocked.

These settings are repository administration, not files in Git. Changing the repo's
visibility or transferring it is a separate, explicit action. Keep the bundle id
`com.fizto.galeon` unchanged: it also names existing users' keyring/config storage.

## Local builds (development verification, not the release publishing path)

Requirements: macOS, Xcode Command Line Tools, Rust **1.95+** with Cargo, Bun,
Node.js **22.12+** (or a compatible newer release), and Python **3.11+** for release
tooling tests. See [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).
When using rustup, install the targets needed for your build:

```sh
rustup target add aarch64-apple-darwin
# Universal builds also need:
rustup target add x86_64-apple-darwin
```

```sh
./scripts/build-dmg-silicon.sh   # Apple Silicon
./scripts/build-dmg.sh           # universal Intel + Apple Silicon
```

Both scripts default to ad-hoc signing, install from the lockfile, validate version
alignment, and do not modify your keychain. An explicitly supplied signing identity
can override the local default. Public artifacts still come from tag-driven CI.

Output: `src-tauri/target/<target>/release/bundle/dmg/`. Laying out the DMG window
drives Finder, so a window opens for a few seconds and macOS may ask to allow it. The
artwork is described in [BRANDING.md](../branding/BRANDING.md#installer-window).
For an ad-hoc Apple Silicon build, verify it without accessing a keychain:

```sh
bash scripts/verify-macos-release.sh \
  src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Galeon.app adhoc false
```
