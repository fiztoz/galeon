//! Galeon's saved connections as the MCP server sees them: the profile list
//! from `config.json`, their secrets from the OS keyring, and the sessions
//! opened from them.

use crate::*;
use std::path::{Path, PathBuf};

/// Overrides the config directory. For tests and unusual installs; the
/// default matches the app's own (`app_config_dir`).
pub const CONFIG_DIR_ENV: &str = "GALEON_CONFIG_DIR";

const CONFIG_FILE: &str = "config.json";

/// Galeon's config directory, where the app keeps `config.json`.
///
/// Tauri's `app_config_dir` is the platform config directory joined with the
/// bundle identifier, which is also the keyring service name (AGENTS.md 6), so
/// the MCP server finds the same profiles the app saved.
pub fn config_dir() -> Result<PathBuf, String> {
    config_dir_from(std::env::var_os(CONFIG_DIR_ENV), dirs::config_dir())
}

pub(super) fn config_dir_from(
    override_dir: Option<std::ffi::OsString>,
    platform_config_dir: Option<PathBuf>,
) -> Result<PathBuf, String> {
    if let Some(dir) = override_dir.filter(|dir| !dir.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    platform_config_dir
        .map(|dir| dir.join(credentials::KEYRING_SERVICE))
        .ok_or_else(|| "Could not find this system's config directory.".to_string())
}

/// What `list_connections` shows for a profile. Built field by field so a
/// secret can never ride along: no keys, passwords, usernames or key paths.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionSummary {
    pub id: String,
    pub name: String,
    pub protocol: String,
    /// Where the connection points: a bucket or container, a host, or a URL.
    pub location: String,
}

impl ConnectionSummary {
    pub fn of(profile: &ConnectionProfile) -> Self {
        let protocol = session_open::profile_protocol(profile);
        let text = |value: &Option<String>| {
            value
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_string)
        };
        let location = match protocol.as_str() {
            "sftp" | "ftp" | "ftps" => {
                let host = text(&profile.host).unwrap_or_default();
                match profile.port {
                    Some(port) => format!("{host}:{port}"),
                    None => host,
                }
            }
            "webdav" => text(&profile.endpoint).unwrap_or_default(),
            _ => match (text(&profile.bucket), text(&profile.endpoint)) {
                (Some(bucket), Some(endpoint)) => format!("{bucket} at {endpoint}"),
                (Some(bucket), None) => bucket,
                (None, Some(endpoint)) => endpoint,
                (None, None) => String::new(),
            },
        };
        Self {
            id: profile.id.clone(),
            name: profile.name.clone(),
            protocol,
            location,
        }
    }
}

