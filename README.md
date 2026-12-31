<p align="center">
  <img src="branding/logo/galeon-mark.svg" alt="Galeon" width="140">
</p>

<h1 align="center">Galeon</h1>

<p align="center"><em>Sail your cloud.</em></p>

<p align="center">
  <a href="https://github.com/fiztoz/galeon/actions/workflows/ci.yml"><img src="https://github.com/fiztoz/galeon/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/security-policy-lightgrey" alt="Security policy"></a>
</p>

<p align="center">
A fast, lightweight desktop client for object & remote storage —<br>
Rust + Tauri + React, built as a modern alternative to Cyberduck and Transmit.<br>
<strong>MIT licensed</strong> · no telemetry · no account · secrets in your OS keychain.
</p>

---

**Gale** (wind at force) × **Galleon** (the heavy-cargo treasure ship): a vessel built to move heavy cargo at the speed of wind. No JVM, no Electron — cold start in under a second, under 150 MB of RAM while it works.

## Features

**Protocols**

- 🪣 Any S3-compatible storage — AWS, MinIO, Cloudflare R2, Wasabi, B2, DigitalOcean Spaces (provider presets pre-fill endpoint quirks; path-style & virtual-host, custom endpoints, storage classes, server-side metadata)
- 📁 SFTP, FTP and FTPS — including password auth and importing hosts straight from `~/.ssh/config`
- 🔌 Optional **SSH tunnel** forwarding for S3 and SFTP, with reusable tunnel profiles

**Transfers**

- ⚡ Parallel chunked uploads/downloads with live speed metrics and bandwidth schedules
- ⏸ Pause / resume / cancel, a persistent queue that survives restarts, and automatic retry with backoff on network blips
- 🧩 Conflict resolution (skip / overwrite / rename) and `.part`-based download resume

**Day-to-day**

- 🧭 First-run onboarding, keyboard-first navigation, and a ⌘K command palette
- 🖥 **Dual-pane mode** — local filesystem beside the remote bucket; upload to the folder you are looking at, or "Download here"
- ☀️ Light, dark, or follow-macOS theme
- ✏️ Open a remote file in your external editor and re-upload on save; preview images, text and PDFs inline
- 🔄 One-way sync between a local folder and a remote prefix, on a schedule or on demand
- 🔗 Presigned URL sharing (download and upload grants) with expiry control and history
- 🔐 Connection profiles with secrets in the **OS keychain** — never in config files; export the profiles you pick and import several files at once, with an explicit, hash-confirmed opt-in for secrets
- 🤖 Read-only **MCP server** (`galeon mcp`) so AI apps can list, search and read files through your saved connections, without ever seeing the keys — see [docs/MCP.md](docs/MCP.md)

## Platform support

**macOS is the primary shipping target** (Apple Silicon + Intel universal `.dmg`). **Windows** ships an **unsigned** NSIS `.exe` installer. **Linux** ships an **unsigned** `.deb` and AppImage. All but the `.deb` update from inside the app. CI runs the Rust unit tier on all three; Linux also runs the MinIO transfer-integrity e2e tier.

## Install (macOS)

