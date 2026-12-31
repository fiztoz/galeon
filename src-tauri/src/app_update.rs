//! In-app updates for the macOS app, the Windows installer and the Linux AppImage.
//!
//! The feed is a static JSON file on one fixed GitHub release (`update-feed`).
//! `.github/workflows/release.yml` rewrites it after publishing a notarized
//! release. GitHub's own `releases/latest` cannot be the feed: it skips
//! prereleases, which is every build before 1.0.
//!
//! These URLs are baked into every installed copy. Moving the feed strands
//! those copies on the version they have, so treat both as permanent.

use std::io::ErrorKind;
use std::sync::Mutex;

use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{Manager, Runtime, Url};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

const STABLE_FEED: &str =
    "https://github.com/fiztoz/galeon/releases/download/update-feed/stable.json";
const PRERELEASE_FEED: &str =
    "https://github.com/fiztoz/galeon/releases/download/update-feed/prerelease.json";

/// Only the check is bounded; a download may take as long as the link needs.
const CHECK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// A verified update waiting for the restart that installs it. Windows only:
/// its installer closes the app, so it must not run before the user agrees.
#[derive(Default)]
pub struct Downloaded(Mutex<Option<(Update, Vec<u8>)>>);

/// Whether this copy can replace itself with a newer one.
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
pub fn supported<R: Runtime>(app: &tauri::AppHandle<R>) -> bool {
    #[cfg(target_os = "linux")]
    let has_appimage = app.env().appimage.is_some();
    #[cfg(not(target_os = "linux"))]
    let has_appimage = false;

    // Dev builds were never installed, so there is nothing to replace.
    !cfg!(debug_assertions) && replaces_itself(bundle_type(), has_appimage)
}

fn replaces_itself(bundle: Option<BundleType>, has_appimage: bool) -> bool {
    match bundle {
        Some(BundleType::App | BundleType::Nsis) => true,
        // Unpacked, an AppImage no longer knows which file it came from.
        Some(BundleType::AppImage) => has_appimage,
        // A .deb belongs to the package manager and needs root to change.
        _ => false,
    }
}

/// A stable build is only offered stable releases. A prerelease build is
/// offered every release, so it also moves on to the stable one that follows.
fn feed_url(running_prerelease: bool) -> &'static str {
    if running_prerelease {
        PRERELEASE_FEED
    } else {
        STABLE_FEED
    }
}

/// The newer release the feed offers, if any.
pub async fn find_update<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<Option<Update>, String> {
    let prerelease = !app.package_info().version.pre.is_empty();
    let feed = Url::parse(feed_url(prerelease)).map_err(|e| e.to_string())?;
    let updater = app
        .updater_builder()
        .endpoints(vec![feed])
        .map_err(explain)?
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(explain)?;
    updater.check().await.map_err(explain)
}

/// Download the offered release and verify its signature. macOS and Linux swap it
/// in for the running copy at once; Windows leaves that to [`restart`]. Returns
/// the version that the next restart opens.
pub async fn install_update<R: Runtime>(
    app: &tauri::AppHandle<R>,
    mut on_percent: impl FnMut(u8) + Send,
) -> Result<String, String> {
    let update = find_update(app)
        .await?
        .ok_or("This update is no longer offered. Check for updates again.")?;

    let mut received = 0;
    let mut reported = None;
    let package = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                let percent = percent_done(received, total);
                // One message per whole percent, not one per network chunk.
                if percent != reported {
                    reported = percent;
                    percent.into_iter().for_each(&mut on_percent);
                }
            },
            || {},
        )
        .await
        .map_err(explain)?;

    let version = update.version.clone();
    if cfg!(windows) {
        *app.state::<Downloaded>().0.lock().unwrap() = Some((update, package));
    } else {
        update.install(package).map_err(explain)?;
    }
    Ok(version)
}

