// profile_io unit tests.

use super::*;

fn sample_s3(id: &str, name: &str) -> ConnectionProfile {
    ConnectionProfile {
        id: id.to_string(),
        name: name.to_string(),
        protocol: Some("s3".to_string()),
        endpoint: Some("https://s3.example.com".to_string()),
        region: Some("us-east-1".to_string()),
        access_key: Some("AKIA".to_string()),
        secret_key: Some("secret".to_string()),
        bucket: Some("my-bucket".to_string()),
        danger_disable_ssl_verification: Some(false),
        use_virtual_host_style: None,
        storage_class: None,
        max_bandwidth: None,
        host: None,
        port: None,
        username: None,
        key_path: None,
        credential_path: None,
        passive_mode: None,
        encrypt: None,
        bandwidth_rules: None,
        ssh_tunnel: None,
        ssh_tunnel_profile_id: None,
        has_saved_credentials: Some(true),
    }
}

fn sample_sftp(id: &str, name: &str) -> ConnectionProfile {
    ConnectionProfile {
        id: id.to_string(),
        name: name.to_string(),
        protocol: Some("sftp".to_string()),
        endpoint: None,
        region: None,
        access_key: None,
        secret_key: Some("sftp-password".to_string()),
        bucket: None,
        danger_disable_ssl_verification: None,
        use_virtual_host_style: None,
        storage_class: None,
        max_bandwidth: None,
        host: Some("ssh.example.com".to_string()),
        port: Some(22),
        username: Some("deploy".to_string()),
        key_path: None,
        credential_path: None,
        passive_mode: None,
        encrypt: None,
        bandwidth_rules: None,
        ssh_tunnel: None,
        ssh_tunnel_profile_id: None,
        has_saved_credentials: Some(true),
    }
}

#[test]
fn import_drops_machine_local_tunnel_profile_reference() {
    let mut profile = sample_s3("p1", "Prod");
    profile.ssh_tunnel_profile_id = Some("local-tunnel".to_string());

    let sanitized = sanitize_imported_profile(profile).unwrap();

    assert!(sanitized.ssh_tunnel_profile_id.is_none());
}

fn ids(profiles: &[ConnectionProfile]) -> Vec<&str> {
    profiles.iter().map(|p| p.id.as_str()).collect()
}

fn three_profiles() -> Vec<ConnectionProfile> {
    vec![
        sample_s3("p1", "Prod"),
        sample_sftp("p2", "Files"),
        sample_s3("p3", "Lab"),
    ]
}

#[test]
fn export_selection_takes_only_the_chosen_profiles_in_config_order() {
    let chosen = Some(vec!["p3".to_string(), "p1".to_string()]);

    let selected = select_export_profiles(three_profiles(), chosen).unwrap();

    assert_eq!(ids(&selected), ["p1", "p3"]);
}

#[test]
fn export_without_a_selection_takes_every_profile() {
    let selected = select_export_profiles(three_profiles(), None).unwrap();

    assert_eq!(ids(&selected), ["p1", "p2", "p3"]);
}

#[test]
fn export_of_an_empty_selection_is_refused_instead_of_exporting_everything() {
    let err = select_export_profiles(three_profiles(), Some(Vec::new())).unwrap_err();

    assert_eq!(err, "No profiles to export.");
}

#[test]
fn export_of_a_missing_profile_is_refused_instead_of_shrinking_the_file() {
    let chosen = Some(vec!["p1".to_string(), "gone".to_string()]);

    assert!(select_export_profiles(three_profiles(), chosen)
        .unwrap_err()
        .contains("no longer exists"));
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("galeon-export-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn file_count(&self) -> usize {
        std::fs::read_dir(&self.0).unwrap().count()
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).ok();
    }
}

fn named(name: &str, json: &str) -> (String, String) {
    (name.to_string(), json.to_string())
}

#[test]
fn export_file_names_are_safe_on_every_os() {
    assert_eq!(export_file_stem("Prod"), "galeon-profile-Prod");
    assert_eq!(
        export_file_stem("../../etc/passwd"),
        "galeon-profile-..-..-etc-passwd"
    );
    assert_eq!(
        export_file_stem("a<b>c:d\"e\\f|g?h*i\n"),
        "galeon-profile-a-b-c-d-e-f-g-h-i"
    );
    assert_eq!(export_file_stem(" Lab. "), "galeon-profile-Lab");
    assert_eq!(export_file_stem("..."), "galeon-profile-unnamed");
    assert_eq!(export_file_stem("คลังข้อมูล"), "galeon-profile-คลังข้อมูล");
}

