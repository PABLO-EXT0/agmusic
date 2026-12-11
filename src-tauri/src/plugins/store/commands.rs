use std::sync::Arc;

use tauri::State;

use super::{InstallResult, StoreListing, StoreService, UpdateInfo};
use crate::error::AppResult;

type Svc<'a> = State<'a, Arc<StoreService>>;

/// `store_list()` -> `{entries: StoreEntry[], repos: RepoInfo[]}`
#[tauri::command]
pub async fn store_list(svc: Svc<'_>) -> AppResult<StoreListing> {
    svc.list().await
}

/// `store_install({id, repoUrl?, approvedPermissions})` -> `{id, version, verified, restartRequired}`
#[tauri::command]
pub async fn store_install(
    svc: Svc<'_>,
    id: String,
    repo_url: Option<String>,
    approved_permissions: agmusic_plugin_api::PluginPermissions,
) -> AppResult<InstallResult> {
    svc.install(&id, repo_url.as_deref(), &approved_permissions).await
}

/// `store_uninstall({id})` -> `null`
#[tauri::command]
pub async fn store_uninstall(svc: Svc<'_>, id: String) -> AppResult<()> {
    svc.uninstall(&id).await
}

/// `store_check_updates({apply?})` -> `UpdateInfo[]`
/// (`{id, fromVersion, toVersion, status: "applied"|"needs_approval"|"available", addedPermissions[]}`)
#[tauri::command]
pub async fn store_check_updates(svc: Svc<'_>, apply: Option<bool>) -> AppResult<Vec<UpdateInfo>> {
    svc.check_updates(apply.unwrap_or(false)).await
}

/// `store_update({id, approvePermissions?})` -> `InstallResult`
#[tauri::command]
pub async fn store_update(
    svc: Svc<'_>,
    id: String,
    approve_permissions: Option<bool>,
) -> AppResult<InstallResult> {
    svc.update(&id, approve_permissions.unwrap_or(false)).await
}

/// `store_set_auto_update({id, enabled})` -> `null`
#[tauri::command]
pub fn store_set_auto_update(svc: Svc<'_>, id: String, enabled: bool) -> AppResult<()> {
    svc.set_auto_update(&id, enabled)
}

/// `store_add_repo({url})` -> `null` (https index.json URL; shown as unverified)
#[tauri::command]
pub fn store_add_repo(svc: Svc<'_>, url: String) -> AppResult<()> {
    svc.add_repo(&url)
}

/// `store_remove_repo({url})` -> `null`
#[tauri::command]
pub fn store_remove_repo(svc: Svc<'_>, url: String) -> AppResult<()> {
    svc.remove_repo(&url)
}

/// `store_rollback({id})` -> `InstallResult` (swaps live and previous version)
#[tauri::command]
pub async fn store_rollback(svc: Svc<'_>, id: String) -> AppResult<InstallResult> {
    svc.rollback(&id).await
}

