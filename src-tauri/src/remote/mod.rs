//! LAN remote control: lets a paired phone drive playback and edit the queue over a WebSocket.
//!
//! # Security model (v1)
//! * Off by default. The server binds `0.0.0.0` only while enabled and is torn down on disable.
//! * Transport is plain `ws://` / `http://` on the local network; confidentiality relies on
//!   the LAN being trusted. Authentication uses a per-device random 256-bit token obtained
//!   by redeeming a single-use, 2-minute pairing code (shown on the desktop). TLS with
//!   certificate pinning is planned for v1.1.
//! * Tokens are stored hashed (SHA-256), compared in constant time, never logged, and
//!   revocable (revocation also drops live sockets).
//! * `/pair` is rate limited per IP with a global lockout; WebSocket messages are capped at
//!   4 KiB, idle sockets are dropped, and browser origins other than the Tauri app are refused.
//! * The setting is device-local (`remote_enabled`, `remote_port`), not cloud-synced.

pub mod auth;
pub mod art;
pub mod dispatcher;
pub mod library;
pub mod protocol;
pub mod server;

use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;

use serde::Serialize;
use tokio::sync::{broadcast, Mutex};

use crate::audio::PlaybackController;
use crate::core::{Database, RemoteDevice};
use crate::error::{AppError, AppResult};

use auth::AuthService;
use server::{bind_with_fallback, start_server, RunningServer};

pub const SETTING_ENABLED: &str = "remote_enabled";
pub const SETTING_PORT: &str = "remote_port";
pub const DEFAULT_PORT: u16 = 47821;

/// Notifications for the desktop UI (toast on new device, refresh device list).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RemoteEvent {
    DevicePaired { id: String, name: String },
    DeviceConnected { id: String, name: String },
}

pub type EventSink = Arc<dyn Fn(RemoteEvent) + Send + Sync>;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: Option<u16>,
    pub addresses: Vec<String>,
    pub server_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    pub code: String,
    pub expires_in_secs: u64,
    pub port: u16,
    pub addresses: Vec<String>,
    pub server_name: String,
    /// JSON string suitable for encoding in a QR code.
    pub payload: String,
}

pub struct RemoteService {
    db: Arc<Database>,
    controller: Arc<PlaybackController>,
    auth: Arc<AuthService>,
    server_name: String,
    revoked_tx: broadcast::Sender<String>,
    events: Option<EventSink>,
    running: Mutex<Option<RunningServer>>,
}

fn detect_server_name() -> String {
    for var in ["HOSTNAME", "COMPUTERNAME"] {
        if let Ok(v) = std::env::var(var) {
            let v = v.trim().to_string();
            if !v.is_empty() {
                return v;
            }
        }
    }
    std::fs::read_to_string("/etc/hostname")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Vesper".to_string())
}