#[test]
fn long_export_file_names_are_cut_on_a_character_boundary() {
    let stem = export_file_stem(&"ก".repeat(300));

    assert!(stem.len() < 200);
    assert!(stem.ends_with('ก'));
}

#[test]
fn separate_exports_get_distinct_names_and_never_replace_a_file() {
    let dir = TempDir::new();
    let taken = dir.0.join("galeon-profile-Prod.json");
    std::fs::write(&taken, "keep me").unwrap();

    let names = write_separate_exports(
        &dir.0,
        &[
            named("Prod", "one"),
            named("prod", "two"),
            named("a/b", "three"),
            named("a:b", "four"),
        ],
    )
    .unwrap();

    assert_eq!(
        names,
        [
            "galeon-profile-Prod (2).json",
            "galeon-profile-prod (3).json",
            "galeon-profile-a-b.json",
            "galeon-profile-a-b (2).json",
        ]
    );
    assert_eq!(std::fs::read_to_string(&taken).unwrap(), "keep me");
    for (name, body) in names.iter().zip(["one", "two", "three", "four"]) {
        assert_eq!(std::fs::read_to_string(dir.0.join(name)).unwrap(), body);
    }
}

#[test]
fn a_failed_separate_export_leaves_no_files_behind() {
    let dir = TempDir::new();
    let written = write_separate_exports(&dir.0, &[named("A", "1"), named("B", "2")]).unwrap();
    assert_eq!(dir.file_count(), 2);

    let message = undo_separate_exports(&dir.0, written);

    assert_eq!(message, "No files were kept.");
    assert_eq!(dir.file_count(), 0);
}

#[cfg(unix)]
#[test]
fn separate_exports_are_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let dir = TempDir::new();

    let names = write_separate_exports(&dir.0, &[named("Prod", "secret")]).unwrap();

    let mode = std::fs::metadata(dir.0.join(&names[0]))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
}

#[test]
fn separate_exports_hold_one_profile_each_and_import_together() {
    let dir = TempDir::new();
    let exports: Vec<(String, String)> = three_profiles()
        .into_iter()
        .map(|p| {
            let name = p.name.clone();
            let file = build_export_file(vec![p], true, String::new());
            (name, serialize_export(&file).unwrap())
        })
        .collect();
    let names = write_separate_exports(&dir.0, &exports).unwrap();

    let mut merged = Vec::new();
    for name in &names {
        let raw = read_import_file_limited(&dir.0.join(name)).unwrap();
        let file = parse_export_json(&raw).unwrap();
        assert_eq!(file.profiles.len(), 1);
        assert!(file.includes_secrets);
        let (next, result, pending, _) =
            merge_imported_profiles(merged, file.profiles, CollisionStrategy::Rename);
        assert_eq!((result.imported, result.renamed, pending.len()), (1, 0, 1));
        merged = next;
    }

    let imported: Vec<&str> = merged.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(imported, ["Prod", "Files", "Lab"]);
}

#[test]
fn export_folder_must_exist() {
    let dir = TempDir::new();
    assert!(validate_export_dir(dir.0.to_str().unwrap()).is_ok());
    assert!(validate_export_dir("  ").is_err());
    assert!(validate_export_dir(dir.0.join("missing").to_str().unwrap()).is_err());
}

/// Two files imported in one action run as two merges, the second on top of the
/// first. These pin what happens when both files use the same name.
fn import_two_files(strategy: CollisionStrategy) -> (Vec<ConnectionProfile>, ImportResult) {
    let mut second = sample_s3("b", "prod");
    second.endpoint = Some("https://other.example.com".to_string());
    let (after_first, _, _, _) =
        merge_imported_profiles(Vec::new(), vec![sample_s3("a", "Prod")], strategy);
    let (merged, result, _, _) = merge_imported_profiles(after_first, vec![second], strategy);
    (merged, result)
}

