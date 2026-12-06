use tauri::State;

use crate::error::AppResult;
use crate::AppState;

/// Reads a persisted application setting by key.
#[tauri::command]
pub fn get_setting(state: State<'_, AppState>, key: String) -> AppResult<Option<String>> {
    state.db.get_setting(&key)
}

/// Persists an application setting key/value pair.
#[tauri::command]
pub fn set_setting(state: State<'_, AppState>, key: String, value: String) -> AppResult<()> {
    state.db.set_setting(&key, &value)
}

/// Stores a sensitive secret (such as an OAuth token) in the OS secret store.
#[tauri::command]
pub fn store_secret(state: State<'_, AppState>, key: String, value: String) -> AppResult<()> {
    state.secrets.set_secret(&key, &value)
}

/// Returns whether a secret exists for `key` without exposing its value to the frontend.
#[tauri::command]
pub fn has_secret(state: State<'_, AppState>, key: String) -> AppResult<bool> {
    state.secrets.has_secret(&key)
}

/// Removes a stored secret for `key`.
#[tauri::command]
pub fn delete_secret(state: State<'_, AppState>, key: String) -> AppResult<()> {
    state.secrets.delete_secret(&key)
}
