//! In-app updates for the signed macOS build.
//!
//! The feed is a static JSON file on one fixed GitHub release (`update-feed`).
//! `.github/workflows/release.yml` rewrites it after publishing a notarized
//! release. GitHub's own `releases/latest` cannot be the feed: it skips
//! prereleases, which is every build before 1.0.
//!
//! These URLs are baked into every installed copy. Moving the feed strands
//! those copies on the version they have, so treat both as permanent.

use tauri::{Runtime, Url};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

const STABLE_FEED: &str =
    "https://github.com/fiztoz/galeon/releases/download/update-feed/stable.json";
const PRERELEASE_FEED: &str =
    "https://github.com/fiztoz/galeon/releases/download/update-feed/prerelease.json";

/// Only the check is bounded; a download may take as long as the link needs.
const CHECK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// Dev builds run outside an `.app` bundle, so there is nothing to replace.
pub const SUPPORTED: bool = !cfg!(debug_assertions);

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

/// Download the offered release, verify its signature, and swap it in for the
/// running bundle. The new version starts on the next launch. Returns the
/// version installed.
pub async fn install_update<R: Runtime>(
    app: &tauri::AppHandle<R>,
    mut on_percent: impl FnMut(u8) + Send,
) -> Result<String, String> {
    let update = find_update(app)
        .await?
        .ok_or("This update is no longer offered. Check for updates again.")?;

    let mut received = 0;
    let mut reported = None;
    update
        .download_and_install(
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
    Ok(update.version)
}

/// `None` while the server has not said how large the download is.
fn percent_done(received: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|total| *total > 0)?;
    Some((received.saturating_mul(100) / total).min(100) as u8)
}

/// Say what went wrong and what to do, for the cases a user can act on.
fn explain(error: Error) -> String {
    match error {
        // A mounted DMG, or the read-only copy macOS runs a quarantined app from.
        Error::Io(e) if e.kind() == std::io::ErrorKind::ReadOnlyFilesystem => {
            "Galeon is running from a read-only location. Move it to your Applications folder, \
             open it from there, then update again."
                .to_string()
        }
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
    fn a_read_only_location_tells_the_user_to_move_the_app() {
        let read_only = std::io::Error::from(std::io::ErrorKind::ReadOnlyFilesystem);
        assert!(explain(Error::Io(read_only)).contains("Applications folder"));
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert!(!explain(Error::Io(denied)).contains("read-only"));
    }

    #[test]
    fn a_signature_failure_says_nothing_was_installed() {
        assert!(explain(Error::MissingSignedVersion).contains("was not installed"));
    }
}