/// Pick the profile a tool call names: an exact id first, then a
/// case-insensitive name. Two profiles with the same name must be told apart
/// by id.
pub(super) fn find_profile(
    profiles: Vec<ConnectionProfile>,
    query: &str,
) -> Result<ConnectionProfile, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("Name a connection (its id or name from list_connections).".to_string());
    }
    if let Some(profile) = profiles.iter().find(|p| p.id == query) {
        return Ok(profile.clone());
    }
    let mut named: Vec<ConnectionProfile> = profiles
        .into_iter()
        .filter(|p| p.name.trim().eq_ignore_ascii_case(query))
        .collect();
    match named.len() {
        0 => Err(format!(
            "No saved connection is called \"{query}\". Call list_connections to see them."
        )),
        1 => Ok(named.remove(0)),
        _ => Err(format!(
            "More than one saved connection is called \"{query}\". Use its id instead: {}.",
            named
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

/// Fill a saved profile with its secrets, the way the app's saved-profile
/// connect does (`useConnectionProfiles` / `doConnectProfile`): S3 keys go on
/// the profile, every other protocol's secret is the `password` argument, and
/// a GCS JSON file path wins over a pasted credential.
///
/// Returns the profile, the protocol password and the SSH tunnel password.
pub(super) fn with_saved_secrets(
    mut profile: ConnectionProfile,
    cache: &credentials::CredentialCache,
    config_dir: &Path,
) -> Result<(ConnectionProfile, Option<String>, Option<String>), String> {
    let protocol = session_open::profile_protocol(&profile);
    let (access_key, secret_key) =
        credentials::load_credentials_cached(cache, &profile.id, now_ms())?;

    let password = match protocol.as_str() {
        "s3" => {
            if access_key.is_none() || secret_key.is_none() {
                return Err(format!(
                    "\"{}\" has no saved access keys. Open it in Galeon, enter the keys and save the connection, then try again.",
                    profile.name
                ));
            }
            profile.access_key = access_key;
            profile.secret_key = secret_key;
            None
        }
        "gcs" if profile.credential_path.is_some() => None,
        _ => secret_key,
    };
    // The app's saved-profile connect sends the TLS bypass for S3 only.
    if protocol != "s3" {
        profile.danger_disable_ssl_verification = None;
    }

    // An embedded tunnel keeps its password under the connection's own id; a
    // reusable tunnel profile is resolved (and its password loaded) below.
    let tunnel_password = if profile.ssh_tunnel.is_some() && profile.ssh_tunnel_profile_id.is_none()
    {
        credentials::load_ssh_tunnel_password_cached(cache, &profile.id, now_ms())?
    } else {
        None
    };
    let (profile, tunnel_password) = resolve_ssh_tunnel_profile_with(
        |id| ssh_tunnel_profiles::get_profile_in_dir(config_dir, id),
        cache,
        profile,
        tunnel_password,
    )?;
    Ok((profile, password, tunnel_password))
}

/// The saved connections plus the sessions this server has opened from them.
///
/// Sessions stay open for the life of the server so a run of tool calls does
/// not reconnect each time. Secrets are read lazily, on first use of a
/// connection, through the same short-lived cache the app uses.
pub struct ConnectionStore {
    config_dir: PathBuf,
    cache: credentials::CredentialCache,
    sessions: tokio::sync::Mutex<HashMap<String, session_open::OpenedSession>>,
}

impl ConnectionStore {
    pub fn new(config_dir: PathBuf) -> Self {
        Self {
            config_dir,
            cache: credentials::CredentialCache::new(),
            sessions: tokio::sync::Mutex::new(HashMap::new()),
        }
    }

    /// The credential cache, so tests can seed secrets without a keyring.
    #[cfg(test)]
    pub(crate) fn credential_cache(&self) -> &credentials::CredentialCache {
        &self.cache
    }

    /// Every saved connection, in the app's order.
    pub fn profiles(&self) -> Result<Vec<ConnectionProfile>, String> {
        Ok(read_config_file(&self.config_dir.join(CONFIG_FILE))?.profiles)
    }

    /// The saved connection a tool call names by id or name.
    pub fn find(&self, query: &str) -> Result<ConnectionProfile, String> {
        find_profile(self.profiles()?, query)
    }

    /// A live session for `profile`, opening one on first use.
    pub async fn session(&self, profile: &ConnectionProfile) -> Result<StorageSession, String> {
        let mut sessions = self.sessions.lock().await;
        if let Some(opened) = sessions.get(&profile.id) {
            return Ok(opened.session.clone());
        }
        let (prepared, password, tunnel_password) =
            with_saved_secrets(profile.clone(), &self.cache, &self.config_dir)?;
        let opened =
            session_open::open_storage_session(prepared, password, tunnel_password).await?;
        let session = opened.session.clone();
        sessions.insert(profile.id.clone(), opened);
        Ok(session)
    }

    /// Drop a connection's session so the next call reconnects. Used after a
    /// failed call, which may mean the server closed the connection.
    pub async fn forget(&self, profile_id: &str) {
        self.sessions.lock().await.remove(profile_id);
    }
}
