// The three Tauri commands. Thin: validate, call the domain fn, map errors.

use super::*;

/// Preview an import file without writing config or keyring.
#[tauri::command]
pub async fn preview_profile_import(path: String) -> Result<ImportPreview, String> {
    let path = validate_import_path(&path)?;
    let raw = read_import_file_limited(&path)?;
    let hash = content_hash(&raw);
    let export = parse_export_json(&raw)?;
    if export.profiles.is_empty() {
        return Err("Import file contains no profiles.".to_string());
    }
    Ok(build_import_preview(&export, hash))
}

/// TOCTOU gate: bind the import to the exact bytes that were previewed.
///
/// Extracted from `import_profiles` so the policy is testable on its own — it is
/// the control that stops a file being swapped between preview and apply, and
/// SECURITY.md advertises it as a feature, so it needs coverage rather than
/// being buried in a command body.
///
/// - `includes_secrets`: a secrets import MUST carry the preview hash. Omitting
///   it would let a swapped file write whatever credentials it likes into the
///   keyring with no confirmation against what the user actually saw.
/// - Otherwise the hash is optional, but verified whenever the UI supplied one.
pub(crate) fn verify_import_hash(
    includes_secrets: bool,
    actual_hash: &str,
    expected_content_hash: Option<&str>,
) -> Result<(), String> {
    let expected = expected_content_hash
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if includes_secrets {
        return match expected {
            Some(expected) if expected == actual_hash => Ok(()),
            Some(_) => Err(
                "Import file changed since preview. Choose the file again to continue.".to_string(),
            ),
            None => Err(
                "Content hash from preview is required when the import file includes secrets."
                    .to_string(),
            ),
        };
    }

    if let Some(expected) = expected {
        if expected != actual_hash {
            return Err(
                "Import file changed since preview. Choose the file again to continue.".to_string(),
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::verify_import_hash;

    const CHANGED: &str = "Import file changed since preview. Choose the file again to continue.";
    const REQUIRED: &str =
        "Content hash from preview is required when the import file includes secrets.";

    #[test]
    fn secrets_import_with_the_matching_preview_hash_is_accepted() {
        assert!(verify_import_hash(true, "abc123", Some("abc123")).is_ok());
    }

    #[test]
    fn secrets_import_without_a_hash_is_rejected() {
        // The critical case: no confirmation that what is applied is what was
        // previewed, which is exactly what the hash exists to prevent.
        assert_eq!(
            verify_import_hash(true, "abc123", None).unwrap_err(),
            REQUIRED
        );
    }

    #[test]
    fn secrets_import_with_a_blank_hash_is_rejected() {
        // A whitespace-only hash must not read as "provided".
        assert_eq!(
            verify_import_hash(true, "abc123", Some("   ")).unwrap_err(),
            REQUIRED
        );
    }

    #[test]
    fn swapped_file_is_rejected_when_secrets_are_present() {
        assert_eq!(
            verify_import_hash(true, "attacker-hash", Some("preview-hash")).unwrap_err(),
            CHANGED
        );
    }

    #[test]
    fn swapped_file_is_rejected_when_the_ui_supplied_a_hash() {
        assert_eq!(
            verify_import_hash(false, "attacker-hash", Some("preview-hash")).unwrap_err(),
            CHANGED
        );
    }

    #[test]
    fn a_secretless_import_may_omit_the_hash() {
        // Deliberate: non-secret imports stay usable without the preview step.
        assert!(verify_import_hash(false, "abc123", None).is_ok());
    }

    #[test]
    fn a_secretless_import_with_a_matching_hash_is_accepted() {
        assert!(verify_import_hash(false, "abc123", Some("abc123")).is_ok());
    }

    #[test]
    fn the_hash_is_trimmed_before_comparison() {
        assert!(verify_import_hash(true, "abc123", Some("  abc123\n")).is_ok());
    }
}

/// Load the chosen profiles in the shape an export file holds: tunnel metadata
/// embedded, and secrets attached only when asked for.
fn load_profiles_for_export(
    app_handle: &AppHandleType,
    state: &GaleonEngine,
    profile_ids: Option<Vec<String>>,
    include_secrets: bool,
) -> Result<Vec<ConnectionProfile>, String> {
    let config = read_config(app_handle)?;
    let mut selected = select_export_profiles(config.profiles, profile_ids)?;

    // Connection profiles only persist a local tunnel-profile reference. Embed
    // its metadata in the portable export so importing on another machine works.
    let mut tunnel_profile_ids = HashMap::new();
    for profile in &mut selected {
        let Some(tunnel_profile_id) = profile.ssh_tunnel_profile_id.take() else {
            continue;
        };
        let tunnel_profile =
            crate::ssh_tunnel_profiles::get_profile(app_handle, &tunnel_profile_id)
                .map_err(|e| format!("Could not export profile {:?}: {e}", profile.name))?;
        profile.ssh_tunnel = Some(tunnel_profile.as_config());
        tunnel_profile_ids.insert(profile.id.clone(), tunnel_profile_id);
    }

    let mut secrets: HashMap<String, credentials::StoredCredentials> = HashMap::new();
    if include_secrets {
        let loaded_at = now_ms();
        for p in &selected {
            // Fail closed: vault/keyring errors must not produce a silent secrets-less export.
            let mut stored = credentials::load_stored_credentials_cached(
                &state.credential_cache,
                &p.id,
                loaded_at,
            )
            .map_err(|e| {
                format!(
                    "Failed to load credentials for profile {:?} while exporting secrets: {}",
                    p.name, e
                )
            })?;
            if let Some(tunnel_profile_id) = tunnel_profile_ids.get(&p.id) {
                stored.ssh_tunnel_password = credentials::load_ssh_tunnel_password_cached(
                    &state.credential_cache,
                    &crate::ssh_tunnel_profiles::credential_id(tunnel_profile_id),
                    loaded_at,
                )
                .map_err(|e| {
                    format!(
                        "Failed to load SSH tunnel password for profile {:?} while exporting secrets: {}",
                        p.name, e
                    )
                })?;
            }
            secrets.insert(p.id.clone(), stored);
        }
    }

    Ok(build_export_profiles(&selected, &secrets, include_secrets))
}

/// Export the chosen profiles (or all, when `profile_ids` is absent) to one JSON file.
#[tauri::command]
pub async fn export_profiles(
    app_handle: AppHandleType,
    state: tauri::State<'_, GaleonEngine>,
    path: String,
    profile_ids: Option<Vec<String>>,
    include_secrets: bool,
) -> Result<(), String> {
    let path = validate_export_path(&path)?;
    let profiles = load_profiles_for_export(&app_handle, &state, profile_ids, include_secrets)?;
    let exported_at = chrono::Utc::now().to_rfc3339();
    let file = build_export_file(profiles, include_secrets, exported_at);
    let json = serialize_export(&file)?;
    // Owner-only: a secrets export is plaintext credentials on disk, and this
    // is the one file the user is explicitly told to delete when done — so it
    // should not be readable by every account on the machine while it sits in
    // their Downloads folder. Secrets-less exports are harmless either way.
    crate::store_io::write_private(std::path::Path::new(&path), json)
        .map_err(|e| format!("Failed to write export file: {}", e))?;
    Ok(())
}

/// Export the chosen profiles into a folder, one JSON file each. Existing files
/// are never replaced. Returns the names of the files that were written.
#[tauri::command]
pub async fn export_profiles_separately(
    app_handle: AppHandleType,
    state: tauri::State<'_, GaleonEngine>,
    folder: String,
    profile_ids: Option<Vec<String>>,
    include_secrets: bool,
) -> Result<Vec<String>, String> {
    let folder = validate_export_dir(&folder)?;
    let profiles = load_profiles_for_export(&app_handle, &state, profile_ids, include_secrets)?;
    let exported_at = chrono::Utc::now().to_rfc3339();
    let exports = profiles
        .into_iter()
        .map(|profile| {
            let name = profile.name.clone();
            let file = build_export_file(vec![profile], include_secrets, exported_at.clone());
            Ok((name, serialize_export(&file)?))
        })
        .collect::<Result<Vec<_>, String>>()?;
    write_separate_exports(&folder, &exports)
}

/// Import profiles from a JSON file path and merge into config.
///
/// When the file contains secrets, `confirm_secrets` must be true (UI confirm step)
/// and `expected_content_hash` is **required** (from preview) so a swapped file
/// between preview and confirm cannot install different secrets.
/// When the file has no secrets, `expected_content_hash` remains optional — if
/// provided it must still match.
#[tauri::command]
pub async fn import_profiles(
    app_handle: AppHandleType,
    state: tauri::State<'_, GaleonEngine>,
    path: String,
    collision_strategy: String,
    confirm_secrets: Option<bool>,
    expected_content_hash: Option<String>,
) -> Result<ImportResult, String> {
    let path = validate_import_path(&path)?;
    let strategy = CollisionStrategy::parse(&collision_strategy)?;

    let raw = read_import_file_limited(&path)?;
    let hash = content_hash(&raw);

    let export = parse_export_json(&raw)?;
    if export.profiles.is_empty() {
        return Err("Import file contains no profiles.".to_string());
    }

    let preview = build_import_preview(&export, hash.clone());
    if preview.includes_secrets && !confirm_secrets.unwrap_or(false) {
        return Err(
            "Import file contains secrets. Confirm storing them in the system keyring first."
                .to_string(),
        );
    }

    verify_import_hash(
        preview.includes_secrets,
        &hash,
        expected_content_hash.as_deref(),
    )?;

    let mut config = read_config(&app_handle)?;
    let (merged, mut result, pending, delete_ids) =
        merge_imported_profiles(config.profiles, export.profiles, strategy);

    // Order matters for rebinding safety:
    // 1) Delete stale vault entries for identity-changed overwrites FIRST so a
    //    later failure cannot leave old secrets bound to a new host/endpoint.
    // 2) Write config (profiles on disk).
    // 3) Persist any newly imported secrets.
    //
    // If step 3 fails after step 2, return Ok with a warning message so the UI
    // reloads the already-written config instead of leaving a stale form.
    if let Err(e) = delete_profile_credentials(&state, &delete_ids) {
        return Err(format!(
            "Import aborted before saving profiles: failed to clear stale credentials: {}",
            e
        ));
    }

    config.profiles = merged;
    write_config(&app_handle, &config).map_err(|e| {
        format!(
            "Failed to write profiles after clearing stale credentials: {}. Re-enter secrets for affected profiles if needed.",
            e
        )
    })?;

    if let Err(e) = persist_pending_credentials(&state, &pending) {
        result.messages.push(format!(
            "Profiles were saved, but storing some secrets failed: {}. Re-enter credentials for affected profiles.",
            e
        ));
    }

    Ok(result)
}
