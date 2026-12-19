// Directory listing for a live session, plus existence probes.

use crate::*;

#[tauri::command]
pub async fn list_directory(
    state: tauri::State<'_, GaleonEngine>,
    session_id: String,
    prefix: String,
) -> Result<DirectoryListing, String> {
    let sessions = state.active_sessions.read().await;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| "Active session not found".to_string())?
        .clone();
    drop(sessions);

    // One listing implementation lives in `listing::list_remote_dir`; the sync
    // tree walker shares it. Do not re-inline the protocol match here.
    let limit = MAX_LISTING_OBJECTS;
    let objects = list_remote_dir(&session, &prefix, Some(limit)).await?;
    let returned = objects.len();

    // Re-listing without a cap just to confirm overflow would double the IPC
    // cost this cap exists to avoid. A completely full page is the honest
    // signal available that the prefix holds more than the cap.
    Ok(DirectoryListing {
        truncated: returned >= limit,
        objects,
        returned,
        limit,
    })
}

/// Every file under a remote folder, for downloading the folder as a tree.
///
/// Walks with the same per-protocol walker the sync planner uses, so there is
/// no listing cap: a folder download that silently left files out would be
/// worse than a slow one. Entries whose relative path could escape the local
/// destination are dropped.
#[tauri::command]
pub async fn list_folder_files(
    state: tauri::State<'_, GaleonEngine>,
    session_id: String,
    prefix: String,
) -> Result<Vec<FolderFile>, String> {
    if is_unsafe_root_path(&prefix) {
        return Err("Path traversal detected".to_string());
    }
    let sessions = state.active_sessions.read().await;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| "Active session not found".to_string())?
        .clone();
    drop(sessions);

    let entries = walk_remote_tree(&session, &prefix).await?;
    Ok(folder_files(&prefix, entries))
}

/// Turn walker entries into download items under `prefix`, dropping any
/// relative path that is absolute or climbs out with `..`.
pub(crate) fn folder_files(prefix: &str, entries: Vec<SyncFileEntry>) -> Vec<FolderFile> {
    entries
        .into_iter()
        .filter_map(|(rel, size, _)| {
            let rel = normalize_rel_path(&rel);
            if rel.is_empty() || is_unsafe_relative_path(&rel) {
                return None;
            }
            Some(FolderFile {
                remote_key: join_remote_key(prefix, &rel),
                relative_path: rel,
                size_bytes: size,
            })
        })
        .collect()
}

// 4. File System Helpers
#[tauri::command]
pub async fn check_file_exists(path: String) -> Result<bool, String> {
    Ok(std::path::Path::new(&path).exists())
}

#[tauri::command]
pub async fn check_remote_exists(
    state: tauri::State<'_, GaleonEngine>,
    session_id: String,
    key: String,
) -> Result<bool, String> {
    let sessions = state.active_sessions.read().await;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| "Session not found".to_string())?
        .clone();
    drop(sessions);

    match session {
        StorageSession::OpenDAL(op) => match op.stat(&key).await {
            Ok(_) => Ok(true),
            Err(e) if e.kind() == opendal::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e.to_string()),
        },
        StorageSession::NativeSFTP(sftp_arc) => {
            let sftp = sftp_arc.lock().map_err(|e| format!("Lock: {}", e))?;
            Ok(sftp.exists(&key))
        }
        StorageSession::FTP(ftp_arc) => {
            let mut ftp = ftp_arc.lock().map_err(|e| format!("Lock: {}", e))?;
            Ok(ftp.exists(&key))
        }
    }
}

// 5. Transfer Queue Persistence

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_files_joins_keys_and_keeps_relative_paths() {
        let entries = vec![
            ("a.txt".to_string(), 3, None),
            ("sub/b.txt".to_string(), 5, Some(1)),
        ];
        let files = folder_files("photos/", entries);
        assert_eq!(
            files,
            vec![
                FolderFile {
                    remote_key: "photos/a.txt".to_string(),
                    relative_path: "a.txt".to_string(),
                    size_bytes: 3,
                },
                FolderFile {
                    remote_key: "photos/sub/b.txt".to_string(),
                    relative_path: "sub/b.txt".to_string(),
                    size_bytes: 5,
                },
            ]
        );
    }

    #[test]
    fn folder_files_drops_paths_that_escape_the_destination() {
        let entries = vec![
            ("../etc/passwd".to_string(), 1, None),
            ("/abs.txt".to_string(), 1, None),
            ("C:/win.txt".to_string(), 1, None),
            ("".to_string(), 0, None),
            ("ok.txt".to_string(), 1, None),
        ];
        let keys: Vec<String> = folder_files("", entries)
            .into_iter()
            .map(|f| f.remote_key)
            .collect();
        assert_eq!(keys, vec!["abs.txt".to_string(), "ok.txt".to_string()]);
    }
}
