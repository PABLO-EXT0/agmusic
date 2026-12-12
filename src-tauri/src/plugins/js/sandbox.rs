//! QuickJS sandbox: runs one plugin script with permission-gated host functions.
//!
//! A fresh runtime and context are created for every call. This keeps the engine `!Send` state
//! out of async code and means a misbehaving plugin cannot leak state between calls. The
//! sandbox has no ambient authority: the only capabilities are the functions installed by
//! [`install_host`], each of which checks the plugin's declared [`PluginPermissions`] first.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use agmusic_plugin_api::{PluginError, PluginPermissions};
use rquickjs::{Context, Ctx, Exception, Function, Runtime};
use serde::{Deserialize, Serialize};

pub const MEMORY_LIMIT_BYTES: usize = 32 * 1024 * 1024;
pub const STACK_LIMIT_BYTES: usize = 512 * 1024;
pub const CALL_TIMEOUT: Duration = Duration::from_secs(20);
pub const MAX_FETCH_BODY_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FetchRequest {
    pub url: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body: Option<String>,
    /// Deadline of the enclosing plugin call; set by the sandbox, never by the plugin.
    #[serde(skip)]
    pub deadline: Option<Instant>,
}

/// True for addresses a plugin must never reach: loopback, private, link-local, unspecified,
/// multicast, CGNAT, unique-local, and IPv4-mapped forms of those.
pub fn is_blocked_ip(ip: &std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || o[0] == 0
                || (o[0] == 100 && (o[1] & 0xc0) == 64)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_blocked_ip(&IpAddr::V4(v4));
            }
            let seg0 = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (seg0 & 0xfe00) == 0xfc00
                || (seg0 & 0xffc0) == 0xfe80
        }
    }
}

/// True when `host` is an IP literal or a localhost name; such hosts are never allowed.
pub fn is_forbidden_host(host: &str) -> bool {
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    let h = h.trim_start_matches('[').trim_end_matches(']');
    h == "localhost"
        || h.ends_with(".localhost")
        || h.parse::<std::net::IpAddr>().is_ok()
}

fn default_method() -> String {
    "GET".into()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FetchResponse {
    pub status: u16,
    pub body: String,
}

/// Services the host provides to plugins. Implementations are only reached after the sandbox
/// has verified the matching permission, but must still treat inputs as untrusted.
pub trait HostBackend: Send + Sync {
    /// Performs a blocking HTTP request. Must NOT follow redirects (the allowlist was only
    /// checked for the original host).
    fn fetch(&self, req: FetchRequest) -> Result<FetchResponse, String>;
    fn get_secret(&self, plugin_id: &str, key: &str) -> Result<Option<String>, String>;
    fn set_secret(&self, plugin_id: &str, key: &str, value: &str) -> Result<(), String>;
    fn get_setting(&self, plugin_id: &str, key: &str) -> Option<String>;
    /// Registers a plugin's declared OAuth configuration (called when the plugin is loaded).
    fn register_oauth(&self, _plugin_id: &str, _config: &agmusic_plugin_api::OAuthConfig) {}
    /// Returns a valid OAuth access token for the plugin, refreshing it when needed; `None` when
    /// the user has not signed in.
    fn oauth_access_token(&self, _plugin_id: &str) -> Result<Option<String>, String> {
        Err("oauth is not available".into())
    }
    fn log(&self, plugin_id: &str, message: &str) {
        tracing::info!(plugin = plugin_id, "{message}");
    }
}

const PRELUDE: &str = r#"
(function (g) {
  const n = g.__host;
  delete g.__host;
  const parse = (s) => JSON.parse(s);
  g.host = Object.freeze({
    log: (m) => n.log(String(m)),
    fetch: (url, opts) => {
      opts = opts || {};
      const headers = Object.entries(opts.headers || {}).map(([k, v]) => [String(k), String(v)]);
      return parse(n.fetch(JSON.stringify({
        url: String(url),
        method: opts.method ? String(opts.method) : 'GET',
        headers,
        body: opts.body == null ? null : String(opts.body),
      })));
    },
    getSetting: (k) => { const v = n.getSetting(String(k)); return v === undefined ? null : v; },
    secrets: Object.freeze({
      get: (k) => { const v = n.getSecret(String(k)); return v === undefined ? null : v; },
      set: (k, v) => n.setSecret(String(k), String(v)),
    }),
    oauth: Object.freeze({
      getAccessToken: () => { const v = n.oauthAccessToken(); return v === undefined ? null : v; },
    }),
    library: Object.freeze({ read: () => n.libraryRead(), write: () => n.libraryWrite() }),
    playback: Object.freeze({ control: () => n.playbackControl() }),
  });
})(globalThis);
"#;

fn deny<'js, T>(ctx: &Ctx<'js>, what: &str) -> rquickjs::Result<T> {
    Err(Exception::throw_message(
        ctx,
        &format!("permission denied: plugin has not declared {what}"),
    ))
}

