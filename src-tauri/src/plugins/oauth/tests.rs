use super::*;
use crate::core::MemorySecretStore;

fn cfg(token_url: &str) -> OAuthConfig {
    OAuthConfig {
        authorize_url: "https://accounts.example.com/authorize".into(),
        token_url: token_url.into(),
        scopes: vec!["a".into(), "b".into()],
        client_id_setting: "clientId".into(),
    }
}

fn manager(token_url: &str) -> Arc<OAuthManager> {
    let db = Arc::new(Database::open_in_memory().unwrap());
    db.set_setting("plugin:p:clientId", "cid").unwrap();
    let m = Arc::new(OAuthManager::new_unfiltered(db, Arc::new(MemorySecretStore::new())));
    m.register("p", cfg(token_url));
    m
}

/// Serves `responses` (status, body) one per connection and records the request bodies.
async fn mock_token_server(responses: Vec<(u16, String)>) -> (String, Arc<Mutex<Vec<String>>>) {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/token", l.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s2 = seen.clone();
    tokio::spawn(async move {
        for (status, body) in responses {
            let (mut st, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let mut got = Vec::new();
            loop {
                let n = st.read(&mut buf).await.unwrap();
                got.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&got).to_string();
                if let Some((head, rest)) = text.split_once("\r\n\r\n") {
                    let len = head
                        .lines()
                        .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap()))
                        .unwrap_or(0);
                    if rest.len() >= len {
                        s2.lock().unwrap().push(rest.to_string());
                        break;
                    }
                }
            }
            let msg = format!("HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            st.write_all(msg.as_bytes()).await.unwrap();
        }
    });
    (url, seen)
}

