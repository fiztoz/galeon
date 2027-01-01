//! Wire contracts shared with the frontend. Field names serialize as
//! camelCase JSON keys — see AGENTS.md 3.4.

use crate::*;
use serde::{Deserialize, Serialize};

// 2. Data Models
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub enum ObjectType {
    Folder,
    File,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GaleonObject {
    pub name: String,
    pub full_key: String,
    pub object_type: ObjectType,
    pub size_bytes: Option<u64>,
    pub last_modified: Option<String>,
}

/// Maximum objects returned by one `list_directory` call.
///
/// A flat prefix on a real bucket can hold hundreds of thousands of keys
/// (log/media buckets especially). Returning all of them meant one IPC message
/// carrying the entire listing, which the frontend then had to allocate and
/// parse in one go. The cap bounds that; `truncated` lets the UI say so rather
/// than silently showing a partial bucket.
pub const MAX_LISTING_OBJECTS: usize = 20_000;

/// What `list_directory` returns: the rows to render plus enough context for
/// the UI to be honest about a capped listing.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryListing {
    pub objects: Vec<GaleonObject>,
    /// Objects actually read before the cap stopped the walk.
    pub returned: usize,
    /// True when the prefix held more than `MAX_LISTING_OBJECTS` entries.
    pub truncated: bool,
    /// The cap that applied, so the UI can name it ("first 20,000").
    pub limit: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgressPayload {
    /// The transfer's id, so two transfers of the same key stay apart in the
    /// drawer. Absent for uploads outside the queue (an editor's re-upload).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub remote_key: String,
    pub bytes_transferred: u64,
    pub total_bytes: u64,
    pub percentage: f64,
    pub bytes_per_second: u64,
    pub direction: String, // "upload" or "download"
}

// 3. Connection Profile Models
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionProfile {
    pub id: String,
    pub name: String,
    // Protocol: s3 (default), sftp, ftp/ftps, webdav, azure, or gcs
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol: Option<String>,
    // S3 fields
    pub endpoint: Option<String>,
    pub region: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bucket: Option<String>,
    pub danger_disable_ssl_verification: Option<bool>,
    pub use_virtual_host_style: Option<bool>,
    pub storage_class: Option<String>,
    pub max_bandwidth: Option<u64>,
    // SFTP fields
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key_path: Option<String>,
    /// GCS service-account JSON path. The file (a secret) stays on disk; only
    /// its path is stored here. When absent, a pasted JSON credential lives in
    /// the keyring like any other protocol password.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_path: Option<String>,
    // FTP/FTPS fields
    #[serde(skip_serializing_if = "Option::is_none")]
    pub passive_mode: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encrypt: Option<bool>,
    /// Time-of-day/day-of-week bandwidth caps (Phase 12).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bandwidth_rules: Option<Vec<BandwidthRule>>,
    /// Optional bastion used to forward this profile's target port over SSH.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_tunnel: Option<ssh_tunnel::SshTunnelConfig>,
    /// Reusable SSH tunnel profile. New saves use this instead of embedding tunnel metadata.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_tunnel_profile_id: Option<String>,
    /// Whether saved credentials exist for this profile (metadata only, no keyring read).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_saved_credentials: Option<bool>,
}

/// Off-peak bandwidth rule for a connection profile. Serialized as camelCase.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BandwidthRule {
    pub enabled: bool,
    /// Start of window in 24h "HH:MM" local time (inclusive).
    pub start_time: String,
    /// End of window in 24h "HH:MM" local time (exclusive; wrap-around supported).
    pub end_time: String,
    /// Days the rule applies: 0=Mon..6=Sun.
    pub days: Vec<u8>,
    /// Cap in KB/s; 0 = unlimited within the window.
    pub limit_kbps: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PresignHistoryEntry {
    pub id: String,
    pub file_key: String,
    pub file_name: String,
    pub url: String,
    pub expires_in_seconds: u64,
    pub created_at: String,
    /// "download" (presign_read) or "upload" (presign_write). Older entries
    /// predate the field and deserialize as "download" via the default.
    #[serde(default = "default_presign_operation")]
    pub operation: String,
}

fn default_presign_operation() -> String {
    "download".to_string()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GaleonConfig {
    pub profiles: Vec<ConnectionProfile>,
    #[serde(default)]
    pub presign_history: Vec<PresignHistoryEntry>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub onboarding_complete: bool,
    /// Show the local filesystem pane beside the remote explorer (dual-pane).
    /// `#[serde(default)]` on the container means users whose `app_settings.json`
    /// predates this field simply get `false` instead of a parse failure.
    pub dual_pane_enabled: bool,
    /// Last directory the local pane was viewing. `None` until the user navigates.
    pub local_pane_path: Option<String>,
    /// Fraction of the dual-pane width given to the local pane, 0.0..1.0.
    /// `None` means "never dragged", which the UI renders as a 50/50 split.
    pub split_ratio: Option<f64>,
    /// `"system"` | `"dark"` | `"light"`. `None` (or an unknown value) means
    /// system, so the field can never put the app into an unrenderable state.
    pub theme: Option<String>,
    /// Turns off the daily update check. Stored as the opt-out so settings files
    /// written before it existed keep the default, which is on.
    pub update_checks_disabled: bool,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppMetadata {
    pub product_name: String,
    pub version: String,
    pub identifier: String,
    pub platform: String,
    /// Whether this build can update itself; the UI hides updates otherwise.
    pub updates_supported: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TransferErrorPayload {
    /// The transfer's id; absent for uploads outside the queue.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub remote_key: String,
    pub error: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
}

pub(crate) fn transfer_error_payload(
    remote_key: impl Into<String>,
    error: impl Into<String>,
    local_path: Option<String>,
    direction: &str,
) -> TransferErrorPayload {
    TransferErrorPayload {
        id: None,
        remote_key: remote_key.into(),
        error: error.into(),
        local_path,
        direction: Some(direction.to_string()),
    }
}

/// Payload of `transfer-verifying`, and part of `transfer-complete`. These used
/// to be the bare remote key, which made two transfers of one key indistinguishable.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TransferStepPayload {
    /// The transfer's id; absent for uploads outside the queue.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub remote_key: String,
}

pub(crate) fn transfer_step_payload(
    control: &Option<TransferControl>,
    remote_key: &str,
) -> TransferStepPayload {
    TransferStepPayload {
        id: transfer_id_of(control),
        remote_key: remote_key.to_string(),
    }
}

/// Payload of `transfer-complete`: the step plus where the file landed, so a
/// file pane can tell whether the folder it shows has changed.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TransferCompletePayload {
    #[serde(flatten)]
    pub step: TransferStepPayload,
    pub local_path: String,
    pub direction: String,
}

pub(crate) fn transfer_complete_payload(
    control: &Option<TransferControl>,
    remote_key: &str,
    local_path: &str,
    direction: &str,
) -> TransferCompletePayload {
    TransferCompletePayload {
        step: transfer_step_payload(control, remote_key),
        local_path: local_path.to_string(),
        direction: direction.to_string(),
    }
}

/// Emitted when a transfer is queued so the UI has id + local path for retry.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TransferStartedPayload {
    pub id: String,
    pub remote_key: String,
    pub local_path: String,
    pub direction: String,
    pub total_bytes: u64,
    pub profile_id: String,
}

/// Emitted before sleeping for a transient-error retry.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TransferRetryingPayload {
    pub id: String,
    pub remote_key: String,
    pub attempt: u32,
    pub max_attempts: u32,
    pub next_delay_ms: u64,
    pub message: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PrefixSizeProgressPayload {
    pub job_id: String,
    pub prefix: String,
    pub total_bytes: u64,
    pub file_count: u64,
    pub complete: bool,
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComputePrefixSizeResponse {
    pub job_id: String,
    pub cached: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_count: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeleteObjectItem {
    pub key: String,
    pub is_folder: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeleteObjectsResponse {
    pub job_id: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeleteProgressPayload {
    pub job_id: String,
    pub done: u64,
    pub total: u64,
    pub current_key: String,
    pub complete: bool,
    pub cancelled: bool,
    pub failures: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolCapabilities {
    pub supports_presigned_urls: bool,
    pub supports_multipart: bool,
    pub supports_storage_class: bool,
    pub supports_virtual_host_style: bool,
    pub supports_bucket_concept: bool,
    pub supports_bulk_delete: bool,
}

// ============================================================================
// Phase 11 — One-Way Sync & Diff ("Carrack")
// ============================================================================

/// One file inside a remote folder picked for download: its full key and its
/// path relative to that folder (forward slashes), so the UI can rebuild the
/// folder's tree under a local destination.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderFile {
    pub remote_key: String,
    pub relative_path: String,
    pub size_bytes: u64,
}

#[cfg(test)]
mod transfer_payload_tests {
    use super::*;

    fn control(id: &str) -> Option<TransferControl> {
        Some(TransferControl {
            id: id.to_string(),
            cancel: tokio_util::sync::CancellationToken::new(),
            paused: Arc::new(AtomicBool::new(false)),
            resume_notify: Arc::new(tokio::sync::Notify::new()),
        })
    }

    #[test]
    fn a_completed_transfer_says_which_file_changed() {
        let payload =
            transfer_complete_payload(&control("t-1"), "docs/a.txt", "/home/u/a.txt", "upload");
        assert_eq!(
            serde_json::to_value(payload).unwrap(),
            serde_json::json!({
                "id": "t-1",
                "remoteKey": "docs/a.txt",
                "localPath": "/home/u/a.txt",
                "direction": "upload",
            })
        );
    }

    #[test]
    fn a_queued_transfer_step_carries_its_id() {
        let json =
            serde_json::to_value(transfer_step_payload(&control("t-1"), "docs/a.txt")).unwrap();
        assert_eq!(json["id"], "t-1");
        assert_eq!(json["remoteKey"], "docs/a.txt");
    }

    #[test]
    fn a_step_outside_the_queue_has_no_id() {
        // An editor's re-upload runs without a control; the drawer falls back
        // to the remote key for it.
        let json = serde_json::to_value(transfer_step_payload(&None, "docs/a.txt")).unwrap();
        assert!(json.get("id").is_none());
        assert_eq!(json["remoteKey"], "docs/a.txt");
    }
}