fn install_host(
    ctx: &Ctx<'_>,
    deadline: Instant,
    plugin_id: &str,
    perms: &PluginPermissions,
    backend: &Arc<dyn HostBackend>,
) -> rquickjs::Result<()> {
    let obj = rquickjs::Object::new(ctx.clone())?;

    let (id, b) = (plugin_id.to_string(), backend.clone());
    obj.set(
        "log",
        Function::new(ctx.clone(), move |m: String| b.log(&id, &m.chars().take(2000).collect::<String>()))?,
    )?;

    let (p, b) = (perms.clone(), backend.clone());
    obj.set(
        "fetch",
        Function::new(ctx.clone(), move |ctx: Ctx<'_>, raw: String| -> rquickjs::Result<String> {
            let mut req: FetchRequest = serde_json::from_str(&raw)
                .map_err(|e| Exception::throw_message(&ctx, &format!("bad fetch request: {e}")))?;
            let url = url::Url::parse(&req.url)
                .map_err(|_| Exception::throw_message(&ctx, "invalid url"))?;
            if !matches!(url.scheme(), "http" | "https") {
                return Err(Exception::throw_message(&ctx, "only http(s) urls are allowed"));
            }
            let host = url.host_str().unwrap_or_default();
            if is_forbidden_host(host) {
                return Err(Exception::throw_message(
                    &ctx,
                    "requests to IP addresses and localhost are not allowed",
                ));
            }
            if !p.allows_host(host) {
                return deny(&ctx, &format!("network access to `{host}`"));
            }
            // The Host header must always match the URL the allowlist was checked against.
            req.headers.retain(|(k, _)| !k.trim().eq_ignore_ascii_case("host"));
            req.deadline = Some(deadline);
            let resp = b.fetch(req).map_err(|e| Exception::throw_message(&ctx, &e))?;
            serde_json::to_string(&resp).map_err(|e| Exception::throw_message(&ctx, &e.to_string()))
        })?,
    )?;

    let (id, b, p) = (plugin_id.to_string(), backend.clone(), perms.clone());
    obj.set(
        "getSecret",
        Function::new(ctx.clone(), move |ctx: Ctx<'_>, key: String| -> rquickjs::Result<Option<String>> {
            if !p.secrets {
                return deny(&ctx, "secrets");
            }
            b.get_secret(&id, &key).map_err(|e| Exception::throw_message(&ctx, &e))
        })?,
    )?;
    let (id, b, p) = (plugin_id.to_string(), backend.clone(), perms.clone());
    obj.set(
        "setSecret",
        Function::new(ctx.clone(), move |ctx: Ctx<'_>, key: String, value: String| -> rquickjs::Result<()> {
            if !p.secrets {
                return deny(&ctx, "secrets");
            }
            b.set_secret(&id, &key, &value).map_err(|e| Exception::throw_message(&ctx, &e))
        })?,
    )?;

    let (id, b, p) = (plugin_id.to_string(), backend.clone(), perms.clone());
    obj.set(
        "oauthAccessToken",
        Function::new(ctx.clone(), move |ctx: Ctx<'_>| -> rquickjs::Result<Option<String>> {
            if !p.secrets {
                return deny(&ctx, "secrets");
            }
            b.oauth_access_token(&id).map_err(|e| Exception::throw_message(&ctx, &e))
        })?,
    )?;

    let (id, b) = (plugin_id.to_string(), backend.clone());
    obj.set(
        "getSetting",
        Function::new(ctx.clone(), move |key: String| -> Option<String> { b.get_setting(&id, &key) })?,
    )?;

    // Library / playback access is permission-gated but not yet backed by host services in API v2.
    for (name, allowed, label) in [
        ("libraryRead", perms.library_read, "libraryRead"),
        ("libraryWrite", perms.library_write, "libraryWrite"),
        ("playbackControl", perms.playback_control, "playbackControl"),
    ] {
        obj.set(
            name,
            Function::new(ctx.clone(), move |ctx: Ctx<'_>| -> rquickjs::Result<()> {
                if !allowed {
                    return deny(&ctx, label);
                }
                Err(Exception::throw_message(&ctx, "not implemented in plugin API v2"))
            })?,
        )?;
    }

    ctx.globals().set("__host", obj)?;
    ctx.eval::<(), _>(PRELUDE)?;
    Ok(())
}