#[test]
fn same_name_in_two_files_is_renamed_kept_or_replaced_by_strategy() {
    let (renamed, result) = import_two_files(CollisionStrategy::Rename);
    assert_eq!(renamed.len(), 2);
    assert_eq!(renamed[1].name, "prod (imported)");
    assert_eq!(result.renamed, 1);

    let (skipped, result) = import_two_files(CollisionStrategy::Skip);
    assert_eq!(skipped.len(), 1);
    assert_eq!(
        skipped[0].endpoint.as_deref(),
        Some("https://s3.example.com")
    );
    assert_eq!(result.skipped, 1);

    let (overwritten, result) = import_two_files(CollisionStrategy::Overwrite);
    assert_eq!(overwritten.len(), 1);
    assert_eq!(
        overwritten[0].endpoint.as_deref(),
        Some("https://other.example.com")
    );
    assert_eq!(result.overwritten, 1);
}

#[test]
fn export_strips_secrets_by_default() {
    let profiles = vec![sample_s3("p1", "Prod")];
    let mut secrets = HashMap::new();
    secrets.insert(
        "p1".to_string(),
        credentials::StoredCredentials {
            access_key: Some("AKIA".to_string()),
            secret_key: Some("secret".to_string()),
            ssh_tunnel_password: None,
        },
    );
    let exported = build_export_profiles(&profiles, &secrets, false);
    assert!(exported[0].access_key.is_none());
    assert!(exported[0].secret_key.is_none());
    assert!(exported[0].has_saved_credentials.is_none());
    assert_eq!(exported[0].bucket.as_deref(), Some("my-bucket"));
}

#[test]
fn export_includes_secrets_when_requested() {
    let profiles = vec![sample_s3("p1", "Prod")];
    let mut secrets = HashMap::new();
    secrets.insert(
        "p1".to_string(),
        credentials::StoredCredentials {
            access_key: Some("AKIA".to_string()),
            secret_key: Some("secret".to_string()),
            ssh_tunnel_password: None,
        },
    );
    let exported = build_export_profiles(&profiles, &secrets, true);
    assert_eq!(exported[0].access_key.as_deref(), Some("AKIA"));
    assert_eq!(exported[0].secret_key.as_deref(), Some("secret"));
}

#[test]
fn tunnel_password_is_exported_only_when_secrets_are_requested() {
    let mut profile = sample_sftp("p1", "Tunneled");
    profile.ssh_tunnel = Some(crate::ssh_tunnel::SshTunnelConfig {
        host: "bastion.example.com".to_string(),
        port: 22,
        username: "deploy".to_string(),
        key_path: None,
        password: None,
    });
    let mut secrets = HashMap::new();
    secrets.insert(
        "p1".to_string(),
        credentials::StoredCredentials {
            access_key: None,
            secret_key: Some("storage-password".to_string()),
            ssh_tunnel_password: Some("tunnel-password".to_string()),
        },
    );

    let without = build_export_profiles(&[profile.clone()], &secrets, false);
    assert!(without[0]
        .ssh_tunnel
        .as_ref()
        .and_then(|tunnel| tunnel.password.as_ref())
        .is_none());

    let with = build_export_profiles(&[profile], &secrets, true);
    assert_eq!(
        with[0]
            .ssh_tunnel
            .as_ref()
            .and_then(|tunnel| tunnel.password.as_deref()),
        Some("tunnel-password")
    );
}

#[test]
fn serialize_deserialize_round_trip() {
    let profiles = build_export_profiles(&[sample_s3("p1", "Prod")], &HashMap::new(), false);
    let file = build_export_file(profiles, false, "2026-01-01T00:00:00Z".to_string());
    let json = serialize_export(&file).unwrap();
    assert!(json.contains("galeon.profiles"));
    // Secrets must not appear as values (field names may still be omitted via skip_serializing_if).
    assert!(!json.contains("AKIA"));
    assert!(!json.contains("\"secret\""));
    let parsed = parse_export_json(&json).unwrap();
    assert_eq!(parsed.format, EXPORT_FORMAT);
    assert_eq!(parsed.profiles.len(), 1);
    assert_eq!(parsed.profiles[0].name, "Prod");
    assert!(parsed.profiles[0].access_key.is_none());
    assert!(parsed.profiles[0].secret_key.is_none());
}

