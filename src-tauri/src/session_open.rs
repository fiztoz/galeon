//! Opening a storage session from a connection profile.
//!
//! This is the one place that turns a `ConnectionProfile` plus its secrets into
//! a live `StorageSession`. The `connect_storage` command and the MCP server
//! (`mcp`) both open sessions through it, so a protocol is wired in exactly
//! once (AGENTS.md 3.1). Registering the session in `GaleonEngine` is a
//! separate step, because the MCP server keeps its own session table.

use crate::*;

/// A freshly opened session and the runtime pieces that must live as long as it.
pub(crate) struct OpenedSession {
    pub(crate) session: StorageSession,
    /// S3 details for the metadata client; `None` for every other protocol.
    pub(crate) s3_config: Option<s3_metadata::S3SessionConfig>,
    /// SSH forwarding that carries the session. Dropping it closes the tunnel,
    /// so it must be kept beside the session.
    pub(crate) tunnel: Option<ssh_tunnel::SshTunnel>,
}

/// The profile's protocol, lower-cased, with S3 as the default.
pub(crate) fn profile_protocol(profile: &ConnectionProfile) -> String {
    profile
        .protocol
        .as_deref()
        .unwrap_or("s3")
        .trim()
        .to_ascii_lowercase()
}

/// Open a session for `profile`.
///
/// `password` is the protocol secret for everything but S3 (SFTP/FTP password,
/// WebDAV password, Azure account key, pasted GCS JSON); S3 reads its keys from
/// the profile itself. A reusable SSH tunnel profile must already be resolved
/// into `profile.ssh_tunnel` (see `resolve_ssh_tunnel_profile_with`).
pub(crate) async fn open_storage_session(
    profile: ConnectionProfile,
    password: Option<String>,
    ssh_tunnel_password: Option<String>,
) -> Result<OpenedSession, String> {
    let protocol = profile_protocol(&profile);
    let (profile, tunnel) = ssh_tunnel::open_for_profile(profile, ssh_tunnel_password).await?;

    match protocol.as_str() {
        "s3" => {
            let mut profile = profile;
            let (op, configured) = s3_connect::open_s3_operator(
                s3_connect::S3ConnectParams {
                    endpoint: profile.endpoint.clone(),
                    region: profile.region.clone(),
                    access_key: profile.access_key.clone(),
                    secret_key: profile.secret_key.clone(),
                    bucket: profile.bucket.clone(),
                    use_virtual_host_style: profile.use_virtual_host_style,
                    storage_class: profile.storage_class.clone(),
                    danger_disable_ssl_verification: profile.danger_disable_ssl_verification,
                },
                s3_connect::OperatorLayerConfig {
                    max_bandwidth_bytes_per_sec: resolve_bandwidth_limit_bytes_per_sec(
                        &profile,
                        now_ms(),
                    ),
                },
                "S3 connection check failed",
            )
            .await?;

            profile.endpoint = configured.endpoint.clone();
            profile.region = configured.region.clone();
            profile.access_key = configured.access_key.clone();
            profile.secret_key = configured.secret_key.clone();
            profile.bucket = Some(configured.bucket.clone());

            let s3_config = build_s3_session_config(
                &profile,
                configured
                    .access_key
                    .ok_or_else(|| "S3 access key is required.".to_string())?,
                configured
                    .secret_key
                    .ok_or_else(|| "S3 secret key is required.".to_string())?,
            )?;
            Ok(OpenedSession {
                session: StorageSession::OpenDAL(op),
                s3_config: Some(s3_config),
                tunnel,
            })
        }
        "sftp" => {
            let host = profile
                .host
                .as_deref()
                .ok_or_else(|| "SFTP requires a host".to_string())?;
            let port = profile.port.unwrap_or(22);
            let username = profile.username.as_deref().unwrap_or("");
            let tunneled_known_host = tunnel
                .as_ref()
                .map(|tunnel| tunnel.destination_host().to_string());
            let tunneled_known_host_port = tunnel.as_ref().map(|tunnel| tunnel.destination_port());

            // One native ssh2 path for both password and key auth. Key auth used to
            // route through OpenDAL, but that pulled in the `openssh` crate, which
            // has no Windows support and never verified host keys; the native path
            // verifies ~/.ssh/known_hosts for both auth methods.
            let (credential, key_path) = match (&password, &profile.key_path) {
                // A supplied password is authoritative even when an older profile
                // still carries a key path.
                (Some(pw), _) if !pw.is_empty() => (Some(pw.clone()), None),
                (_, Some(key_path)) => {
                    if !std::path::Path::new(key_path).exists() {
                        return Err(format!(
                            "SSH key file not found: {}. Please verify the key path.",
                            key_path
                        ));
                    }
                    (None, Some(key_path.clone()))
                }
                _ => return Err(
                    "SFTP requires either an SSH key path or password. Please provide credentials."
                        .to_string(),
                ),
            };

            let config = sftp_native::NativeSftpConfig {
                host: host.to_string(),
                port,
                username: username.to_string(),
                credential,
                key_path,
                known_host: tunneled_known_host,
                known_host_port: tunneled_known_host_port,
            };

            let session = tokio::task::spawn_blocking(move || {
                sftp_native::NativeSftpSession::connect(&config)
            })
            .await
            .map_err(|e| format!("Task join error: {}", e))??;

            Ok(OpenedSession {
                session: StorageSession::NativeSFTP(Arc::new(std::sync::Mutex::new(session))),
                s3_config: None,
                tunnel,
            })
        }
        "ftp" | "ftps" => {
            // NOTE: Bandwidth rules (throttling) are NOT applied to FTP/FTPS sessions
            // because FtpSession uses native Rust FTP, not OpenDAL's ThrottleLayer.
            // Bandwidth rules only apply to S3.
            let host = profile
                .host
                .as_deref()
                .ok_or_else(|| "FTP/FTPS requires a host".to_string())?;
            let username = profile.username.as_deref().unwrap_or("anonymous");
            let secure = protocol == "ftps";
            let port = profile
                .port
                .unwrap_or_else(|| ftp_native::default_port(secure));

            let config = ftp_native::FtpConfig {
                host: host.to_string(),
                port,
                username: username.to_string(),
                credential: password.clone(),
                secure,
                passive: true,
            };

            let session =
                tokio::task::spawn_blocking(move || ftp_native::FtpSession::connect(&config))
                    .await
                    .map_err(|e| format!("Task join error: {}", e))??;

            Ok(OpenedSession {
                session: StorageSession::FTP(Arc::new(std::sync::Mutex::new(session))),
                s3_config: None,
                tunnel,
            })
        }
        "webdav" => {
            let op = http_connect::open_webdav_operator(
                http_connect::WebdavConnectParams {
                    endpoint: profile.endpoint.clone(),
                    username: profile.username.clone(),
                    password: password.clone(),
                    danger_disable_ssl_verification: profile.danger_disable_ssl_verification,
                },
                s3_connect::OperatorLayerConfig {
                    max_bandwidth_bytes_per_sec: resolve_bandwidth_limit_bytes_per_sec(
                        &profile,
                        now_ms(),
                    ),
                },
                "WebDAV connection check failed",
            )
            .await?;
            // SSH tunnels never open for these protocols (destination_for_profile
            // rejects them), so `tunnel` is always `None` here.
            Ok(OpenedSession {
                session: StorageSession::OpenDAL(op),
                s3_config: None,
                tunnel,
            })
        }
        "azure" => {
            let op = http_connect::open_azblob_operator(
                http_connect::AzureConnectParams {
                    endpoint: profile.endpoint.clone(),
                    container: profile.bucket.clone(),
                    account_name: profile.username.clone(),
                    account_key: password.clone(),
                    danger_disable_ssl_verification: profile.danger_disable_ssl_verification,
                },
                s3_connect::OperatorLayerConfig {
                    max_bandwidth_bytes_per_sec: resolve_bandwidth_limit_bytes_per_sec(
                        &profile,
                        now_ms(),
                    ),
                },
                "Azure connection check failed",
            )
            .await?;
            Ok(OpenedSession {
                session: StorageSession::OpenDAL(op),
                s3_config: None,
                tunnel,
            })
        }
        "gcs" => {
            let op = http_connect::open_gcs_operator(
                http_connect::GcsConnectParams {
                    endpoint: profile.endpoint.clone(),
                    bucket: profile.bucket.clone(),
                    credential_path: profile.credential_path.clone(),
                    credential: password.clone(),
                    danger_disable_ssl_verification: profile.danger_disable_ssl_verification,
                },
                s3_connect::OperatorLayerConfig {
                    max_bandwidth_bytes_per_sec: resolve_bandwidth_limit_bytes_per_sec(
                        &profile,
                        now_ms(),
                    ),
                },
                "GCS connection check failed",
            )
            .await?;
            Ok(OpenedSession {
                session: StorageSession::OpenDAL(op),
                s3_config: None,
                tunnel,
            })
        }
        other => Err(format!(
            "Unsupported protocol: {}. Use 's3', 'sftp', 'ftp', 'ftps', 'webdav', 'azure', or 'gcs'.",
            other
        )),
    }
}