/// Restart into the installed update. On Windows this starts the installer, which
/// closes this copy and opens the new one, so it returns only if that failed.
pub fn restart<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    let downloaded = app.state::<Downloaded>().0.lock().unwrap().take();
    if let Some((update, package)) = downloaded {
        update.install(package).map_err(explain)?;
    }
    app.request_restart();
    Ok(())
}

/// `None` while the server has not said how large the download is.
fn percent_done(received: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|total| *total > 0)?;
    Some((received.saturating_mul(100) / total).min(100) as u8)
}

const UNREPLACEABLE: &str = if cfg!(target_os = "linux") {
    "Galeon can't replace its AppImage in this folder. Move the file to a folder you can change, \
     open it from there, then update again."
} else {
    "Galeon is running from a read-only location. Move it to your Applications folder, \
     open it from there, then update again."
};

/// Say what went wrong and what to do, for the cases a user can act on.
fn explain(error: Error) -> String {
    match error {
        // An AppImage in a folder that only root can change.
        Error::TempDirNotOnSameMountPoint => UNREPLACEABLE.to_string(),
        Error::Io(e) if cfg!(target_os = "linux") && e.kind() == ErrorKind::PermissionDenied => {
            UNREPLACEABLE.to_string()
        }
        // A mounted DMG, or the read-only copy macOS runs a quarantined app from.
        Error::Io(e) if e.kind() == ErrorKind::ReadOnlyFilesystem => UNREPLACEABLE.to_string(),
        Error::Reqwest(_) | Error::Network(_) | Error::ReleaseNotFound => {
            "Couldn't reach GitHub for the update. Check your connection and try again.".to_string()
        }
        Error::Minisign(_) | Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion => {
            format!("The update failed its signature check and was not installed ({error}).")
        }
        other => format!("The update could not be completed: {other}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_builds_are_never_offered_prereleases() {
        assert_eq!(feed_url(false), STABLE_FEED);
        assert_eq!(feed_url(true), PRERELEASE_FEED);
        assert_ne!(STABLE_FEED, PRERELEASE_FEED);
    }

    #[test]
    fn feeds_are_fetched_over_https() {
        for feed in [STABLE_FEED, PRERELEASE_FEED] {
            assert_eq!(Url::parse(feed).unwrap().scheme(), "https", "{feed}");
        }
    }

    #[test]
    fn percent_is_bounded_and_unknown_without_a_length() {
        assert_eq!(percent_done(10, None), None);
        assert_eq!(percent_done(10, Some(0)), None);
        assert_eq!(percent_done(1, Some(3)), Some(33));
        assert_eq!(percent_done(5, Some(3)), Some(100));
    }

    #[test]
    fn only_copies_that_own_their_files_update_themselves() {
        assert!(replaces_itself(Some(BundleType::App), false));
        assert!(replaces_itself(Some(BundleType::Nsis), false));
        assert!(replaces_itself(Some(BundleType::AppImage), true));
        assert!(!replaces_itself(Some(BundleType::AppImage), false));
        assert!(!replaces_itself(Some(BundleType::Deb), false));
        // An AppImage's variables leak into the programs it starts.
        assert!(!replaces_itself(Some(BundleType::Deb), true));
        assert!(!replaces_itself(None, true));
    }

    #[test]
    fn a_location_that_cannot_change_tells_the_user_to_move_the_app() {
        let io = |kind: ErrorKind| explain(Error::Io(kind.into()));
        assert_eq!(io(ErrorKind::ReadOnlyFilesystem), UNREPLACEABLE);
        assert_eq!(explain(Error::TempDirNotOnSameMountPoint), UNREPLACEABLE);
        // Elsewhere a refusal has other causes, so moving the app is bad advice.
        let denied = io(ErrorKind::PermissionDenied);
        assert_eq!(denied == UNREPLACEABLE, cfg!(target_os = "linux"));
    }

    #[test]
    fn a_signature_failure_says_nothing_was_installed() {
        assert!(explain(Error::MissingSignedVersion).contains("was not installed"));
    }
}
