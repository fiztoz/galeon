# Galeon — Roadmap

Releases are codenamed after sailing ships, smallest to largest — the fleet grows with the product. Versions are intentions, not promises; this is a hobby project and the pillars in [DIRECTION.md](DIRECTION.md) decide ties.

```
v0.1 Skiff ──▶ v0.2 Sloop ──▶ v0.3 Brigantine ──▶ v0.4 Frigate ──▶ v0.5 Carrack ──▶ v0.9 Tender ──▶ v1.0 Galleon
                                                                                    public ship     store-grade
                                                                                    (v0.9 done → next: v1.0)
```

---

## Current distribution posture

Galeon is a **public repository with CI-built releases**. Source, issues, and the
macOS `.dmg` artifacts produced by `.github/workflows/release.yml` are all public.

| Do now | Still deferred |
|--------|----------------|
| Public repo; CI builds macOS `.dmg`, Windows `.exe`, Linux `.deb`/AppImage on a `v*` tag → GitHub Release | Signed Windows installer |
| macOS **Developer ID** + **notarization** and in-app updates (macOS, Windows, Linux AppImage), enabled by signing mode and CI secrets | — |
| Ad-hoc builds stay possible, explicitly labelled **not notarized**, with the Gatekeeper step documented | — |
| Product polish users actually feel | Docs site, published Cyberduck/FileZilla benchmark comparison |

**The honest constraint:** a build that is not notarized still trips Gatekeeper on
first launch for anyone who didn't build it themselves. Publishing the source and
the artifact doesn't change that. Whenever a release is not notarized, its copy
explains the per-app Gatekeeper approval flow in [RELEASE_MACOS.md](RELEASE_MACOS.md),
rather than implying a store-grade install.

Install story: download the `.dmg` from the README link → drag Galeon to Applications →
open it (**right-click → Open** the first time if the build is not notarized) →
later versions install from inside the app, once a notarized version is installed.

Technical notes: [RELEASE_MACOS.md](RELEASE_MACOS.md). Agent rules: [AGENTS.md](../AGENTS.md) §6.

---

## ✅ v0.1 — Skiff *(Phases 1–5 complete)*

The smallest thing that floats. Already done:

- S3-compatible engine on OpenDAL (path-style + virtual-host, custom endpoints, storage class)
- Streaming uploads/downloads with live speed/progress events; drag-and-drop in
- Full object management: folders, rename, recursive delete, batch select/delete/download
- Saved connection profiles with secrets in the **OS keyring**
- Presigned URL sharing with history log
- Search, quick filters, column sorting
- Verified: 60 fps under load, < 150 MB RAM, no binary data over IPC

## ✅ v0.2 — Sloop · *Bulletproof transfers*

The transfer engine grew up before anything widened. All landed:

- ✅ **Multipart / parallel-chunk** uploads & downloads (concurrent chunks)
- ✅ **Pause / resume / cancel** per transfer; auto-**retry with backoff** on network blips
- ✅ **Persistent queue** — transfers survive app restart
- ✅ Conflict policy on collision: overwrite / skip / rename, with "apply to all"
- ✅ Copy & move objects between folders; Move/Copy share one destination dialog
- ✅ Checksum verification after transfer (MD5 + multipart ETag reconstruction)
- ✅ Bandwidth rules, including off-peak schedules

*Definition of done:* yank the Wi-Fi mid-100GB-upload, reconnect, and the queue finishes without user action.

## v0.3 — Brigantine · *Every sea*

Cash in the OpenDAL bet — generalize the connection model from "S3 profile" to "storage profile."

