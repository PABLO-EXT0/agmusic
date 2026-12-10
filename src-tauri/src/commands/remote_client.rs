//! Phone-side storage of device tokens for paired desktops.
//!
//! The generic secret commands are write-only by design (the frontend cannot read the
//! YouTube cookie or sync token back). The phone client must read its own remote-control
//! tokens to open a WebSocket, so these commands expose ONLY keys under a fixed prefix.

use tauri::State;

use crate::error::{AppError, AppResult};
use crate::AppState;

const PREFIX: &str = "remote_host_token:";

fn key_for(host_id: &str) -> AppResult<String> {
    let ok = !host_id.is_empty()
        && host_id.len() <= 128
        && host_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !ok {
        return Err(AppError::InvalidInput("invalid host id".into()));
    }
    Ok(format!("{PREFIX}{host_id}"))
}

/// Stores the device token issued by a desktop for `host_id`.
#[tauri::command]
pub fn remote_client_store_token(
    state: State<'_, AppState>,
    host_id: String,
    token: String,
) -> AppResult<()> {
    state.secrets.set_secret(&key_for(&host_id)?, &token)
}

/// Reads the device token for `host_id`, if any.
#[tauri::command]
pub fn remote_client_get_token(
    state: State<'_, AppState>,
    host_id: String,
) -> AppResult<Option<String>> {
    state.secrets.get_secret(&key_for(&host_id)?)
}

/// Deletes the device token for `host_id`.
#[tauri::command]
pub fn remote_client_delete_token(state: State<'_, AppState>, host_id: String) -> AppResult<()> {
    state.secrets.delete_secret(&key_for(&host_id)?)
}

#[cfg(test)]
mod tests {
    use super::key_for;

    #[test]
    fn host_ids_are_validated_and_prefixed() {
        assert_eq!(key_for("abc-1_X").unwrap(), "remote_host_token:abc-1_X");
        assert!(key_for("").is_err());
        assert!(key_for("a:b").is_err());
        assert!(key_for("../x").is_err());
    }
}