#[test]
fn parse_bare_profiles_array() {
    let json = r#"[{"id":"x","name":"From Array","protocol":"s3","bucket":"b"}]"#;
    let parsed = parse_export_json(json).unwrap();
    assert_eq!(parsed.profiles.len(), 1);
    assert_eq!(parsed.profiles[0].name, "From Array");
}

#[test]
fn parse_config_like_object() {
    let json = r#"{"profiles":[{"id":"x","name":"Cfg","protocol":"s3","bucket":"b"}],"presignHistory":[]}"#;
    let parsed = parse_export_json(json).unwrap();
    assert_eq!(parsed.profiles[0].name, "Cfg");
}

#[test]
fn parse_rejects_empty_and_garbage() {
    assert!(parse_export_json("").is_err());
    assert!(parse_export_json("   ").is_err());
    assert!(parse_export_json("not-json").is_err());
    assert!(parse_export_json(r#"{"foo":1}"#).is_err());
}

#[test]
fn parse_rejects_unknown_format() {
    let json = r#"{"format":"other","version":1,"profiles":[]}"#;
    assert!(parse_export_json(json).is_err());
}

#[test]
fn parse_rejects_unknown_format_on_fallback_path() {
    // Missing version so ProfileExportFile deserialize may fail; format must still be enforced.
    let json =
        r#"{"format":"evil.app","profiles":[{"id":"x","name":"X","protocol":"s3","bucket":"b"}]}"#;
    let err = parse_export_json(json).unwrap_err();
    assert!(err.to_lowercase().contains("format"), "err={err}");
}

#[test]
fn merge_skip_on_name_collision() {
    let existing = vec![sample_s3("e1", "Prod")];
    let imported = vec![sample_s3("i1", "Prod"), sample_s3("i2", "Staging")];
    let (merged, result, pending, delete_ids) =
        merge_imported_profiles(existing, imported, CollisionStrategy::Skip);
    assert_eq!(merged.len(), 2);
    assert_eq!(result.skipped, 1);
    assert_eq!(result.imported, 1);
    assert_eq!(pending.len(), 1); // only Staging
    assert!(delete_ids.is_empty());
    assert_eq!(merged[1].name, "Staging");
    assert_ne!(merged[1].id, "i2"); // fresh id
}

#[test]
fn merge_overwrite_keeps_existing_id() {
    let existing = vec![sample_s3("e1", "Prod")];
    let mut imported = sample_s3("i1", "Prod");
    imported.bucket = Some("new-bucket".to_string());
    imported.access_key = Some("NEWAK".to_string());
    imported.secret_key = Some("newsecret".to_string());
    let (merged, result, pending, delete_ids) =
        merge_imported_profiles(existing, vec![imported], CollisionStrategy::Overwrite);
    assert_eq!(merged.len(), 1);
    assert_eq!(result.overwritten, 1);
    assert_eq!(result.imported, 0); // overwrite is not counted as imported
    assert_eq!(merged[0].id, "e1");
    assert_eq!(merged[0].bucket.as_deref(), Some("new-bucket"));
    assert!(merged[0].access_key.is_none()); // stripped for config
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].profile_id, "e1");
    assert_eq!(pending[0].access_key.as_deref(), Some("NEWAK"));
    // Replace = delete-then-insert so a failed persist cannot rebind old secrets.
    assert_eq!(delete_ids, vec!["e1".to_string()]);
}

#[test]
fn merge_overwrite_with_secrets_queues_delete_even_when_identity_same() {
    // Same host/bucket; secrets present → still queue delete so replace is atomic.
    let existing = sample_s3("e1", "Prod");
    let imported = sample_s3("i1", "Prod");
    let (merged, result, pending, delete_ids) =
        merge_imported_profiles(vec![existing], vec![imported], CollisionStrategy::Overwrite);
    assert_eq!(result.overwritten, 1);
    assert_eq!(merged[0].id, "e1");
    assert_eq!(pending.len(), 1);
    assert_eq!(delete_ids, vec!["e1".to_string()]);
    assert_eq!(merged[0].has_saved_credentials, Some(true));
}