- ✅ **SFTP** and **FTP/FTPS** (the Cyberduck-parity must-haves) — in tree, with native password/key session tests and `~/.ssh/config` import
- ✅ **WebDAV** — endpoint-root URLs (Nextcloud/ownCloud, NAS boxes), optional username/password for anonymous shares
- ✅ **Azure Blob** — account name + account key (shared-key auth), container in the bucket field, URL derived from the account name or overridden for sovereign clouds
- ✅ **Google Cloud Storage** — service-account JSON file on disk (path stored, key stays local) or pasted JSON into the keyring
- **Backblaze B2 native** — still open; B2's S3-compatible API already works through its provider preset, so the native API adds little for a desktop client. Revisit only if a user reports a B2 feature the S3 path can't reach.
- ✅ **Provider presets**: AWS / Cloudflare R2 / MinIO / Wasabi / B2 / DigitalOcean Spaces pre-fill endpoint quirks (`src/components/connection/presets.ts`)
- ✅ Protocol-agnostic capabilities model (`ProtocolCapabilities` travels with the profile)

*Definition of done:* a Cyberduck user can migrate their five most-used bookmarks in five minutes.

## ✅ v0.4 — Frigate · *Power UX*

The release that makes people switch and stay.

- ✅ **Edit in external editor**: open remote file, watch for saves, auto re-upload
- ✅ **Quick preview** pane: images, text, PDFs inline, plus object metadata in the inspector
- ✅ **Command palette** (⌘K): jump to profile, path, or action
- ✅ **Dual-pane mode**: local ⇄ remote side by side — `LocalPane` beside the remote Explorer (⌥⌘L / toolbar / ⌘K), local→remote upload and remote→local "Download here", toggle + last directory persisted in `app_settings.json`, **resizable split** (`SplitPane`: pointer drag, keyboard-operable separator, snap-to-collapse, double-click reset, ratio persisted). ✅ **Drag between the panes** via custom MIME types so Finder/Explorer OS drops keep using Tauri's native path.
- ✅ Light theme (System / Dark / Light, follows macOS live) — see DESIGN.md §2
- ✅ Keyboard navigation; object properties inspector

## ✅ v0.5 — Carrack · *Sync & integrity* *(Phases 11–12 complete)*

- **One-way sync** with dry-run diff ✅
- Checksum-based comparison; re-runnable sync profiles ✅
- **Transfer scheduling** for sync profiles ✅
- **Off-peak bandwidth rules** on connection profiles ✅

## ✅ v0.9 — Tender · *Public-ship readiness* *(complete)*

Stability and UX good enough to publish.

**Landed:**

- macOS `.dmg` build path, now driven by **CI** on tag rather than by hand
- First-run onboarding + offline trust messaging (Phase 14) ✅
- Credential session cache, lazy keyring reads, Lock credentials now (Phase 14) ✅
- Native-feeling macOS chrome (overlay titlebar, system menu) ✅
- Profile import/export, SSL bypass path for lab MinIO ✅
- Transfer auto-retry + backoff; conflict skip/overwrite/rename; multipart concurrent chunks ✅
- Explorer / connection polish: neutral S3 defaults, reliable double-click connect, empty-state CTAs, clearer errors ✅
- **CI gate** — fmt, clippy `-D warnings`, the Rust suite, tsc, Vite build ✅
- **Architecture pass** — `lib.rs` 7,176 → ~180 lines; commands split into 18 feature modules ✅
- **Dual-pane browser** (local ⇄ remote) first increment ✅
- **Light theme** (system / dark / light) ✅
- **Resizable dual-pane split** (`SplitPane`) — pointer drag, keyboard-operable
  separator, snap-to-collapse so one pane can take the full width, double-click to
  reset, ratio persisted in `app_settings.json` ✅
- MIT license, SECURITY.md, public-facing README, CSP, release CI ✅

**Open follow-ups:**

- ~~Self-host the UI fonts so a launch makes no third-party request~~ ✅ vendored
  under OFL in `public/fonts/`; CSP now allows no external host at all
- ✅ Native macOS smoke pass (2026-09-17): a local debug app bundle loaded the
  embedded UI, connected to MinIO through real IPC, and uploaded/downloaded a
  fixture with identical SHA-256. Since 1.0.0-alpha.15 the release check installs and
  opens each notarized release on fresh macOS, Windows and Linux machines. A real
  transfer from a fresh install on Windows and Linux remains open; see
  [TEST_INFRA.md](TEST_INFRA.md).
