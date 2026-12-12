use std::sync::Arc;
use std::time::Duration;

use crate::core::{Database, SecretStore};
use crate::plugins::oauth::OAuthManager;

use super::sandbox::{
    is_blocked_ip, FetchRequest, FetchResponse, HostBackend, MAX_FETCH_BODY_BYTES,
};

/// DNS resolver that drops private / loopback / link-local results, so an allowlisted public
/// hostname cannot be pointed at internal services (DNS rebinding / SSRF).
pub(crate) struct PublicOnlyResolver;

impl reqwest::dns::Resolve for PublicOnlyResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .filter(|a| !is_blocked_ip(&a.ip()))
                .collect();
            if addrs.is_empty() {
                let e: Box<dyn std::error::Error + Send + Sync> =
                    "host resolves only to non-public addresses".into();
                return Err(e);
            }
            let it: reqwest::dns::Addrs = Box::new(addrs.into_iter());
            Ok(it)
        })
    }
}

/// Production [`HostBackend`]: reqwest for HTTP, the app secret store, and SQLite settings.
pub struct AppHostBackend {
    db: Arc<Database>,
    secrets: Option<Arc<dyn SecretStore>>,
    http: reqwest::Client,
    rt: tokio::runtime::Handle,
    oauth: Option<Arc<OAuthManager>>,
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
            .dns_resolver(Arc::new(PublicOnlyResolver))
            .user_agent(concat!("Vesper/", env!("CARGO_PKG_VERSION"), " plugin"))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self { db, secrets, http, rt, oauth: None })
    }

    /// Enables `host.oauth.getAccessToken()` for plugins that declare an `oauth` config.
    pub fn with_oauth(mut self, oauth: Arc<OAuthManager>) -> Self {
        self.oauth = Some(oauth);
        self
    }

    fn secret_key(plugin_id: &str, key: &str) -> String {
        // Plugin ids cannot contain ':' (see `validate_id`), so the split is unambiguous.
        format!("plugin:{plugin_id}:{key}")
    }

    fn setting_key(plugin_id: &str, key: &str) -> String {
        format!("plugin:{plugin_id}:{key}")
    }
}

impl HostBackend for AppHostBackend {
    fn fetch(&self, req: FetchRequest) -> Result<FetchResponse, String> {
        let method = reqwest::Method::from_bytes(req.method.to_ascii_uppercase().as_bytes())
            .map_err(|_| "invalid http method".to_string())?;
        // IP literals bypass the DNS resolver, so check them here too.
        if let Ok(u) = url::Url::parse(&req.url) {
            match u.host() {
                Some(url::Host::Ipv4(ip)) if is_blocked_ip(&ip.into()) => {
                    return Err("requests to private addresses are not allowed".into())
                }
                Some(url::Host::Ipv6(ip)) if is_blocked_ip(&ip.into()) => {
                    return Err("requests to private addresses are not allowed".into())
                }
                _ => {}
            }
        }
        let remaining = req
            .deadline
            .map(|d| d.saturating_duration_since(std::time::Instant::now()))
            .unwrap_or(Duration::from_secs(15));
        if remaining.is_zero() {
            return Err("plugin call timed out".into());
        }
        let mut builder = self.http.request(method, &req.url).timeout(remaining);
        for (k, v) in &req.headers {
            builder = builder.header(k.as_str(), v.as_str());
        }
        if let Some(body) = req.body {
            builder = builder.body(body);
        }
        // Called from a spawn_blocking thread, so blocking on the runtime is safe.
        self.rt.block_on(async move {
            let work = async {
                let mut resp = builder.send().await.map_err(|e| format!("network error: {e}"))?;
                let status = resp.status().as_u16();
                if resp.content_length().is_some_and(|l| l > MAX_FETCH_BODY_BYTES as u64) {
                    return Err("response too large".to_string());
                }
                let mut bytes: Vec<u8> = Vec::new();
                while let Some(chunk) =
                    resp.chunk().await.map_err(|e| format!("network error: {e}"))?
                {
                    if bytes.len() + chunk.len() > MAX_FETCH_BODY_BYTES {
                        return Err("response too large".to_string());
                    }
                    bytes.extend_from_slice(&chunk);
                }
                Ok(FetchResponse { status, body: String::from_utf8_lossy(&bytes).into_owned() })
            };
            tokio::time::timeout(remaining, work)
                .await
                .map_err(|_| "plugin call timed out".to_string())?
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

    fn register_oauth(&self, plugin_id: &str, config: &agmusic_plugin_api::OAuthConfig) {
        if let Some(o) = &self.oauth {
            o.register(plugin_id, config.clone());
        }
    }

    fn oauth_access_token(&self, plugin_id: &str) -> Result<Option<String>, String> {
        match &self.oauth {
            // Called from a spawn_blocking thread, so blocking on the runtime is safe.
            Some(o) => self.rt.block_on(o.access_token(plugin_id)),
            None => Err("oauth is not available".into()),
        }
    }

    fn get_setting(&self, plugin_id: &str, key: &str) -> Option<String> {
        self.db.get_setting(&Self::setting_key(plugin_id, key)).ok().flatten()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setting_keys_do_not_collide() {
        // Ids may contain '.', which collided under the old `plugin.{id}.{key}` scheme.
        assert_ne!(
            AppHostBackend::setting_key("a", "b.c"),
            AppHostBackend::setting_key("a.b", "c")
        );
    }
}