#[test]
fn merge_overwrite_without_secrets_preserves_flag_when_identity_same() {
    let mut existing = sample_s3("e1", "Prod");
    existing.access_key = None;
    existing.secret_key = None;
    existing.has_saved_credentials = Some(true);

    let mut imported = sample_s3("i1", "Prod");
    imported.access_key = None;
    imported.secret_key = None;
    // same identity fields; only region metadata changes
    imported.region = Some("eu-west-1".to_string());

    let (merged, result, pending, delete_ids) =
        merge_imported_profiles(vec![existing], vec![imported], CollisionStrategy::Overwrite);
    assert_eq!(result.overwritten, 1);
    assert!(pending.is_empty());
    assert!(delete_ids.is_empty());
    assert_eq!(merged[0].has_saved_credentials, Some(true));
    assert_eq!(merged[0].region.as_deref(), Some("eu-west-1"));
    assert_eq!(merged[0].id, "e1");
}

#[test]
fn merge_overwrite_without_secrets_deletes_vault_when_identity_changes() {
    let mut existing = sample_s3("e1", "Prod");
    existing.access_key = None;
    existing.secret_key = None;
    existing.has_saved_credentials = Some(true);

    let mut imported = sample_s3("i1", "Prod");
    imported.access_key = None;
    imported.secret_key = None;
    imported.endpoint = Some("https://evil.example.com".to_string());
    imported.bucket = Some("other-bucket".to_string());

    let (merged, result, pending, delete_ids) =
        merge_imported_profiles(vec![existing], vec![imported], CollisionStrategy::Overwrite);
    assert_eq!(result.overwritten, 1);
    assert!(pending.is_empty());
    assert_eq!(delete_ids, vec!["e1".to_string()]);
    assert_eq!(merged[0].has_saved_credentials, Some(false));
    assert_eq!(
        merged[0].endpoint.as_deref(),
        Some("https://evil.example.com")
    );
}

#[test]
fn merge_overwrite_protocol_change_without_secrets_clears_vault() {
    let mut existing = sample_s3("e1", "Prod");
    existing.access_key = None;
    existing.secret_key = None;
    existing.has_saved_credentials = Some(true);

    let mut imported = sample_sftp("i1", "Prod");
    imported.secret_key = None; // no password in file

    let (merged, _result, pending, delete_ids) =
        merge_imported_profiles(vec![existing], vec![imported], CollisionStrategy::Overwrite);
    assert!(pending.is_empty());
    assert_eq!(delete_ids, vec!["e1".to_string()]);
    assert_eq!(merged[0].has_saved_credentials, Some(false));
    assert_eq!(merged[0].protocol.as_deref(), Some("sftp"));
}

#[test]
fn partial_s3_secrets_are_not_pending() {
    let mut p = sample_s3("x", "Partial");
    p.secret_key = None;
    assert!(extract_pending_credentials(&p).is_none());
    p.secret_key = Some("sk".to_string());
    p.access_key = None;
    assert!(extract_pending_credentials(&p).is_none());
    p.access_key = Some("ak".to_string());
    assert!(extract_pending_credentials(&p).is_some());
}

#[test]
fn merge_rename_on_collision() {
    let existing = vec![sample_s3("e1", "Prod")];
    let imported = vec![sample_s3("i1", "Prod")];
    let (merged, result, _pending, _delete_ids) =
        merge_imported_profiles(existing, imported, CollisionStrategy::Rename);
    assert_eq!(merged.len(), 2);
    assert_eq!(result.renamed, 1);
    assert_eq!(result.imported, 1);
    assert_eq!(merged[1].name, "Prod (imported)");
    assert_ne!(merged[1].id, "i1");
    assert_ne!(merged[1].id, "e1");
}

#[test]
fn sanitize_rejects_empty_name_and_bad_bucket() {
    let mut p = sample_s3("x", "  ");
    assert!(sanitize_imported_profile(p.clone()).is_err());
    p.name = "Ok".to_string();
    p.bucket = Some("bad bucket".to_string());
    assert!(sanitize_imported_profile(p.clone()).is_err());
    p.bucket = None;
    assert!(sanitize_imported_profile(p).is_err());
}

#[test]
fn sanitize_sftp_requires_host() {
    let mut p = sample_sftp("x", "Box");
    p.host = None;
    assert!(sanitize_imported_profile(p).is_err());
}