Download the `.dmg` from [Releases](https://github.com/fiztoz/galeon/releases) and
drag **Galeon** into **Applications**. Each release states whether it is notarized.
If it is not, try **right-click → Open** once; if macOS still blocks the app,
follow the [first-launch guidance](docs/RELEASE_MACOS.md#install-a-downloaded-release).
No Apple account or Terminal workaround is required to install.

From the first notarized release on, Galeon checks GitHub once a day for a new version
and installs it when you agree. **Settings → Updates** turns the check off.

## Install (Windows)

Download the `.exe` installer from [Releases](https://github.com/fiztoz/galeon/releases)
and run it. Windows builds are **unsigned**, so SmartScreen may warn on first run —
choose **More info → Run anyway** only if you trust the download, and verify the
`SHA256SUMS` file published alongside the installer.

Versions after 1.0.0-alpha.14 update themselves like the macOS app.

## Install (Linux)

Download the `.deb` (Debian/Ubuntu: `sudo apt install ./Galeon_*.deb`) or the
AppImage (`chmod +x` then run) from [Releases](https://github.com/fiztoz/galeon/releases).
Linux bundles are **unsigned**. Verify `SHA256SUMS` the same way as the other
artifacts.

AppImages after 1.0.0-alpha.14 update themselves like the macOS app, if you keep the file
in a folder you can change. For the `.deb`, download each new version.

## Development

Install **Rust 1.95+ / Cargo**, **Bun**, and **Node.js 22.12+** (or a compatible newer
release) first. On macOS you also need **Xcode Command Line Tools**; on Windows use
the **MSVC** Rust toolchain with **VS Build Tools**, the **WebView2 Runtime**, and
**Strawberry Perl** (needed to compile the vendored OpenSSL in the SFTP/SSH stack).
Python 3.11+ runs the release tooling tests; Docker is only needed for MinIO
integration tests. See
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for OS setup.

```sh
git clone https://github.com/fiztoz/galeon.git
cd galeon
bun install --frozen-lockfile
bun run tauri dev                 # run the app
./scripts/build-dmg-silicon.sh     # local ad-hoc signed macOS bundle
bun run tauri build                # Windows: produces the NSIS .exe installer
```

Checks and tests:

```sh
bun run --bun tsc --noEmit
bun run test:frontend
python3 -m unittest discover -s tests/release -v
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib -- --skip integrity_e2e
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --lib --tests -- -D warnings
```

The transfer-integrity tier (66 tests) needs a local MinIO — `./scripts/dev-minio.sh up && ./scripts/dev-minio.sh seed`, then drop the `--skip`. See [docs/TEST_INFRA.md](docs/TEST_INFRA.md).

## Contributing

[AGENTS.md](AGENTS.md) is the engineering contract for humans and coding agents alike: where each piece of logic is allowed to live, the file-size ceiling, the secrets rules, and the commit discipline. [DESIGN.md](DESIGN.md) governs UI. Read both before a non-trivial change.

This is a hobby project on a hobby schedule. Open an issue before taking on anything large.

## License

Galeon is [MIT licensed](LICENSE). It ships with no warranty and no telemetry.

### Releases

Pushing a matching `v*` tag builds the universal `.dmg`, the Windows `.exe`
installer, and the Linux `.deb` / AppImage in CI. macOS is **ad-hoc signed by
default and needs no Apple secrets**; Developer ID and notarization are optional.
Windows and Linux installers are **unsigned**. See
[docs/RELEASE_MACOS.md](docs/RELEASE_MACOS.md) for the macOS release checklist,
repository setup, and artifact verification.

Stack: Tauri v2 · Rust (tokio + [OpenDAL](https://opendal.apache.org)) · React + TypeScript · TailwindCSS · Bun.

## Project docs

- [**Agent conventions**](AGENTS.md) — architecture map, code-quality bar, docs/release rules for contributors and coding agents
- [Quick start](docs/QUICK_START.md) — first launch, profiles, credentials, settings
- [Product direction](docs/DIRECTION.md) — what Galeon is, pillars, non-goals
- [Roadmap](docs/ROADMAP.md) — Skiff → … → Carrack → **Tender (public ship, done)** → Galleon (store-grade install)
- [macOS release](docs/RELEASE_MACOS.md) — tag-driven CI, ad-hoc signing, optional notarization, repository setup
- [SFTP setup](docs/SFTP_SETUP_GUIDE.md) — key/password auth and troubleshooting
- [MCP server](docs/MCP.md) — let AI apps (Claude, Cursor) browse and read your saved connections, read-only
- [Test infrastructure](docs/TEST_INFRA.md) — MinIO-backed integration/e2e notes
- [Design system](DESIGN.md) — semantic UI rules for agents and contributors
- [Brand guidelines](branding/BRANDING.md) — logo system, palette, typography, voice
- [Security & disclosure](SECURITY.md) — how Galeon handles credentials, and how to report a problem