- ✅ Drag **between** the panes (1.0.0-alpha.4). In-app drags use custom MIME types
  (`application/x-galeon-local-paths` / `application/x-galeon-remote-keys`); drop
  targets only `preventDefault` when that MIME is present, so Finder/Explorer OS
  drops still reach Tauri's native `dragDropEnabled` handler. Explicit
  keyboard-reachable actions remain ("Upload to remote", "Download here").

*Definition of done:* a stranger can clone or download, use Galeon for real work,
and the repo states its install friction honestly.

## 🧊 v1.0 — Galleon · *Store-grade install*

The public repo and CI releases already exist; what is left here is removing the
install friction, not opening the doors.

- ✅ **Developer ID** sign + **notarize** + staple macOS `.dmg` (Gatekeeper clean) — the app since 1.0.0-alpha.12, the `.dmg` itself since 1.0.0-alpha.13
- ✅ One stable public download link per system + short install copy (download → open → Applications → launch), kept on the newest release by CI
- ✅ **In-app updates** on macOS, Windows and the Linux AppImage (`tauri-plugin-updater`) from public release assets, no PAT in the app
- Windows `.msi` if an MSI is still wanted (NSIS `.exe` already ships); Linux `.deb` / AppImage already ship from CI as of 1.0.0-alpha.4
- Docs site; i18n scaffolding
- Published **benchmark comparison** vs Cyberduck & FileZilla (the harness exists; public rival numbers wait for this milestone)

*Definition of done:* a stranger downloads Galeon and installs without Terminal folklore.

> Opt-in crash reporting was dropped from this list: it contradicts DIRECTION.md's
> no-telemetry pillar and nobody has asked for it.

---

## 🌅 Beyond the horizon (post–public-1.0 candidates)

- **Mount as local drive** (FUSE / WinFsp) — deliberately deferred  
- **`galeon` CLI** sharing the Rust core crate  
- **Encrypted vaults** (Cryptomator-compatible)  
- Plugin / extension API for community protocols  

---

## Cross-cutting workstreams (every phase)

- **CI:** ✅ in place — `.github/workflows/ci.yml` gates `cargo fmt --check`,
  `clippy --lib --tests -D warnings`, the Rust suite, `tsc --noEmit`, and the Vite
  build. Linux runs the full suite against MinIO via `scripts/dev-minio.sh`;
  macOS runs the unit tier. Details: [TEST_INFRA.md](TEST_INFRA.md)  
- **Repo hygiene:** keep `docs/` operational — direction, roadmap, setup, release notes. Code + this roadmap are source of truth for “what’s next.”  
- **Benchmarks:** optional scripts for regressions; **public** comparison marketing waits for v1.0  

---

## Decision log (distribution)

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Audience | **Public** | Source repo, issues, and CI-built release artifacts are public; install friction is documented honestly rather than papered over |
| Public installer releases | **Yes — built by CI on tag** | Supersedes the earlier "deferred" call. Artifacts come from `.github/workflows/release.yml`, never from a hand-run local script |
| Apple paid program | Enrolled | `MACOS_SIGNING_MODE=developer-id` publishes signed, notarized builds; ad-hoc remains the fallback for forks |
| In-app updates | **macOS, Windows, Linux AppImage** | Offered only when the macOS build is notarized; signed with a separate updater key. A `.deb` belongs to the package manager, so it stays a manual download |
| Update hosting | Static JSON on the `update-feed` release | GitHub's `releases/latest` skips prereleases; no server to run and no GitHub PAT inside the app |
| Bundle identifier | Keep `com.fizto.galeon` | It is also the keyring namespace and `app_config_dir`; renaming orphans existing users' credentials and profiles without a migration (AGENTS.md §6) |
| Third-party runtime requests | **Only the update check** | Once a day to GitHub, no identifier sent, off switch in Settings, skipped on first launch. UI fonts are vendored under OFL in `public/fonts/` and the CSP names no external host |
