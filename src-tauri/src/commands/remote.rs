//! Tauri commands for LAN remote control. Desktop only; Android builds return an error.

#[cfg(not(target_os = "android"))]
mod imp {
    use tauri::State;

    use crate::core::RemoteDevice;
    use crate::error::AppResult;
    use crate::remote::{PairingInfo, RemoteStatus};
    use crate::AppState;

    #[tauri::command]
    pub async fn remote_set_enabled(state: State<'_, AppState>, enabled: bool) -> AppResult<RemoteStatus> {
        state.remote.set_enabled(enabled).await
    }

    #[tauri::command]
    pub async fn remote_status(state: State<'_, AppState>) -> AppResult<RemoteStatus> {
        Ok(state.remote.status().await)
    }

    #[tauri::command]
    pub async fn remote_create_pairing(state: State<'_, AppState>) -> AppResult<PairingInfo> {
        state.remote.pair_code().await
    }

    #[tauri::command]
    pub fn remote_list_devices(state: State<'_, AppState>) -> AppResult<Vec<RemoteDevice>> {
        state.remote.list_devices()
    }

    #[tauri::command]
    pub fn remote_revoke_device(state: State<'_, AppState>, id: String) -> AppResult<bool> {
        state.remote.revoke(&id)
    }
}

#[cfg(target_os = "android")]
mod imp {
    use crate::error::{AppError, AppResult};

    fn unsupported<T>() -> AppResult<T> {
        Err(AppError::InvalidInput(
            "remote control server is not available on Android".into(),
        ))
    }

    #[tauri::command]
    pub async fn remote_set_enabled(_enabled: bool) -> AppResult<()> {
        unsupported()
    }

    #[tauri::command]
    pub async fn remote_status() -> AppResult<()> {
        unsupported()
    }

    #[tauri::command]
    pub async fn remote_create_pairing() -> AppResult<()> {
        unsupported()
    }

    #[tauri::command]
    pub fn remote_list_devices() -> AppResult<()> {
        unsupported()
    }

    #[tauri::command]
    pub fn remote_revoke_device(_id: String) -> AppResult<()> {
        unsupported()
    }
}

pub use imp::*;
