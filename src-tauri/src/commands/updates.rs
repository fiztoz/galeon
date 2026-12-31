// In-app updates: check, install, and the restart that finishes one.

use crate::*;

/// What a restart would interrupt, so the UI can ask before it does.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UnfinishedWork {
    pub transfers: usize,
    pub syncs: usize,
    pub deletes: usize,
    pub editors: usize,
}

/// The version on offer, or `None` when this build is current.
#[tauri::command]
pub async fn check_for_update(app_handle: AppHandleType) -> Result<Option<String>, String> {
    let update = app_update::find_update(&app_handle).await?;
    Ok(update.map(|update| update.version))
}

#[tauri::command]
pub async fn install_update(
    app_handle: AppHandleType,
    on_percent: tauri::ipc::Channel<u8>,
) -> Result<String, String> {
    app_update::install_update(&app_handle, |percent| {
        let _ = on_percent.send(percent);
    })
    .await
}

#[tauri::command]
pub async fn get_unfinished_work(
    state: tauri::State<'_, GaleonEngine>,
) -> Result<UnfinishedWork, String> {
    Ok(UnfinishedWork {
        transfers: state.transfers.read().await.len(),
        syncs: state.sync_runs.read().await.len(),
        deletes: state.delete_jobs.read().await.len(),
        editors: state.editors.read().await.len(),
    })
}

#[tauri::command]
pub fn restart_app(app_handle: AppHandleType) -> Result<(), String> {
    app_update::restart(&app_handle)
}
