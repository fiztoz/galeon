//! Reading a remote object's size and the head of its bytes, across every
//! session protocol.
//!
//! The Properties Inspector preview (`read_object_preview`) and the MCP
//! server's `read_file` tool both read through here, so the per-protocol
//! branching lives in one place.

use crate::*;

/// Size in bytes of the object at `key`.
pub(crate) async fn object_size(session: &StorageSession, key: &str) -> Result<u64, String> {
    match session {
        StorageSession::OpenDAL(op) => op
            .stat(key)
            .await
            .map(|meta| meta.content_length())
            .map_err(|e| e.to_string()),
        // Native sessions are synchronous, so they run off the async runtime.
        StorageSession::NativeSFTP(sftp) => {
            let sftp = Arc::clone(sftp);
            let key = key.to_string();
            tokio::task::spawn_blocking(move || {
                let session = sftp.lock().map_err(|e| format!("Lock: {}", e))?;
                session.file_size(&key)
            })
            .await
            .map_err(|e| format!("Size task failed: {}", e))?
        }
        StorageSession::FTP(ftp) => {
            let ftp = Arc::clone(ftp);
            let key = key.to_string();
            tokio::task::spawn_blocking(move || {
                let mut session = ftp.lock().map_err(|e| format!("Lock: {}", e))?;
                session.file_size(&key)
            })
            .await
            .map_err(|e| format!("Size task failed: {}", e))?
        }
    }
}

/// Read at most `limit` bytes from the start of the object at `key`.
///
/// OpenDAL and native SFTP read only the head; FTP has no ranged read and
/// fetches the whole file, refusing files over its preview cap
/// (`ftp_native::check_ftp_preview_size`).
pub(crate) async fn read_object_head(
    session: &StorageSession,
    key: &str,
    limit: u64,
) -> Result<Vec<u8>, String> {
    match session {
        StorageSession::OpenDAL(op) => {
            let meta = op.stat(key).await.map_err(|e| e.to_string())?;
            let end = meta.content_length().min(limit);
            if end == 0 {
                return Ok(Vec::new());
            }
            let buf = op
                .read_with(key)
                .range(0..end)
                .await
                .map_err(|e| e.to_string())?;
            Ok(buf.to_bytes().to_vec())
        }
        StorageSession::NativeSFTP(sftp) => {
            let sftp = Arc::clone(sftp);
            let key = key.to_string();
            tokio::task::spawn_blocking(move || {
                let session = sftp.lock().map_err(|e| format!("Lock: {}", e))?;
                session.read_head(&key, limit)
            })
            .await
            .map_err(|e| format!("Preview task failed: {}", e))?
        }
        StorageSession::FTP(ftp) => {
            let ftp = Arc::clone(ftp);
            let key = key.to_string();
            tokio::task::spawn_blocking(move || {
                let mut session = ftp.lock().map_err(|e| format!("Lock: {}", e))?;
                session.read_head(&key, limit)
            })
            .await
            .map_err(|e| format!("Preview task failed: {}", e))?
        }
    }
}
