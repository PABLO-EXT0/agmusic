//! OAuth 2.0 Authorization Code + PKCE sign-in for plugins that declare an `oauth` config.
//!
//! Public client flow (RFC 6749 section 4.1 with RFC 7636 PKCE, RFC 8252 loopback redirect):
//! no client secret is ever used. Tokens are stored only in the [`SecretStore`], under
//! `oauth:<plugin id>:*` keys that plugin scripts cannot read directly; plugins obtain a fresh
//! access token through `host.oauth.getAccessToken()`. Tokens and codes are never logged.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use agmusic_plugin_api::OAuthConfig;
use base64::Engine;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::core::{Database, SecretStore};

pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
const CALLBACK_PATH: &str = "/callback";
const MAX_REQUEST_BYTES: usize = 8 * 1024;
const REFRESH_MARGIN_SECS: i64 = 60;
/// Fallback redirect port used only when no loopback listener could be bound (manual paste).
const MANUAL_FALLBACK_PORT: u16 = 8888;

// ---------- pure helpers (unit tested) ----------

/// 43 base64url chars from 32 bytes of OS randomness (256 bits); RFC 7636's minimum length.
pub fn new_verifier() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

pub fn new_state() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

pub fn pkce_challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub fn build_authorize_url(
    cfg: &OAuthConfig,
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
) -> Result<String, String> {
    let mut url = url::Url::parse(&cfg.authorize_url).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("response_type", "code")
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("state", state)
        .append_pair("scope", &cfg.scopes.join(" "))
        .append_pair("code_challenge_method", "S256")
        .append_pair("code_challenge", challenge);
    Ok(url.to_string())
}

/// Extracts the authorization code from a redirect (a full URL, or a request target such as
/// `/callback?code=..&state=..`), verifying the `state` value.
pub fn parse_redirect(input: &str, expected_state: &str) -> Result<String, String> {
    let input = input.trim();
    let parsed = if input.starts_with('/') {
        url::Url::parse(&format!("http://127.0.0.1{input}"))
    } else {
        url::Url::parse(input)
    }
    .map_err(|_| "that is not a valid redirect URL".to_string())?;
    let mut code = None;
    let mut state = None;
    let mut error = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            "error" => error = Some(v.into_owned()),
            _ => {}
        }
    }
    // State is checked first so an attacker-supplied error/code can never be acted on.
    let state_ok = state.as_deref().is_some_and(|s| constant_time_eq(s, expected_state));
    if !state_ok {
        return Err("sign-in response did not match this request (state mismatch)".into());
    }
    if let Some(e) = error {
        return Err(format!("authorization was denied: {}", e.chars().take(64).collect::<String>()));
    }
    code.filter(|c| !c.is_empty()).ok_or_else(|| "redirect contained no authorization code".into())
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Request target of an HTTP/1.x GET request line, plus the `Host` header if present.
fn parse_http_request(raw: &str) -> Option<(String, Option<String>)> {
    let mut lines = raw.split("\r\n");
    let mut first = lines.next()?.split(' ');
    if first.next()? != "GET" {
        return None;
    }
    let target = first.next()?.to_string();
    let host = lines
        .filter_map(|l| l.split_once(':'))
        .find(|(k, _)| k.trim().eq_ignore_ascii_case("host"))
        .map(|(_, v)| v.trim().to_string());
    Some((target, host))
}

const PAGE_OK: &str = "<!doctype html><meta charset=utf-8><title>Vesper</title><body style=\"font-family:sans-serif;text-align:center;margin-top:20vh\"><h2>Signed in</h2><p>You can close this tab and return to Vesper.</p></body>";
const PAGE_ERR: &str = "<!doctype html><meta charset=utf-8><title>Vesper</title><body style=\"font-family:sans-serif;text-align:center;margin-top:20vh\"><h2>Sign-in failed</h2><p>Return to Vesper and try again.</p></body>";