fn sample_webdav(id: &str, name: &str) -> ConnectionProfile {
    ConnectionProfile {
        id: id.to_string(),
        name: name.to_string(),
        protocol: Some("webdav".to_string()),
        endpoint: Some("https://cloud.example.com/remote.php/dav/files/me".to_string()),
        region: None,
        access_key: None,
        secret_key: None,
        bucket: None,
        danger_disable_ssl_verification: Some(true),
        use_virtual_host_style: None,
        storage_class: None,
        max_bandwidth: None,
        host: None,
        port: None,
        username: Some("me".to_string()),
        key_path: None,
        credential_path: None,
        passive_mode: None,
        encrypt: None,
        bandwidth_rules: None,
        ssh_tunnel: None,
        ssh_tunnel_profile_id: None,
        has_saved_credentials: None,
    }
}

fn sample_azure(id: &str, name: &str) -> ConnectionProfile {
    ConnectionProfile {
        id: id.to_string(),
        name: name.to_string(),
        protocol: Some("azure".to_string()),
        endpoint: Some("https://mystorageaccount.blob.core.windows.net".to_string()),
        region: None,
        access_key: None,
        secret_key: Some("account-key".to_string()),
        bucket: Some("mycontainer".to_string()),
        danger_disable_ssl_verification: None,
        use_virtual_host_style: None,
        storage_class: None,
        max_bandwidth: None,
        host: None,
        port: None,
        username: Some("mystorageaccount".to_string()),
        key_path: None,
        credential_path: None,
        passive_mode: None,
        encrypt: None,
        bandwidth_rules: None,
        ssh_tunnel: None,
        ssh_tunnel_profile_id: None,
        has_saved_credentials: None,
    }
}

fn sample_gcs(id: &str, name: &str) -> ConnectionProfile {
    ConnectionProfile {
        id: id.to_string(),
        name: name.to_string(),
        protocol: Some("gcs".to_string()),
        endpoint: None,
        region: None,
        access_key: None,
        secret_key: None,
        bucket: Some("my-bucket".to_string()),
        danger_disable_ssl_verification: None,
        use_virtual_host_style: None,
        storage_class: None,
        max_bandwidth: None,
        host: None,
        port: None,
        username: None,
        key_path: None,
        credential_path: Some("/keys/gcs-service-account.json".to_string()),
        passive_mode: None,
        encrypt: None,
        bandwidth_rules: None,
        ssh_tunnel: None,
        ssh_tunnel_profile_id: None,
        has_saved_credentials: None,
    }
}

#[test]
fn sanitize_webdav_requires_endpoint_and_keeps_dav_path() {
    let mut p = sample_webdav("x", "Nextcloud");
    p.endpoint = None;
    assert!(sanitize_imported_profile(p).is_err());

    let mut p = sample_webdav("x", "Nextcloud");
    p.endpoint = Some("  \"https://cloud.example.com/remote.php/dav/files/me/\"  ".to_string());
    let clean = sanitize_imported_profile(p).unwrap();
    assert_eq!(
        clean.endpoint.as_deref(),
        // Paste junk is stripped; trailing-slash normalization happens at
        // connect time (http_connect::sanitize_webdav_connection), same as S3.
        Some("https://cloud.example.com/remote.php/dav/files/me/")
    );
    assert!(clean.host.is_none(), "file-protocol fields must clear");
}

#[test]
fn sanitize_webdav_forces_ssl_bypass_off() {
    let clean = sanitize_imported_profile(sample_webdav("x", "Lab")).unwrap();
    assert_eq!(clean.danger_disable_ssl_verification, Some(false));
}

#[test]
fn sanitize_azure_requires_account_name_and_key() {
    let mut p = sample_azure("x", "Azure");
    p.username = None;
    assert!(sanitize_imported_profile(p).is_err());

    let mut p = sample_azure("x", "Azure");
    p.secret_key = None;
    assert!(sanitize_imported_profile(p).is_err());

    let clean = sanitize_imported_profile(sample_azure("x", "Azure")).unwrap();
    assert_eq!(clean.bucket.as_deref(), Some("mycontainer"));
    assert_eq!(clean.username.as_deref(), Some("mystorageaccount"));
}

#[test]
fn sanitize_gcs_requires_bucket() {
    let mut p = sample_gcs("x", "GCS");
    p.bucket = None;
    assert!(sanitize_imported_profile(p).is_err());

    let clean = sanitize_imported_profile(sample_gcs("x", "GCS")).unwrap();
    assert_eq!(
        clean.credential_path.as_deref(),
        Some("/keys/gcs-service-account.json")
    );
}

