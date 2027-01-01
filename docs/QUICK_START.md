# Galeon Quick Start

Get from install to your first connection in a few minutes.

## Install (downloaded `.dmg`)

Download [the newest version for macOS](https://github.com/fiztoz/galeon/releases/download/latest/Galeon-macOS.dmg).
It is notarized by Apple.

1. Open the DMG and drag **Galeon** to **Applications**.
2. Open it and confirm once that you want to open an app from the internet.

Older versions are on the [Releases](https://github.com/fiztoz/galeon/releases) page. Each
one says whether it is notarized; if not, follow the
[release guide](RELEASE_MACOS.md#install-a-downloaded-release) for its first launch.

Galeon looks for a new version once a day and offers to install it. You can also use
**Check for Updates…** in the **Galeon** menu (macOS) or the **Help** menu (Windows,
Linux), or turn the daily check off in **Settings → Updates**. Versions up to
1.0.0-alpha.11 on macOS, and 1.0.0-alpha.14 on Windows and Linux, have no updater, so
replace those by hand once. The Linux `.deb` has none either: download each new version.

For Windows and Linux, download the [Windows installer](https://github.com/fiztoz/galeon/releases/download/latest/Galeon-Windows-x64.exe),
the [AppImage](https://github.com/fiztoz/galeon/releases/download/latest/Galeon-Linux-x64.AppImage)
or the [`.deb`](https://github.com/fiztoz/galeon/releases/download/latest/Galeon-Linux-x64.deb).
They are unsigned; see the [README install sections](../README.md#install-windows).

## First launch

On a fresh install, Galeon opens with one welcome screen:

1. Under **Connect to**, pick your storage: S3-compatible, SFTP, FTP or FTPS, WebDAV, Azure Blob Storage, or Google Cloud Storage.
2. Press **Continue** to open the connection form for it, or **Skip** to go straight to the form.

The screen also says where saved passwords and keys are kept (the macOS Keychain, Windows Credential Manager, or your system's keyring on Linux) and that Galeon sends no telemetry.

You can reopen onboarding anytime from **Settings → Show onboarding again**.

Existing users who already have saved profiles skip onboarding automatically on first launch after upgrading.

## Create a storage profile

1. Open the connection screen (shown when disconnected).
2. Select a protocol and fill in host/bucket details. For S3, pick a provider
   preset (AWS, R2, B2, MinIO, Wasabi, Spaces, or Custom) so endpoint / region /
   URL-style conventions fill in.
3. Enter credentials. SFTP, FTP/FTPS, WebDAV, Azure, and SSH tunnels use password authentication by default; SFTP can also use an SSH key, and GCS uses a service-account JSON file (or its pasted contents).
4. Click the save icon or **Save as new profile** to persist the connection.

Saved credentials are stored in the macOS secure password system — not in Galeon's config files. Galeon may ask for your Mac login password or Touch ID the first time it reads a secret in a session.

### Move profiles between computers

**Export** and **Import** are under the saved-profile list.

- **Export:** tick the profiles you want, or **All profiles**, and save one JSON file. To get a file for each profile instead, choose **A separate file for each profile** and pick a folder; Galeon never replaces a file that is already there. Passwords and keys are left out unless you tick **Include secrets**, which writes them to the file as plain text.
- **Import:** choose one or more export files. If a profile name is already in use, Galeon renames the imported one by default; you can choose to skip or overwrite instead. The same choice applies when two of the files use the same name, and files are imported in file-name order.

If a file can't be read, Galeon names it and says why, and you can still import the others. If a file holds secrets, Galeon lists the files and profiles and asks before saving anything to the system keyring.

### Use an existing SSH config host

For SFTP, click **Use a host from ~/.ssh/config** and choose a named `Host` entry. Galeon follows `Include` files and fills the resolved host, port, username, and identity-file path into the normal connection form. Review the fields, then connect or save them as a Galeon profile.

Galeon does not run OpenSSH or import secrets from the config. Runtime-only `Match` rules are skipped. If an entry uses `ProxyJump`, Galeon warns you to choose an equivalent saved SSH tunnel before connecting. Custom SSH options outside the displayed fields are not applied, and the server must still be trusted in `~/.ssh/known_hosts`.

## Connect

- **Single-click** a saved profile to load its settings.
- **Double-click** to connect immediately, or press **Enter** on the selected profile.
- Or use **Quick Connect** with unsaved credentials.

## Connect through an SSH tunnel

S3 custom endpoints and SFTP servers can connect through an SSH bastion:

1. Fill in the normal S3 endpoint or SFTP server — this is the destination seen from the bastion.
2. In **SSH tunnel**, click **Set up** (or **Manage** for an existing choice) to open the separate tunnel-profile dialog.
3. Choose a saved tunnel profile, or click **New profile**. You can import an eligible `Host` from `~/.ssh/config`, or enter the bastion details manually. The picker shows only entries with `HostName`, `User`, and `IdentityFile`; entries using `ProxyJump` are excluded.
4. Review the imported fields. Enter a bastion password for password authentication, or leave it blank to use the imported private-key path / `ssh-agent`.
5. Save the tunnel profile, click **Done**, then connect or save the storage connection as usual.

A storage profile remembers which tunnel profile to use, while the tunnel's SSH server settings and password are saved once, separately. This lets several storage profiles reuse the same bastion without mixing storage and tunnel passwords. Passwords stay under separate identities in the macOS secure password system and are never placed in process arguments, environment variables, or Galeon's config files. Importing from `~/.ssh/config` copies only connection fields and the private-key path; Galeon never reads or copies the private-key contents.

For security, Galeon only connects to a bastion your computer already trusts. Its server fingerprint (host key) must already be listed in `~/.ssh/known_hosts`, usually after you connect with your normal SSH client and approve the fingerprint once. FTP/FTPS tunneling remains excluded because forwarding only its control port would leave passive data connections outside the tunnel. For S3, use an HTTP endpoint inside the encrypted tunnel when possible; HTTPS requires the explicit **Disable SSL Verify** option because the local forwarded hostname will not match the endpoint certificate.

## One-way sync

Sync a local folder to (or from) a destination one-way, from the sync panel. You always see a
computed diff and confirm before anything runs. Optionally **delete extraneous** files at the
destination so the two stay in mirror.

Nothing deletes unattended by default. If you schedule runs with "delete extraneous" enabled,
set the **unattended-delete limit**: the most objects a scheduled run may permanently delete.
A scheduled run that plans more than its limit **skips every deletion** (uploads still happen)
instead of stopping partway, and the run history records the refusal. `0` — the default every
existing profile loads with — means scheduled runs never delete; run manually to delete after
reviewing the diff.

Every run — scheduled or manual — is kept in the sync panel's history: what was uploaded,
downloaded, deleted, and what failed, with the paths that were removed. A manual run is
recorded under the profile it came from as long as you applied the diff without changing
settings; after an edit it is recorded ad-hoc (as "Manual sync"), so a profile is never
blamed for a run it did not describe.

## Settings

Open **Settings** from the connection screen header or the connected-session header (or ⌘K → Open Settings).

| Section | What it shows |
|---|---|
| About Galeon | Version, bundle ID, platform |
| Privacy | Offline-by-design trust copy |
| Credentials | Session lock status; **Lock credentials now** clears in-memory secrets |
| Onboarding | Show the welcome screen again |

**Lock credentials now** clears only the in-memory cache for this app session. It does not delete saved credentials from your Mac's secure password system.

## Credential prompts (macOS)

Expected behavior with many saved profiles:

1. **Launch** — no password prompt just to list profiles.
2. **Connect** to a saved profile — macOS may prompt once.
3. **Switch profiles** in the same session — cached secrets avoid repeat prompts.
4. **Lock credentials now** — cache cleared; next connect may prompt again.
5. **Quit and relaunch** — no prompt on startup; first credential use may prompt.

Unsigned or dev builds may prompt more often than a signed release build. See [RELEASE_MACOS.md](RELEASE_MACOS.md) for distribution builds.

## Privacy

Galeon connects only to storage locations you configure. The one exception is the update check, which asks GitHub once a day for the newest version and sends nothing about you; **Settings → Updates** turns it off. Galeon does not track usage or upload crash reports.

## Development

```sh
bun install
bun run tauri dev
```

See the main [README](../README.md) and [RELEASE_MACOS.md](RELEASE_MACOS.md) for build and distribution steps.