fn map_err(ctx: &Ctx<'_>, err: rquickjs::Error) -> PluginError {
    if matches!(err, rquickjs::Error::Exception) {
        let caught = ctx.catch();
        let msg = caught
            .as_exception()
            .map(|e| e.message().unwrap_or_default())
            .unwrap_or_else(|| format!("{caught:?}"));
        if msg.starts_with("permission denied") {
            return PluginError::PermissionDenied(msg);
        }
        PluginError::Internal(format!("plugin script error: {msg}"))
    } else {
        PluginError::Internal(format!("plugin runtime error: {err}"))
    }
}

/// Runs `source`, then calls the global function `export` with `arg_json` parsed as its single
/// argument (awaiting a returned promise by draining the job queue). Returns the JSON-encoded
/// result, or `None` when the function returned `undefined`.
pub fn run_plugin_call(
    plugin_id: &str,
    perms: &PluginPermissions,
    backend: &Arc<dyn HostBackend>,
    source: &str,
    export: &str,
    args_json: &[String],
) -> Result<Option<String>, PluginError> {
    let internal = |e: rquickjs::Error| PluginError::Internal(format!("quickjs: {e}"));
    let rt = Runtime::new().map_err(internal)?;
    rt.set_memory_limit(MEMORY_LIMIT_BYTES);
    rt.set_max_stack_size(STACK_LIMIT_BYTES);
    let deadline = Instant::now() + CALL_TIMEOUT;
    let timed_out = Arc::new(AtomicBool::new(false));
    let flag = timed_out.clone();
    rt.set_interrupt_handler(Some(Box::new(move || {
        let over = Instant::now() > deadline;
        if over {
            flag.store(true, Ordering::Relaxed);
        }
        over
    })));
    let context = Context::full(&rt).map_err(internal)?;

    let result = context.with(|ctx| -> Result<Option<String>, PluginError> {
        install_host(&ctx, deadline, plugin_id, perms, backend).map_err(|e| map_err(&ctx, e))?;
        ctx.eval::<(), _>(source).map_err(|e| map_err(&ctx, e))?;

        let func: Function = ctx
            .globals()
            .get(export)
            .map_err(|_| PluginError::Unsupported(format!("plugin does not define `{export}`")))?;
        let mut args = rquickjs::function::Args::new(ctx.clone(), args_json.len());
        for a in args_json {
            let v = ctx.json_parse(a.as_str()).map_err(|e| map_err(&ctx, e))?;
            args.push_arg(v).map_err(|e| map_err(&ctx, e))?;
        }
        let ret: rquickjs::Value = func.call_arg(args).map_err(|e| map_err(&ctx, e))?;
        let ret = if let Some(promise) = ret.as_promise() {
            // Run pending jobs until the promise settles.
            while ctx.execute_pending_job() {}
            match promise.result::<rquickjs::Value>() {
                Some(Ok(v)) => v,
                Some(Err(e)) => return Err(map_err(&ctx, e)),
                None => return Err(PluginError::Internal("plugin promise never settled".into())),
            }
        } else {
            ret
        };
        if ret.is_undefined() {
            return Ok(None);
        }
        let json = ctx.json_stringify(ret).map_err(|e| map_err(&ctx, e))?;
        match json {
            Some(s) => Ok(Some(s.to_string().map_err(|e| map_err(&ctx, e))?)),
            None => Ok(None),
        }
    });

    if timed_out.load(Ordering::Relaxed) {
        return Err(PluginError::Internal("plugin call timed out".into()));
    }
    result
}

#[cfg(test)]
mod ssrf_tests {
    use super::*;
    use std::net::IpAddr;

    #[test]
    fn blocks_private_addresses_and_literal_hosts() {
        for ip in ["127.0.0.1", "10.0.0.1", "192.168.1.1", "172.16.0.1", "169.254.169.254",
                   "0.0.0.0", "100.64.0.1", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1"] {
            assert!(is_blocked_ip(&ip.parse::<IpAddr>().unwrap()), "{ip}");
        }
        for ip in ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"] {
            assert!(!is_blocked_ip(&ip.parse::<IpAddr>().unwrap()), "{ip}");
        }
        for h in ["localhost", "foo.localhost", "127.0.0.1", "[::1]", "8.8.8.8"] {
            assert!(is_forbidden_host(h), "{h}");
        }
        assert!(!is_forbidden_host("api.example.com"));
    }
}