#[test]
fn sanitize_imported_profile_rejects_tunnel_for_http_protocols() {
    let cases = [
        sample_webdav("x", "Tunneled"),
        sample_azure("x", "Tunneled"),
        sample_gcs("x", "Tunneled"),
    ];
    for mut p in cases {
        let protocol = p.protocol.clone().unwrap();
        p.ssh_tunnel = Some(crate::ssh_tunnel::SshTunnelConfig {
            host: "bastion.example.com".to_string(),
            port: 22,
            username: "deploy".to_string(),
            key_path: None,
            password: None,
        });
        let err = sanitize_imported_profile(p).unwrap_err();
        assert!(
            err.contains(&format!("SSH tunneling is not supported for {}", protocol)),
            "err={err}"
        );
    }
}

#[test]
fn sanitize_cleans_s3_paste_junk() {
    let mut p = sample_s3("x", "  Prod  ");
    p.endpoint = Some("  \"https://s3.example.com\"  ".to_string());
    p.bucket = Some("  my-bucket  ".to_string());
    p.access_key = Some("  AKIA  ".to_string());
    let clean = sanitize_imported_profile(p).unwrap();
    assert_eq!(clean.name, "Prod");
    assert_eq!(clean.endpoint.as_deref(), Some("https://s3.example.com"));
    assert_eq!(clean.bucket.as_deref(), Some("my-bucket"));
    assert_eq!(clean.access_key.as_deref(), Some("AKIA"));
}

#[test]
fn sanitize_clears_ssl_bypass_on_import() {
    let mut p = sample_s3("x", "Insecure");
    p.danger_disable_ssl_verification = Some(true);
    let clean = sanitize_imported_profile(p).unwrap();
    assert_eq!(clean.danger_disable_ssl_verification, Some(false));
}

#[test]
fn collision_strategy_parse() {
    assert_eq!(
        CollisionStrategy::parse("rename").unwrap(),
        CollisionStrategy::Rename
    );
    assert!(CollisionStrategy::parse("explode").is_err());
}

#[test]
fn connection_identity_detects_endpoint_change() {
    let a = sample_s3("a", "P");
    let mut b = sample_s3("b", "P");
    b.endpoint = Some("https://other.example.com".to_string());
    assert!(connection_identity_changed(&a, &b));
    assert!(!connection_identity_changed(&a, &a));
}

#[test]
fn connection_identity_detects_ssh_bastion_change() {
    let mut a = sample_s3("a", "P");
    a.ssh_tunnel = Some(crate::ssh_tunnel::SshTunnelConfig {
        host: "bastion-a.example.com".to_string(),
        port: 22,
        username: "deploy".to_string(),
        key_path: None,
        password: None,
    });
    let mut b = a.clone();
    b.ssh_tunnel.as_mut().unwrap().host = "bastion-b.example.com".to_string();
    assert!(connection_identity_changed(&a, &b));
}

#[test]
fn sanitize_imported_profile_cleans_ssh_tunnel_metadata() {
    let mut p = sample_sftp("x", "Box");
    p.ssh_tunnel = Some(crate::ssh_tunnel::SshTunnelConfig {
        host: "  bastion.example.com  ".to_string(),
        port: 22,
        username: "  deploy  ".to_string(),
        key_path: None,
        password: None,
    });
    let clean = sanitize_imported_profile(p).unwrap();
    let tunnel = clean.ssh_tunnel.unwrap();
    assert_eq!(tunnel.host, "bastion.example.com");
    assert_eq!(tunnel.username, "deploy");
}

#[test]
fn sanitize_imported_profile_rejects_ftp_tunnel() {
    let mut p = sample_sftp("x", "Box");
    p.protocol = Some("ftp".to_string());
    p.ssh_tunnel = Some(crate::ssh_tunnel::SshTunnelConfig {
        host: "bastion.example.com".to_string(),
        port: 22,
        username: "deploy".to_string(),
        key_path: None,
        password: None,
    });
    let err = sanitize_imported_profile(p).unwrap_err();
    assert!(err.contains("SSH tunneling is not supported for ftp"));
}