/// Put an opened session into the app's session table and return its id.
pub(crate) async fn register_session(state: &GaleonEngine, opened: OpenedSession) -> String {
    let session_uuid = Uuid::new_v4().to_string();
    state
        .active_sessions
        .write()
        .await
        .insert(session_uuid.clone(), opened.session);
    if let Some(s3_config) = opened.s3_config {
        store_s3_session_config(state, &session_uuid, s3_config).await;
    }
    if let Some(tunnel) = opened.tunnel {
        state
            .ssh_tunnels
            .write()
            .await
            .insert(session_uuid.clone(), tunnel);
    }
    session_uuid
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(protocol: Option<&str>) -> ConnectionProfile {
        serde_json::from_value(serde_json::json!({
            "id": "p1",
            "name": "P1",
            "protocol": protocol,
            "endpoint": null,
            "region": null,
            "dangerDisableSslVerification": null,
            "useVirtualHostStyle": null,
            "storageClass": null,
            "maxBandwidth": null,
        }))
        .unwrap()
    }

    #[test]
    fn protocol_defaults_to_s3_and_is_normalized() {
        assert_eq!(profile_protocol(&profile(None)), "s3");
        assert_eq!(profile_protocol(&profile(Some(" SFTP "))), "sftp");
    }

    #[tokio::test]
    async fn unknown_protocols_are_refused() {
        let err = open_storage_session(profile(Some("gopher")), None, None)
            .await
            .err()
            .unwrap();
        assert!(err.contains("Unsupported protocol: gopher"), "{err}");
    }
}