/// Private IPv4 addresses of this machine, for the pairing QR.
pub fn lan_addresses() -> Vec<String> {
    let mut out: Vec<String> = local_ip_address::list_afinet_netifas()
        .map(|list| {
            list.into_iter()
                .filter_map(|(_, ip)| match ip {
                    IpAddr::V4(v4) if is_lan_v4(v4) => Some(v4.to_string()),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out.dedup();
    out
}

fn is_lan_v4(ip: Ipv4Addr) -> bool {
    ip.is_private() && !ip.is_loopback() && !ip.is_link_local()
}

impl RemoteService {
    pub fn new(
        db: Arc<Database>,
        controller: Arc<PlaybackController>,
        events: Option<EventSink>,
    ) -> Self {
        Self {
            auth: Arc::new(AuthService::new(Arc::clone(&db))),
            db,
            controller,
            server_name: detect_server_name(),
            revoked_tx: broadcast::channel(16).0,
            events,
            running: Mutex::new(None),
        }
    }

    pub fn auth(&self) -> &Arc<AuthService> {
        &self.auth
    }

    pub fn is_enabled_setting(&self) -> bool {
        self.db.get_setting(SETTING_ENABLED).ok().flatten().as_deref() == Some("true")
    }

    fn preferred_port(&self) -> u16 {
        self.db
            .get_setting(SETTING_PORT)
            .ok()
            .flatten()
            .and_then(|s| s.trim().parse::<u16>().ok())
            .filter(|p| *p >= 1024)
            .unwrap_or(DEFAULT_PORT)
    }

    /// Starts the server (idempotent). Does not change the persisted setting.
    pub async fn start(&self) -> AppResult<RemoteStatus> {
        {
            let mut guard = self.running.lock().await;
            if guard.is_none() {
                let listener = bind_with_fallback(IpAddr::V4(Ipv4Addr::UNSPECIFIED), self.preferred_port())
                    .await
                    .map_err(|e| AppError::InvalidInput(format!("could not bind remote control port: {e}")))?;
                let running = start_server(
                    Arc::clone(&self.controller),
                    Arc::clone(&self.auth),
                    self.server_name.clone(),
                    self.revoked_tx.clone(),
                    self.events.clone(),
                    listener,
                )
                .map_err(|e| AppError::InvalidInput(format!("could not start remote control: {e}")))?;
                *guard = Some(running);
            }
        }
        Ok(self.status().await)
    }

    pub async fn stop(&self) {
        let running = self.running.lock().await.take();
        self.auth.clear_pairing();
        if let Some(r) = running {
            r.stop().await;
        }
    }

    /// Enables/disables remote control, persisting the (device-local) setting.
    pub async fn set_enabled(&self, enabled: bool) -> AppResult<RemoteStatus> {
        if enabled {
            let status = self.start().await?;
            self.db.set_setting(SETTING_ENABLED, "true")?;
            Ok(status)
        } else {
            self.db.set_setting(SETTING_ENABLED, "false")?;
            self.stop().await;
            Ok(self.status().await)
        }
    }

    pub async fn status(&self) -> RemoteStatus {
        let port = self.running.lock().await.as_ref().map(|r| r.addr.port());
        RemoteStatus {
            enabled: self.is_enabled_setting(),
            running: port.is_some(),
            port,
            addresses: if port.is_some() { lan_addresses() } else { Vec::new() },
            server_name: self.server_name.clone(),
        }
    }

    /// Creates a single-use pairing code. The server must be running.
    pub async fn pair_code(&self) -> AppResult<PairingInfo> {
        let port = self
            .running
            .lock()
            .await
            .as_ref()
            .map(|r| r.addr.port())
            .ok_or_else(|| AppError::InvalidInput("remote control is not enabled".into()))?;
        let code = self.auth.create_pairing();
        let addresses = lan_addresses();
        let payload = serde_json::json!({
            "v": protocol::PROTOCOL_VERSION,
            "name": self.server_name,
            "port": port,
            "addresses": addresses,
            "code": code.code,
        })
        .to_string();
        Ok(PairingInfo {
            code: code.code,
            expires_in_secs: code.expires_in_secs,
            port,
            addresses,
            server_name: self.server_name.clone(),
            payload,
        })
    }

    pub fn list_devices(&self) -> AppResult<Vec<RemoteDevice>> {
        self.auth.list_devices()
    }

    /// Revokes a device and drops any live connection it has.
    pub fn revoke(&self, id: &str) -> AppResult<bool> {
        let removed = self.auth.revoke(id)?;
        if removed {
            let _ = self.revoked_tx.send(id.to_string());
        }
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lan_address_filter() {
        assert!(is_lan_v4(Ipv4Addr::new(192, 168, 1, 5)));
        assert!(is_lan_v4(Ipv4Addr::new(10, 0, 0, 2)));
        assert!(is_lan_v4(Ipv4Addr::new(172, 16, 0, 2)));
        assert!(!is_lan_v4(Ipv4Addr::new(127, 0, 0, 1)));
        assert!(!is_lan_v4(Ipv4Addr::new(169, 254, 1, 1)));
        assert!(!is_lan_v4(Ipv4Addr::new(8, 8, 8, 8)));
    }
}
