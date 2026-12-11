use std::sync::Arc;
use std::time::Duration;

use crate::core::{Database, SecretStore};

use super::sandbox::{FetchRequest, FetchResponse, HostBackend, MAX_FETCH_BODY_BYTES};

/// Production [`HostBackend`]: reqwest for HTTP, the app secret store, and SQLite settings.
pub struct AppHostBackend {
    db: Arc<Database>,
    secrets: Option<Arc<dyn SecretStore>>,
    http: reqwest::Client,
    rt: tokio::runtime::Handle,
}

impl AppHostBackend {
    /// Must be created from within a tokio runtime context (or pass its handle).
    pub fn new(
        db: Arc<Database>,
        secrets: Option<Arc<dyn SecretStore>>,
        rt: tokio::runtime::Handle,
    ) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            // Redirects would bypass the per-host allowlist.
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("Vesper/", env!("CARGO_PKG_VERSION"), " plugin"))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self { db, secrets, http, rt })
    }

    fn secret_key(plugin_id: &str, key: &str) -> String {
        format!("plugin:{plugin_id}:{key}")
    }
}

impl HostBackend for AppHostBackend {
    fn fetch(&self, req: FetchRequest) -> Result<FetchResponse, String> {
        let method = reqwest::Method::from_bytes(req.method.to_ascii_uppercase().as_bytes())
            .map_err(|_| "invalid http method".to_string())?;
        let mut builder = self.http.request(method, &req.url);
        for (k, v) in &req.headers {
            builder = builder.header(k.as_str(), v.as_str());
        }
        if let Some(body) = req.body {
            builder = builder.body(body);
        }
        // Called from a spawn_blocking thread, so blocking on the runtime is safe.
        self.rt.block_on(async move {
            let resp = builder.send().await.map_err(|e| format!("network error: {e}"))?;
            let status = resp.status().as_u16();
            let bytes = resp.bytes().await.map_err(|e| format!("network error: {e}"))?;
            if bytes.len() > MAX_FETCH_BODY_BYTES {
                return Err("response too large".to_string());
            }
            Ok(FetchResponse { status, body: String::from_utf8_lossy(&bytes).into_owned() })
        })
    }

    fn get_secret(&self, plugin_id: &str, key: &str) -> Result<Option<String>, String> {
        match &self.secrets {
            Some(s) => s.get_secret(&Self::secret_key(plugin_id, key)).map_err(|e| e.to_string()),
            None => Ok(None),
        }
    }

    fn set_secret(&self, plugin_id: &str, key: &str, value: &str) -> Result<(), String> {
        match &self.secrets {
            Some(s) => s.set_secret(&Self::secret_key(plugin_id, key), value).map_err(|e| e.to_string()),
            None => Err("no secret store available".into()),
        }
    }

    fn get_setting(&self, plugin_id: &str, key: &str) -> Option<String> {
        self.db.get_setting(&format!("plugin.{plugin_id}.{key}")).ok().flatten()
    }
}
