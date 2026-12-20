// Connection lifecycle: connect (S3 + unified), auto-reconnect, protocol capabilities.

use crate::*;

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn connect_bucket(
    state: tauri::State<'_, GaleonEngine>,
    endpoint: Option<String>,
    region: Option<String>,
    access_key: Option<String>,
    secret_key: Option<String>,
    bucket: String,
    danger_disable_ssl_verification: Option<bool>,
    use_virtual_host_style: Option<bool>,
    storage_class: Option<String>,
    max_bandwidth: Option<u64>,
) -> Result<String, String> {
    let (op, configured) = s3_connect::open_s3_operator(
        s3_connect::S3ConnectParams {
            endpoint,
            region,
            access_key,
            secret_key,
            bucket: Some(bucket),
            use_virtual_host_style,
            storage_class,
            danger_disable_ssl_verification,
        },
        s3_connect::OperatorLayerConfig {
            max_bandwidth_bytes_per_sec: max_bandwidth.filter(|&l| l > 0),
        },
        "Connection check failed",
    )
    .await?;

    let session_uuid = Uuid::new_v4().to_string();
    let s3_config = build_s3_session_config_parts(
        configured.bucket,
        configured.region,
        configured.endpoint,
        configured
            .access_key
            .ok_or_else(|| "S3 access key is required.".to_string())?,
        configured
            .secret_key
            .ok_or_else(|| "S3 secret key is required.".to_string())?,
        use_virtual_host_style,
        danger_disable_ssl_verification,
    )?;
    let mut sessions = state.active_sessions.write().await;
    sessions.insert(session_uuid.clone(), StorageSession::OpenDAL(op));
    drop(sessions);
    store_s3_session_config(&state, &session_uuid, s3_config).await;

    Ok(session_uuid)
}