#[test]
fn pkce_matches_rfc7636_vector_and_verifier_is_random() {
    assert_eq!(
        pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
    let (a, b) = (new_verifier(), new_verifier());
    assert_ne!(a, b);
    assert!((43..=128).contains(&a.len()));
    assert_ne!(new_state(), new_state());
}

#[test]
fn authorize_url_has_pkce_and_scopes() {
    let u = build_authorize_url(&cfg("https://t/x"), "cid", "http://127.0.0.1:5/callback", "st", "ch").unwrap();
    let u = url::Url::parse(&u).unwrap();
    let q: HashMap<_, _> = u.query_pairs().into_owned().collect();
    assert_eq!(q["response_type"], "code");
    assert_eq!(q["code_challenge_method"], "S256");
    assert_eq!(q["scope"], "a b");
    assert_eq!(q["state"], "st");
    assert_eq!(q["redirect_uri"], "http://127.0.0.1:5/callback");
    assert!(!q.contains_key("client_secret"));
}

#[test]
fn redirect_state_is_enforced() {
    assert_eq!(parse_redirect("/callback?code=abc&state=s1", "s1").unwrap(), "abc");
    assert_eq!(parse_redirect("http://127.0.0.1:9/callback?state=s1&code=a%20b", "s1").unwrap(), "a b");
    assert!(parse_redirect("/callback?code=abc&state=bad", "s1").unwrap_err().contains("state"));
    assert!(parse_redirect("/callback?code=abc", "s1").is_err());
    assert!(parse_redirect("/callback?error=access_denied&state=bad", "s1").unwrap_err().contains("state"));
    assert!(parse_redirect("/callback?error=access_denied&state=s1", "s1").unwrap_err().contains("denied"));
    assert!(parse_redirect("/callback?state=s1", "s1").is_err());
    assert!(parse_redirect("not a url", "s1").is_err());
}

#[tokio::test]
async fn loopback_serves_exactly_one_request_on_127_0_0_1() {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    assert!(addr.ip().is_loopback());
    let task = tokio::spawn(receive_one_request(l, Duration::from_secs(5)));
    let mut c = tokio::net::TcpStream::connect(addr).await.unwrap();
    let req = format!("GET /callback?code=c&state=s HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", addr.port());
    c.write_all(req.as_bytes()).await.unwrap();
    let mut out = String::new();
    c.read_to_string(&mut out).await.unwrap();
    assert!(out.starts_with("HTTP/1.1 200"));
    assert_eq!(task.await.unwrap().unwrap(), "/callback?code=c&state=s");
    // the listener is closed after the first request
    assert!(tokio::net::TcpStream::connect(addr).await.is_err());
}

#[tokio::test]
async fn loopback_rejects_wrong_host_and_path_and_times_out() {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let task = tokio::spawn(receive_one_request(l, Duration::from_secs(5)));
    let mut c = tokio::net::TcpStream::connect(addr).await.unwrap();
    c.write_all(b"GET /callback?code=c&state=s HTTP/1.1\r\nHost: evil.example\r\n\r\n").await.unwrap();
    let mut out = String::new();
    c.read_to_string(&mut out).await.unwrap();
    assert!(out.starts_with("HTTP/1.1 400"));
    assert!(task.await.unwrap().is_err());

    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let err = receive_one_request(l, Duration::from_millis(50)).await.unwrap_err();
    assert!(err.contains("timed out"));
}

#[tokio::test]
async fn full_flow_exchanges_code_stores_tokens_and_refreshes() {
    let (url, seen) = mock_token_server(vec![
        (200, r#"{"access_token":"AT1","refresh_token":"RT1","expires_in":3600}"#.into()),
        (200, r#"{"access_token":"AT2","expires_in":3600}"#.into()),
    ])
    .await;
    let m = manager(&url);
    let b = m.begin("p").await.unwrap();
    assert!(b.loopback);
    let au = url::Url::parse(&b.auth_url).unwrap();
    let q: HashMap<_, _> = au.query_pairs().into_owned().collect();
    assert_eq!(q["client_id"], "cid");
    assert!(m.status("p").pending);
    assert!(!m.status("p").signed_in);

    // Deliver the redirect to the real loopback listener, like a browser would.
    let port = url::Url::parse(&b.redirect_uri).unwrap().port().unwrap();
    let mut c = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let req = format!("GET /callback?code=CODE&state={} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n", q["state"]);
    c.write_all(req.as_bytes()).await.unwrap();
    let mut out = String::new();
    c.read_to_string(&mut out).await.unwrap();
    for _ in 0..100 {
        if m.status("p").signed_in {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let st = m.status("p");
    assert!(st.signed_in && !st.pending && st.error.is_none(), "{st:?}");
    let body = seen.lock().unwrap()[0].clone();
    assert!(body.contains("grant_type=authorization_code") && body.contains("code=CODE"));
    assert!(body.contains("code_verifier=") && !body.contains("client_secret"));

    assert_eq!(m.access_token("p").await.unwrap().as_deref(), Some("AT1"));
    // force expiry -> refresh keeps the old refresh token when none is returned
    m.secrets.set_secret("oauth:p:expires_at", "0").unwrap();
    assert_eq!(m.access_token("p").await.unwrap().as_deref(), Some("AT2"));
    assert!(seen.lock().unwrap()[1].contains("grant_type=refresh_token&refresh_token=RT1"));
    assert_eq!(m.secrets.get_secret("oauth:p:refresh_token").unwrap().as_deref(), Some("RT1"));

    // tokens are not readable under the plugin's own secret namespace
    assert!(m.secrets.get_secret("plugin:p:access_token").unwrap().is_none());
    m.sign_out("p");
    assert!(!m.status("p").signed_in);
    assert_eq!(m.access_token("p").await.unwrap(), None);
}

#[tokio::test]
async fn manual_submit_checks_state_and_invalid_grant_signs_out() {
    let (url, _) = mock_token_server(vec![
        (200, r#"{"access_token":"AT","refresh_token":"RT","expires_in":3600}"#.into()),
        (400, r#"{"error":"invalid_grant"}"#.into()),
    ])
    .await;
    let m = manager(&url);
    let b = m.begin("p").await.unwrap();
    let state = url::Url::parse(&b.auth_url).unwrap().query_pairs().find(|(k, _)| k == "state").unwrap().1.into_owned();
    let err = m.submit("p", "http://127.0.0.1:1/callback?code=x&state=wrong").await.unwrap_err();
    assert!(err.contains("state"));
    assert!(!m.status("p").signed_in);
    m.submit("p", &format!("http://127.0.0.1:1/callback?code=x&state={state}")).await.unwrap();
    assert!(m.status("p").signed_in);
    // a second paste of the same redirect is refused (one-shot)
    assert!(m.submit("p", &format!("/callback?code=x&state={state}")).await.is_err());

    m.secrets.set_secret("oauth:p:expires_at", "0").unwrap();
    let err = m.access_token("p").await.unwrap_err();
    assert!(err.contains("sign in again"));
    assert!(!m.status("p").signed_in);
}

#[tokio::test]
async fn begin_requires_client_id_and_oauth_config() {
    let m = manager("http://127.0.0.1:1/t");
    m.db.set_setting("plugin:p:clientId", "").unwrap();
    assert!(m.begin("p").await.unwrap_err().contains("client ID"));
    assert!(m.begin("other").await.is_err());
}

#[tokio::test]
async fn token_host_change_discards_stored_tokens_without_sending_them() {
    let (url, seen) = mock_token_server(vec![(200, r#"{"access_token":"AT","refresh_token":"RT","expires_in":3600}"#.into())]).await;
    let m = manager(&url);
    let t = TokenResponse { access_token: "AT".into(), refresh_token: Some("RT".into()), expires_in: Some(3600) };
    m.store_tokens("p", t, None).unwrap();
    m.secrets.set_secret("oauth:p:expires_at", "0").unwrap();
    // an update points the token endpoint at another host
    m.register("p", cfg("http://evil.example.invalid/token"));
    assert_eq!(m.access_token("p").await.unwrap(), None);
    assert!(!m.status("p").signed_in);
    assert!(seen.lock().unwrap().is_empty());
    assert!(m.secrets.get_secret("oauth:p:refresh_token").unwrap().is_none());
}

#[tokio::test]
async fn production_client_refuses_private_token_endpoints() {
    let db = Arc::new(Database::open_in_memory().unwrap());
    db.set_setting("plugin:p:clientId", "cid").unwrap();
    let m = OAuthManager::new(db, Arc::new(MemorySecretStore::new())).unwrap();
    for u in ["http://127.0.0.1:9/t", "http://[::1]:9/t", "http://localhost:9/t"] {
        let err = m.token_request(&cfg(u), &[("grant_type", "refresh_token")]).await.unwrap_err();
        assert!(err.contains("token endpoint"), "{u}: {err}");
    }
}