async fn respond(stream: &mut tokio::net::TcpStream, status: &str, body: &str) {
    let msg = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(msg.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Accepts exactly one connection on `listener`, returns its request target, and closes the
/// listener. The `Host` header must be the loopback address (anti DNS-rebinding).
async fn receive_one_request(listener: TcpListener, timeout: Duration) -> Result<String, String> {
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (mut stream, _) = tokio::time::timeout(timeout, listener.accept())
        .await
        .map_err(|_| "sign-in timed out".to_string())?
        .map_err(|e| e.to_string())?;
    drop(listener); // no further connections are accepted
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    let read = async {
        while buf.len() < MAX_REQUEST_BYTES && !buf.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = stream.read(&mut chunk).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
        }
        Ok::<(), String>(())
    };
    tokio::time::timeout(Duration::from_secs(10), read)
        .await
        .map_err(|_| "redirect request timed out".to_string())??;
    let parsed = parse_http_request(&String::from_utf8_lossy(&buf));
    let ok = parsed.as_ref().is_some_and(|(t, h)| {
        t.starts_with(&format!("{CALLBACK_PATH}?"))
            && h.as_deref() == Some(format!("127.0.0.1:{port}").as_str())
    });
    if !ok {
        respond(&mut stream, "400 Bad Request", PAGE_ERR).await;
        return Err("received an unexpected request on the sign-in port".into());
    }
    let target = parsed.map(|(t, _)| t).unwrap_or_default();
    respond(&mut stream, "200 OK", PAGE_OK).await;
    Ok(target)
}

// ---------- manager ----------

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OAuthStatus {
    pub signed_in: bool,
    pub pending: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthBegin {
    pub auth_url: String,
    pub redirect_uri: String,
    /// True when the host is listening for the redirect itself; false means the user must paste
    /// the final address-bar URL (see `submit`).
    pub loopback: bool,
}

struct Pending {
    state: String,
    verifier: String,
    redirect_uri: String,
    started: Instant,
    task: Option<tokio::task::JoinHandle<()>>,
}

pub struct OAuthManager {
    db: Arc<Database>,
    secrets: Arc<dyn SecretStore>,
    http: reqwest::Client,
    /// Refuse private/loopback IP-literal token URLs (the DNS filter covers hostnames).
    block_private: bool,
    configs: RwLock<HashMap<String, OAuthConfig>>,
    pending: Mutex<HashMap<String, Pending>>,
    last_error: Mutex<HashMap<String, String>>,
    refresh_lock: tokio::sync::Mutex<()>,
}

impl OAuthManager {
    pub fn new(db: Arc<Database>, secrets: Arc<dyn SecretStore>) -> Result<Self, String> {
        // Same public-only DNS filter as the plugin sandbox (blocks private/loopback results).
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .dns_resolver(Arc::new(crate::plugins::js::PublicOnlyResolver))
            .user_agent(concat!("Vesper/", env!("CARGO_PKG_VERSION"), " oauth"))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self::with_client(db, secrets, http, true))
    }

    /// Test hook: lets tests talk to loopback mock servers.
    #[cfg(test)]
    fn new_unfiltered(db: Arc<Database>, secrets: Arc<dyn SecretStore>) -> Self {
        Self::with_client(db, secrets, reqwest::Client::new(), false)
    }

    fn with_client(db: Arc<Database>, secrets: Arc<dyn SecretStore>, http: reqwest::Client, block_private: bool) -> Self {
        Self {
            block_private,
            db,
            secrets,
            http,
            configs: RwLock::new(HashMap::new()),
            pending: Mutex::new(HashMap::new()),
            last_error: Mutex::new(HashMap::new()),
            refresh_lock: tokio::sync::Mutex::new(()),
        }
    }

    pub fn register(&self, plugin_id: &str, config: OAuthConfig) {
        if let Ok(mut g) = self.configs.write() {
            g.insert(plugin_id.to_string(), config);
        }
    }

    fn config(&self, plugin_id: &str) -> Result<OAuthConfig, String> {
        self.configs
            .read()
            .ok()
            .and_then(|g| g.get(plugin_id).cloned())
            .ok_or_else(|| "this plugin does not use OAuth sign-in".to_string())
    }

    fn key(plugin_id: &str, name: &str) -> String {
        // Plugin ids cannot contain ':'.
        format!("oauth:{plugin_id}:{name}")
    }

    fn setting(&self, plugin_id: &str, key: &str) -> Option<String> {
        self.db.get_setting(&format!("plugin:{plugin_id}:{key}")).ok().flatten()
    }

    fn client_id(&self, plugin_id: &str, cfg: &OAuthConfig) -> Result<String, String> {
        self.setting(plugin_id, &cfg.client_id_setting)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "set the OAuth client ID in the plugin settings first".to_string())
    }

    pub fn status(&self, plugin_id: &str) -> OAuthStatus {
        let pending = self
            .pending
            .lock()
            .map(|g| g.get(plugin_id).is_some_and(|p| p.started.elapsed() < SIGN_IN_TIMEOUT))
            .unwrap_or(false);
        OAuthStatus {
            signed_in: self.secrets.has_secret(&Self::key(plugin_id, "refresh_token")).unwrap_or(false)
                || self.secrets.has_secret(&Self::key(plugin_id, "access_token")).unwrap_or(false),
            pending,
            error: self.last_error.lock().ok().and_then(|g| g.get(plugin_id).cloned()),
        }
    }

    pub fn sign_out(&self, plugin_id: &str) {
        self.cancel_pending(plugin_id);
        for n in ["access_token", "refresh_token", "expires_at", "token_host"] {
            let _ = self.secrets.delete_secret(&Self::key(plugin_id, n));
        }
        if let Ok(mut g) = self.last_error.lock() {
            g.remove(plugin_id);
        }
    }

    fn cancel_pending(&self, plugin_id: &str) {
        if let Some(p) = self.pending.lock().ok().and_then(|mut g| g.remove(plugin_id)) {
            if let Some(t) = p.task {
                t.abort();
            }
        }
    }

    fn set_error(&self, plugin_id: &str, msg: Option<String>) {
        if let Ok(mut g) = self.last_error.lock() {
            match msg {
                Some(m) => g.insert(plugin_id.to_string(), m),
                None => g.remove(plugin_id),
            };
        }
    }

    /// Starts a sign-in. Binds a loopback listener on 127.0.0.1 (ephemeral port unless the
    /// plugin has a `redirectPort` setting) and returns the authorize URL to open in the system
    /// browser. If no listener can be bound, `loopback` is false and the caller must collect
    /// the redirect URL from the user and pass it to [`Self::submit`].
    pub async fn begin(self: &Arc<Self>, plugin_id: &str) -> Result<OAuthBegin, String> {
        let cfg = self.config(plugin_id)?;
        let client_id = self.client_id(plugin_id, &cfg)?;
        self.cancel_pending(plugin_id);
        self.set_error(plugin_id, None);

        let fixed_port = self
            .setting(plugin_id, "redirectPort")
            .and_then(|p| p.trim().parse::<u16>().ok())
            .filter(|p| *p >= 1024)
            .unwrap_or(0);
        let listener = TcpListener::bind(("127.0.0.1", fixed_port)).await.ok();
        let (port, loopback) = match &listener {
            Some(l) => (l.local_addr().map_err(|e| e.to_string())?.port(), true),
            None => (if fixed_port != 0 { fixed_port } else { MANUAL_FALLBACK_PORT }, false),
        };
        let redirect_uri = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");
        let (state, verifier) = (new_state(), new_verifier());
        let auth_url =
            build_authorize_url(&cfg, &client_id, &redirect_uri, &state, &pkce_challenge(&verifier))?;

        let task = listener.map(|l| {
            let me = Arc::clone(self);
            let id = plugin_id.to_string();
            tokio::spawn(async move {
                let result = match receive_one_request(l, SIGN_IN_TIMEOUT).await {
                    Ok(target) => me.complete(&id, &target).await,
                    Err(e) => Err(e),
                };
                if let Err(e) = result {
                    me.cancel_pending_keep_task(&id);
                    me.set_error(&id, Some(e));
                }
            })
        });
        self.pending.lock().map_err(|_| "lock poisoned".to_string())?.insert(
            plugin_id.to_string(),
            Pending { state, verifier, redirect_uri: redirect_uri.clone(), started: Instant::now(), task },
        );
        Ok(OAuthBegin { auth_url, redirect_uri, loopback })
    }

    fn cancel_pending_keep_task(&self, plugin_id: &str) {
        if let Ok(mut g) = self.pending.lock() {
            g.remove(plugin_id);
        }
    }

    /// Manual fallback: finishes a sign-in from the redirect URL the user pasted.
    pub async fn submit(&self, plugin_id: &str, pasted: &str) -> Result<(), String> {
        // Stop the loopback listener (if any) so only this paste can complete the sign-in.
        let task = self
            .pending
            .lock()
            .ok()
            .and_then(|mut g| g.get_mut(plugin_id).and_then(|p| p.task.take()));
        if let Some(t) = task {
            t.abort();
        }
        let r = self.complete(plugin_id, pasted).await;
        if let Err(e) = &r {
            self.set_error(plugin_id, Some(e.clone()));
        }
        r
    }

    async fn complete(&self, plugin_id: &str, redirect: &str) -> Result<(), String> {
        let cfg = self.config(plugin_id)?;
        let client_id = self.client_id(plugin_id, &cfg)?;
        let (state, verifier, redirect_uri) = {
            let g = self.pending.lock().map_err(|_| "lock poisoned".to_string())?;
            let p = g.get(plugin_id).ok_or("no sign-in is in progress")?;
            if p.started.elapsed() >= SIGN_IN_TIMEOUT {
                return Err("sign-in timed out".into());
            }
            (p.state.clone(), p.verifier.clone(), p.redirect_uri.clone())
        };
        // A bad redirect leaves the sign-in pending so the user can retry the paste.
        let code = parse_redirect(redirect, &state)?;
        {
            let mut pending = self.pending.lock().map_err(|_| "lock poisoned".to_string())?;
            if pending.get(plugin_id).map(|p| p.state.as_str()) != Some(state.as_str()) {
                return Err("sign-in was superseded".into());
            }
            // One-shot: the code and verifier are consumed whatever the outcome.
            pending.remove(plugin_id);
        }
        let form = [
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("redirect_uri", redirect_uri.as_str()),
            ("client_id", client_id.as_str()),
            ("code_verifier", verifier.as_str()),
        ];
        let tokens = self.token_request(&cfg, &form).await?;
        self.store_tokens(plugin_id, tokens, None)?;
        self.set_error(plugin_id, None);
        Ok(())
    }

    async fn token_request(&self, cfg: &OAuthConfig, form: &[(&str, &str)]) -> Result<TokenResponse, String> {
        // IP literals bypass the DNS resolver, so check them here too.
        if let Some(u) = self.block_private.then(|| url::Url::parse(&cfg.token_url).ok()).flatten() {
            let blocked = match u.host() {
                Some(url::Host::Ipv4(ip)) => crate::plugins::js::sandbox::is_blocked_ip(&ip.into()),
                Some(url::Host::Ipv6(ip)) => crate::plugins::js::sandbox::is_blocked_ip(&ip.into()),
                _ => false,
            };
            if blocked {
                return Err("token endpoint must not be a private address".into());
            }
        }
        let resp = self
            .http
            .post(&cfg.token_url)
            .header("Accept", "application/json")
            .form(form)
            .send()
            .await
            .map_err(|_| "could not reach the token endpoint".to_string())?;
        let status = resp.status();
        let body = resp.text().await.map_err(|_| "could not read the token response".to_string())?;
        if !status.is_success() {
            let code = serde_json::from_str::<serde_json::Value>(&body)
                .ok()
                .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(|s| s.chars().take(64).collect::<String>()));
            return Err(match code {
                Some(c) => format!("token endpoint rejected the request ({c})"),
                None => format!("token endpoint returned HTTP {}", status.as_u16()),
            });
        }
        serde_json::from_str::<TokenResponse>(&body)
            .ok()
            .filter(|t| !t.access_token.is_empty())
            .ok_or_else(|| "token endpoint returned an unexpected response".to_string())
    }

    /// Host (with port) of the configured token endpoint; stored tokens are bound to it.
    fn token_host(cfg: &OAuthConfig) -> Result<String, String> {
        let u = url::Url::parse(&cfg.token_url).map_err(|e| e.to_string())?;
        let host = u.host_str().ok_or("token URL has no host")?.to_ascii_lowercase();
        Ok(match u.port() {
            Some(p) => format!("{host}:{p}"),
            None => host,
        })
    }

    fn store_tokens(&self, plugin_id: &str, t: TokenResponse, old_refresh: Option<String>) -> Result<(), String> {
        let host = Self::token_host(&self.config(plugin_id)?)?;
        self.secrets.set_secret(&Self::key(plugin_id, "token_host"), &host).map_err(|e| e.to_string())?;
        let expires_at = chrono::Utc::now().timestamp() + t.expires_in.unwrap_or(3600).clamp(60, 86_400);
        let set = |n: &str, v: &str| self.secrets.set_secret(&Self::key(plugin_id, n), v).map_err(|e| e.to_string());
        set("access_token", &t.access_token)?;
        set("expires_at", &expires_at.to_string())?;
        // Providers may omit a new refresh token on refresh; keep the old one then.
        if let Some(r) = t.refresh_token.filter(|r| !r.is_empty()).or(old_refresh) {
            set("refresh_token", &r)?;
        }
        Ok(())
    }

    /// Returns a valid access token, refreshing it when it expires within a minute.
    /// `Ok(None)` means the user is not signed in.
    pub async fn access_token(&self, plugin_id: &str) -> Result<Option<String>, String> {
        let get = |n: &str| self.secrets.get_secret(&Self::key(plugin_id, n)).map_err(|e| e.to_string());
        let fresh = |me: &Self| -> Result<Option<String>, String> {
            let exp = me
                .secrets
                .get_secret(&Self::key(plugin_id, "expires_at"))
                .map_err(|e| e.to_string())?
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or(0);
            if exp - REFRESH_MARGIN_SECS > chrono::Utc::now().timestamp() {
                me.secrets.get_secret(&Self::key(plugin_id, "access_token")).map_err(|e| e.to_string())
            } else {
                Ok(None)
            }
        };
        // Tokens are bound to the token endpoint host they were issued by. If an update moved
        // the endpoint, never send the stored refresh token to the new host: require sign-in.
        let cfg = self.config(plugin_id)?;
        let bound = get("token_host")?;
        if bound.as_deref() != Some(Self::token_host(&cfg)?.as_str()) && self.status(plugin_id).signed_in {
            self.sign_out(plugin_id);
            return Ok(None);
        }
        if let Some(t) = fresh(self)? {
            return Ok(Some(t));
        }
        let _guard = self.refresh_lock.lock().await;
        if let Some(t) = fresh(self)? {
            return Ok(Some(t)); // refreshed by a concurrent call
        }
        let Some(refresh) = get("refresh_token")? else {
            return Ok(None);
        };
        let client_id = self.client_id(plugin_id, &cfg)?;
        let form = [
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh.as_str()),
            ("client_id", client_id.as_str()),
        ];
        match self.token_request(&cfg, &form).await {
            Ok(t) => {
                let access = t.access_token.clone();
                self.store_tokens(plugin_id, t, Some(refresh))?;
                Ok(Some(access))
            }
            Err(e) => {
                if e.contains("invalid_grant") {
                    self.sign_out(plugin_id);
                    return Err("sign-in expired; please sign in again".into());
                }
                Err(e)
            }
        }
    }
}

#[derive(Debug, serde::Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
}

#[cfg(test)]
mod tests;