/// Unified connect command supporting S3, SFTP, FTP, FTPS, WebDAV, Azure and GCS.
///
/// The protocol wiring lives in `session_open::open_storage_session`, which the
/// MCP server shares; this command only resolves the tunnel profile and puts
/// the session in the app's table.
#[tauri::command]
pub async fn connect_storage(
    app_handle: AppHandleType,
    state: tauri::State<'_, GaleonEngine>,
    profile: ConnectionProfile,
    password: Option<String>,
    ssh_tunnel_password: Option<String>,
) -> Result<String, String> {
    let (profile, ssh_tunnel_password) =
        resolve_ssh_tunnel_profile(&app_handle, state.inner(), profile, ssh_tunnel_password)?;
    let opened = session_open::open_storage_session(profile, password, ssh_tunnel_password).await?;
    Ok(session_open::register_session(state.inner(), opened).await)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReconnectResult {
    pub session_id: String,
    pub bucket: String,
    pub profile_id: String,
    /// Protocol the reopened session speaks. Sent so the frontend can load the
    /// right capability flags (previously defaulted to "s3" for every reopen).
    pub protocol: String,
}

#[tauri::command]
pub async fn auto_reconnect(
    app_handle: AppHandleType,
    state: tauri::State<'_, GaleonEngine>,
) -> Result<Option<ReconnectResult>, String> {
    let queue = read_transfer_queue(&app_handle).await?;
    // Find the first active transfer that has a profile_id
    let active_entry = queue
        .entries
        .iter()
        .find(|e| e.status == "active" && !e.profile_id.is_empty());

    if let Some(entry) = active_entry {
        let profile_id = &entry.profile_id;
        let config = read_config(&app_handle)?;
        if let Some(profile) = config.profiles.iter().find(|p| &p.id == profile_id) {
            let protocol = profile
                .protocol
                .as_deref()
                .unwrap_or("s3")
                .trim()
                .to_ascii_lowercase();
            // Auto-reconnect currently covers the OpenDAL protocols only.
            // Native sessions (sftp/ftp/ftps) have no reopen path here, so
            // their queued transfers stay queued until the user connects.
            if !matches!(protocol.as_str(), "s3" | "webdav" | "azure" | "gcs") {
                return Ok(None);
            }
            let profile_id = profile_id.clone();
            // Load credentials from session cache or keyring (lazy, on-demand)
            let cache = &state.credential_cache;
            let (access_key, secret_key) =
                credentials::load_credentials_cached(cache, &profile_id, now_ms())?;

            let tunnel_password = if profile.ssh_tunnel_profile_id.is_none() {
                credentials::load_ssh_tunnel_password_cached(cache, &profile_id, now_ms())?
            } else {
                None
            };
            let (profile, tunnel_password) = resolve_ssh_tunnel_profile(
                &app_handle,
                state.inner(),
                profile.clone(),
                tunnel_password,
            )?;
            let (mut profile, ssh_tunnel) =
                ssh_tunnel::open_for_profile(profile, tunnel_password).await?;

            match protocol.as_str() {
                "s3" => {
                    let (op, configured) = s3_connect::open_s3_operator(
                        s3_connect::S3ConnectParams {
                            endpoint: profile.endpoint.clone(),
                            region: profile.region.clone(),
                            access_key,
                            secret_key,
                            bucket: profile.bucket.clone(),
                            use_virtual_host_style: profile.use_virtual_host_style,
                            storage_class: profile.storage_class.clone(),
                            danger_disable_ssl_verification: profile
                                .danger_disable_ssl_verification,
                        },
                        s3_connect::OperatorLayerConfig {
                            max_bandwidth_bytes_per_sec: None,
                        },
                        "Auto-reconnect connection check failed",
                    )
                    .await?;

                    profile.endpoint = configured.endpoint.clone();
                    profile.region = configured.region.clone();
                    profile.access_key = configured.access_key.clone();
                    profile.secret_key = configured.secret_key.clone();
                    profile.bucket = Some(configured.bucket.clone());
                    let bucket = configured.bucket.clone();

                    let session_uuid = Uuid::new_v4().to_string();
                    let s3_config = build_s3_session_config(
                        &profile,
                        configured
                            .access_key
                            .ok_or_else(|| "S3 access key is required.".to_string())?,
                        configured
                            .secret_key
                            .ok_or_else(|| "S3 secret key is required.".to_string())?,
                    )?;
                    let mut sessions = state.active_sessions.write().await;
                    sessions.insert(session_uuid.clone(), StorageSession::OpenDAL(op));
                    drop(sessions);
                    store_s3_session_config(&state, &session_uuid, s3_config).await;
                    if let Some(tunnel) = ssh_tunnel {
                        state
                            .ssh_tunnels
                            .write()
                            .await
                            .insert(session_uuid.clone(), tunnel);
                    }

                    return Ok(Some(ReconnectResult {
                        session_id: session_uuid,
                        bucket,
                        profile_id: profile_id.to_string(),
                        protocol: "s3".to_string(),
                    }));
                }
                "webdav" => {
                    let op = http_connect::open_webdav_operator(
                        http_connect::WebdavConnectParams {
                            endpoint: profile.endpoint.clone(),
                            username: profile.username.clone(),
                            password: secret_key,
                            danger_disable_ssl_verification: profile
                                .danger_disable_ssl_verification,
                        },
                        s3_connect::OperatorLayerConfig {
                            max_bandwidth_bytes_per_sec: None,
                        },
                        "Auto-reconnect connection check failed",
                    )
                    .await?;
                    let bucket = profile.endpoint.clone().unwrap_or_default();
                    let session_uuid = Uuid::new_v4().to_string();
                    let mut sessions = state.active_sessions.write().await;
                    sessions.insert(session_uuid.clone(), StorageSession::OpenDAL(op));
                    drop(sessions);
                    if let Some(tunnel) = ssh_tunnel {
                        state
                            .ssh_tunnels
                            .write()
                            .await
                            .insert(session_uuid.clone(), tunnel);
                    }

                    return Ok(Some(ReconnectResult {
                        session_id: session_uuid,
                        bucket,
                        profile_id: profile_id.to_string(),
                        protocol: "webdav".to_string(),
                    }));
                }
                "azure" => {
                    let op = http_connect::open_azblob_operator(
                        http_connect::AzureConnectParams {
                            endpoint: profile.endpoint.clone(),
                            container: profile.bucket.clone(),
                            account_name: profile.username.clone(),
                            account_key: secret_key,
                            danger_disable_ssl_verification: profile
                                .danger_disable_ssl_verification,
                        },
                        s3_connect::OperatorLayerConfig {
                            max_bandwidth_bytes_per_sec: None,
                        },
                        "Auto-reconnect connection check failed",
                    )
                    .await?;
                    let bucket = profile
                        .bucket
                        .clone()
                        .unwrap_or_else(|| profile.endpoint.clone().unwrap_or_default());
                    let session_uuid = Uuid::new_v4().to_string();
                    let mut sessions = state.active_sessions.write().await;
                    sessions.insert(session_uuid.clone(), StorageSession::OpenDAL(op));
                    drop(sessions);
                    if let Some(tunnel) = ssh_tunnel {
                        state
                            .ssh_tunnels
                            .write()
                            .await
                            .insert(session_uuid.clone(), tunnel);
                    }

                    return Ok(Some(ReconnectResult {
                        session_id: session_uuid,
                        bucket,
                        profile_id: profile_id.to_string(),
                        protocol: "azure".to_string(),
                    }));
                }
                "gcs" => {
                    let op = http_connect::open_gcs_operator(
                        http_connect::GcsConnectParams {
                            endpoint: profile.endpoint.clone(),
                            bucket: profile.bucket.clone(),
                            credential_path: profile.credential_path.clone(),
                            credential: secret_key,
                            danger_disable_ssl_verification: profile
                                .danger_disable_ssl_verification,
                        },
                        s3_connect::OperatorLayerConfig {
                            max_bandwidth_bytes_per_sec: None,
                        },
                        "Auto-reconnect connection check failed",
                    )
                    .await?;
                    let bucket = profile
                        .bucket
                        .clone()
                        .unwrap_or_else(|| profile.endpoint.clone().unwrap_or_default());
                    let session_uuid = Uuid::new_v4().to_string();
                    let mut sessions = state.active_sessions.write().await;
                    sessions.insert(session_uuid.clone(), StorageSession::OpenDAL(op));
                    drop(sessions);
                    if let Some(tunnel) = ssh_tunnel {
                        state
                            .ssh_tunnels
                            .write()
                            .await
                            .insert(session_uuid.clone(), tunnel);
                    }

                    return Ok(Some(ReconnectResult {
                        session_id: session_uuid,
                        bucket,
                        profile_id: profile_id.to_string(),
                        protocol: "gcs".to_string(),
                    }));
                }
                _ => {
                    return Ok(None);
                }
            }
        }
    }
    Ok(None)
}

#[tauri::command]
pub async fn get_protocol_capabilities(protocol: String) -> Result<ProtocolCapabilities, String> {
    match protocol.as_str() {
        "s3" => Ok(ProtocolCapabilities {
            supports_presigned_urls: true,
            supports_multipart: true,
            supports_storage_class: true,
            supports_virtual_host_style: true,
            supports_bucket_concept: true,
            supports_bulk_delete: true,
        }),
        "sftp" => Ok(ProtocolCapabilities {
            supports_presigned_urls: false,
            supports_multipart: false,
            supports_storage_class: false,
            supports_virtual_host_style: false,
            supports_bucket_concept: false,
            supports_bulk_delete: false,
        }),
        "ftp" | "ftps" => Ok(ProtocolCapabilities {
            supports_presigned_urls: false,
            supports_multipart: false,
            supports_storage_class: false,
            supports_virtual_host_style: false,
            supports_bucket_concept: false,
            supports_bulk_delete: false,
        }),
        // Verified against the OpenDAL 0.60 service sources: azblob and gcs
        // set `write_can_multi` (parallel multipart) and implement `sign`
        // (presigned URLs); azblob batches deletes (256-op limit), gcs (100).
        // Azblob presigns with a shared key on a host-style endpoint or with a
        // SAS token; path-style endpoints (Azurite) without SAS get Unsupported.
        // WebDAV is single-stream write, single delete, unsigned.
        "webdav" => Ok(ProtocolCapabilities {
            supports_presigned_urls: false,
            supports_multipart: false,
            supports_storage_class: false,
            supports_virtual_host_style: false,
            supports_bucket_concept: false,
            supports_bulk_delete: false,
        }),
        "azure" => Ok(ProtocolCapabilities {
            supports_presigned_urls: true,
            supports_multipart: true,
            supports_storage_class: false,
            supports_virtual_host_style: false,
            supports_bucket_concept: true,
            supports_bulk_delete: true,
        }),
        "gcs" => Ok(ProtocolCapabilities {
            supports_presigned_urls: true,
            supports_multipart: true,
            supports_storage_class: true,
            supports_virtual_host_style: false,
            supports_bucket_concept: true,
            supports_bulk_delete: true,
        }),
        _ => Err(format!("Unknown protocol: {}", protocol)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn capabilities_match_opendal_service_support() {
        let webdav = get_protocol_capabilities("webdav".to_string())
            .await
            .unwrap();
        assert!(!webdav.supports_presigned_urls);
        assert!(!webdav.supports_multipart);
        assert!(!webdav.supports_bucket_concept);

        let azure = get_protocol_capabilities("azure".to_string())
            .await
            .unwrap();
        assert!(azure.supports_presigned_urls);
        assert!(azure.supports_multipart);
        assert!(azure.supports_bucket_concept);
        assert!(azure.supports_bulk_delete);
        // Azblob exposes no default storage class in OpenDAL 0.60.
        assert!(!azure.supports_storage_class);

        let gcs = get_protocol_capabilities("gcs".to_string()).await.unwrap();
        assert!(gcs.supports_presigned_urls);
        assert!(gcs.supports_multipart);
        assert!(gcs.supports_storage_class);
        assert!(gcs.supports_bucket_concept);

        assert!(get_protocol_capabilities("carrier-pigeon".to_string())
            .await
            .is_err());
    }
}

// ===========================================================================
// Phase 9: External edit (open-in-editor + watch + reupload), object metadata
// ===========================================================================
