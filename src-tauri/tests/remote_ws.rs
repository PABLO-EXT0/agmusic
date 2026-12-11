//! End-to-end test of the LAN remote control server over a real WebSocket, using the
//! simulated audio backend and the mock catalog plugin.
#![cfg(not(target_os = "android"))]

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use agmusic_lib::audio::{PlaybackController, SimulatedAudioBackend};
use agmusic_lib::core::Database;
use agmusic_lib::plugins::PluginHost;
use agmusic_lib::remote::auth::AuthService;
use agmusic_lib::remote::server::{start_server_with, RunningServer, ServerOptions};
use agmusic_plugin_api::{Playlist, Plugin, SearchType, Track};
use agmusic_plugin_mock::MockPlugin;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::Message;

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

struct Harness {
    ctrl: Arc<PlaybackController>,
    auth: Arc<AuthService>,
    revoked_tx: broadcast::Sender<String>,
    server: RunningServer,
    addr: SocketAddr,
}

async fn harness() -> Harness {
    let db = Arc::new(Database::open_in_memory().unwrap());
    let host = Arc::new(PluginHost::new(Arc::clone(&db)));
    let plugin = Arc::new(MockPlugin::new().unwrap());
    let mut tracks: Vec<Track> = plugin
        .as_catalog()
        .unwrap()
        .search("", SearchType::Track)
        .await
        .unwrap()
        .tracks;
    tracks.truncate(3);
    assert_eq!(tracks.len(), 3);
    host.register(plugin).unwrap();
    let ctrl = Arc::new(PlaybackController::new(
        host,
        Arc::new(SimulatedAudioBackend::default()),
        Arc::clone(&db),
    ));
    for t in tracks {
        ctrl.enqueue_track(t).unwrap();
    }
    let auth = Arc::new(AuthService::new(db));
    let (revoked_tx, _) = broadcast::channel(8);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server = start_server_with(
        Arc::clone(&ctrl),
        Arc::clone(&auth),
        "test-pc".into(),
        revoked_tx.clone(),
        None,
        listener,
        ServerOptions { allow_private_art_hosts: true },
    )
    .unwrap();
    let addr = server.addr;
    Harness { ctrl, auth, revoked_tx, server, addr }
}

async fn pair(h: &Harness) -> String {
    pair_with_id(h).await.1
}

/// Pairs a phone, returning `(device_id, token)`.
async fn pair_with_id(h: &Harness) -> (String, String) {
    let code = h.auth.create_pairing().code;
    let resp = reqwest::Client::new()
        .post(format!("http://{}/pair", h.addr))
        .json(&json!({"code": code, "device_name": "Test Phone"}))
        .send()
        .await
        .unwrap();
    assert!(resp.status().is_success());
    let v: Value = resp.json().await.unwrap();
    (v["device_id"].as_str().unwrap().to_string(), v["token"].as_str().unwrap().to_string())
}

async fn next_json(ws: &mut Ws) -> Value {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("timed out waiting for message")
            .expect("socket closed")
            .expect("ws error");
        if let Message::Text(t) = msg {
            return serde_json::from_str(&t).unwrap();
        }
    }
}

async fn next_of_type(ws: &mut Ws, ty: &str) -> Value {
    for _ in 0..20 {
        let v = next_json(ws).await;
        if v["type"] == ty {
            return v;
        }
    }
    panic!("never received {ty}");
}

async fn connect(h: &Harness, token: &str) -> Ws {
    let (ws, _) = tokio_tungstenite::connect_async(format!("ws://{}/ws?token={token}", h.addr))
        .await
        .unwrap();
    ws
}

#[tokio::test]
async fn pair_connect_command_and_broadcast_flow() {
    let h = harness().await;

    // Health is open; /ws without a valid token is refused.
    let health: Value = reqwest::get(format!("http://{}/health", h.addr)).await.unwrap().json().await.unwrap();
    assert_eq!(health["ok"], true);
    // Bad or missing tokens: the upgrade succeeds, but the first frame is Close 4401 (no hello/state).
    let mut bad = connect(&h, "nope").await;
    assert_eq!(next_close(&mut bad).await, (4401, "unauthorized".to_string()));
    let (mut none, _) = tokio_tungstenite::connect_async(format!("ws://{}/ws", h.addr)).await.unwrap();
    assert_eq!(next_close(&mut none).await, (4401, "unauthorized".to_string()));

    let token = pair(&h).await;
    let mut ws = connect(&h, &token).await;
    let hello = next_json(&mut ws).await;
    assert_eq!(hello["type"], "hello");
    assert_eq!(hello["server_name"], "test-pc");
    let state = next_of_type(&mut ws, "state").await;
    assert_eq!(state["queue"].as_array().unwrap().len(), 3);
    let rev = state["queue_revision"].as_u64().unwrap();
    assert!(state["playback"]["currentStream"].is_null());

    // Ping / pong.
    ws.send(Message::Text(json!({"id": 1, "type": "ping"}).to_string())).await.unwrap();
    assert_eq!(next_of_type(&mut ws, "pong").await["type"], "pong");

    // play_index -> ack, then a broadcast state with status playing.
    ws.send(Message::Text(json!({"id": 2, "type": "play_index", "index": 1, "revision": rev}).to_string()))
        .await
        .unwrap();
    assert_eq!(next_of_type(&mut ws, "ack").await["id"], 2);
    let mut playing = false;
    for _ in 0..10 {
        let s = next_of_type(&mut ws, "state").await;
        if s["playback"]["status"] == "playing" && s["current_index"] == 1 {
            playing = true;
            break;
        }
    }
    assert!(playing, "expected a playing state after play_index");

    // A desktop-side queue change is pushed to the phone without any command.
    h.ctrl.reorder_queue(0, 2).unwrap();
    let mut saw_new_rev = false;
    for _ in 0..10 {
        let s = next_of_type(&mut ws, "state").await;
        if s["queue_revision"].as_u64().unwrap() != rev {
            saw_new_rev = true;
            break;
        }
    }
    assert!(saw_new_rev);

    // Stale edit is rejected and a fresh state follows; queue is untouched.
    ws.send(Message::Text(json!({"id": 3, "type": "remove", "index": 0, "revision": rev}).to_string()))
        .await
        .unwrap();
    let err = next_of_type(&mut ws, "error").await;
    assert_eq!(err["code"], "stale_queue");
    assert_eq!(err["id"], 3);
    next_of_type(&mut ws, "state").await;
    assert_eq!(h.ctrl.get_state().unwrap().queue.len(), 3);

    // Validation errors.
    ws.send(Message::Text(json!({"id": 4, "type": "set_volume", "volume": 7.0}).to_string())).await.unwrap();
    assert_eq!(next_of_type(&mut ws, "error").await["code"], "invalid_argument");
    ws.send(Message::Text("not json".into())).await.unwrap();
    assert_eq!(next_of_type(&mut ws, "error").await["code"], "bad_request");

    // Revoking the device closes its socket.
    let dev = h.auth.list_devices().unwrap().remove(0);
    assert!(h.auth.revoke(&dev.id).unwrap());
    h.revoked_tx.send(dev.id.clone()).unwrap();
    let closed = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match ws.next().await {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                _ => {}
            }
        }
    })
    .await;
    assert!(closed.is_ok(), "socket should close after revoke");
    let mut again = connect(&h, &token).await;
    assert_eq!(next_close(&mut again).await, (4401, "unauthorized".to_string()));

    h.server.stop().await;
}

#[tokio::test]
async fn oversized_message_drops_connection() {
    let h = harness().await;
    let token = pair(&h).await;
    let mut ws = connect(&h, &token).await;
    next_of_type(&mut ws, "hello").await;
    ws.send(Message::Text("x".repeat(64 * 1024))).await.unwrap();
    let closed = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match ws.next().await {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                _ => {}
            }
        }
    })
    .await;
    assert!(closed.is_ok(), "oversized frame should close the socket");
    h.server.stop().await;
}

#[tokio::test]
async fn pairing_is_rate_limited_and_code_single_use() {
    let h = harness().await;
    let client = reqwest::Client::new();
    let url = format!("http://{}/pair", h.addr);
    let code = h.auth.create_pairing().code;
    let mut statuses = Vec::new();
    for _ in 0..6 {
        let r = client.post(&url).json(&json!({"code": "WRONGCODE"})).send().await.unwrap();
        statuses.push(r.status().as_u16());
    }
    assert_eq!(&statuses[..5], &[401; 5]);
    assert_eq!(statuses[5], 429);
    // Even the right code is refused for this IP while rate limited.
    let r = client.post(&url).json(&json!({"code": code})).send().await.unwrap();
    assert_eq!(r.status().as_u16(), 429);
    h.server.stop().await;
}

#[tokio::test]
async fn foreign_origin_is_refused() {
    let h = harness().await;
    let r = reqwest::Client::new()
        .get(format!("http://{}/health", h.addr))
        .header("Origin", "https://evil.example")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status().as_u16(), 403);
    let r = reqwest::Client::new()
        .get(format!("http://{}/health", h.addr))
        .header("Origin", "http://tauri.localhost")
        .send()
        .await
        .unwrap();
    assert!(r.status().is_success());
    assert_eq!(r.headers()["access-control-allow-origin"], "http://tauri.localhost");
    h.server.stop().await;
}

async fn next_close(ws: &mut Ws) -> (u16, String) {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match ws.next().await {
                Some(Ok(Message::Close(Some(f)))) => return (u16::from(f.code), f.reason.to_string()),
                Some(Ok(_)) => {}
                other => panic!("expected close frame, got {other:?}"),
            }
        }
    })
    .await
    .expect("timed out waiting for close")
}

#[tokio::test]
async fn invalid_token_closes_with_4401() {
    let h = harness().await;
    let mut ws = connect(&h, "not-a-real-token").await;
    assert_eq!(next_close(&mut ws).await, (4401, "unauthorized".to_string()));
    h.server.stop().await;
}

#[tokio::test]
async fn revoked_device_socket_closed_with_4401_and_cannot_reconnect() {
    let h = harness().await;
    let token = pair(&h).await;
    let mut ws = connect(&h, &token).await;
    next_of_type(&mut ws, "hello").await;
    let id = h.auth.list_devices().unwrap()[0].id.clone();
    assert!(h.auth.revoke(&id).unwrap());
    h.revoked_tx.send(id).unwrap();
    assert_eq!(next_close(&mut ws).await, (4401, "revoked".to_string()));
    let mut ws2 = connect(&h, &token).await;
    assert_eq!(next_close(&mut ws2).await, (4401, "unauthorized".to_string()));
    h.server.stop().await;
}

// ---- extended protocol ----

const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];

/// Serves `body` with `content_type` to every request on a loopback port; returns its URL.
async fn image_server(body: &'static [u8], content_type: &'static str) -> String {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = l.accept().await else { return };
            tokio::spawn(async move {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf).await;
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = sock.write_all(head.as_bytes()).await;
                let _ = sock.write_all(body).await;
            });
        }
    });
    format!("http://{addr}/a.png")
}

async fn send(ws: &mut Ws, v: Value) {
    ws.send(Message::Text(v.to_string())).await.unwrap();
}

async fn reply_for(ws: &mut Ws, id: u64) -> Value {
    for _ in 0..30 {
        let v = next_json(ws).await;
        if v["id"] == id && matches!(v["type"].as_str(), Some("ack" | "error" | "data")) {
            return v;
        }
    }
    panic!("no reply for {id}");
}

async fn state_where(ws: &mut Ws, pred: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..30 {
        let v = next_of_type(ws, "state").await;
        if pred(&v) {
            return v;
        }
    }
    panic!("state never matched");
}

#[tokio::test]
async fn hello_announces_features_and_state_has_sleep_timer_and_liked() {
    let h = harness().await;
    let token = pair(&h).await;
    let mut ws = connect(&h, &token).await;
    let hello = next_of_type(&mut ws, "hello").await;
    assert_eq!(hello["protocol_version"], 1);
    let features: Vec<&str> = hello["features"].as_array().unwrap().iter().map(|f| f.as_str().unwrap()).collect();
    for f in ["art", "lyrics", "search", "enqueue", "like", "sleep_timer", "volume_step"] {
        assert!(features.contains(&f), "missing feature {f}");
    }
    let st = next_of_type(&mut ws, "state").await;
    assert_eq!(st["sleep_timer"]["mode"], "off");
    assert!(st.get("liked").is_none(), "no liked flag without a current track");

    let rev = st["queue_revision"].as_u64().unwrap();
    send(&mut ws, json!({"id": 1, "type": "play_index", "index": 0, "revision": rev})).await;
    assert_eq!(reply_for(&mut ws, 1).await["type"], "ack");
    send(&mut ws, json!({"id": 2, "type": "set_like", "liked": true})).await;
    assert_eq!(reply_for(&mut ws, 2).await["type"], "ack");
    state_where(&mut ws, |s| s["liked"] == true).await;
    send(&mut ws, json!({"id": 3, "type": "set_sleep_timer", "minutes": 20})).await;
    assert_eq!(reply_for(&mut ws, 3).await["type"], "ack");
    let s = state_where(&mut ws, |s| s["sleep_timer"]["mode"]["minutes"] == 20).await;
    assert!(s["sleep_timer"]["remainingSeconds"].as_u64().unwrap() > 1100);
    send(&mut ws, json!({"id": 4, "type": "cancel_sleep_timer"})).await;
    state_where(&mut ws, |s| s["sleep_timer"]["mode"] == "off").await;
    send(&mut ws, json!({"id": 5, "type": "set_sleep_timer", "minutes": 0})).await;
    assert_eq!(reply_for(&mut ws, 5).await["code"], "invalid_argument");
    send(&mut ws, json!({"id": 6, "type": "set_like", "liked": false})).await;
    reply_for(&mut ws, 6).await;
    state_where(&mut ws, |s| s["liked"] == false).await;
    h.server.stop().await;
}

#[tokio::test]
async fn search_browse_enqueue_lyrics_and_volume_over_ws() {
    let h = harness().await;
    let token = pair(&h).await;
    let mut ws = connect(&h, &token).await;
    let st = next_of_type(&mut ws, "state").await;
    let rev = st["queue_revision"].as_u64().unwrap();

    send(&mut ws, json!({"id": 1, "type": "search", "query": "e", "limit": 4})).await;
    let r = reply_for(&mut ws, 1).await;
    assert_eq!(r["type"], "data");
    assert_eq!(r["data"]["kind"], "tracks");
    let items = r["data"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    assert!(r["data"]["total"].as_u64().unwrap() >= 4);
    // Stream data never appears in replies.
    assert!(!r.to_string().contains("currentStream"));
    let first = &items[0];

    send(&mut ws, json!({"id": 2, "type": "enqueue", "position": "end",
        "source": {"kind": "track", "plugin_id": first["pluginId"], "id": first["id"]}}))
        .await;
    assert_eq!(reply_for(&mut ws, 2).await["type"], "ack");
    let s = state_where(&mut ws, |s| s["queue"].as_array().unwrap().len() == 4).await;
    assert_ne!(s["queue_revision"].as_u64().unwrap(), rev);

    // Raw tracks/streams are rejected by the schema.
    send(&mut ws, json!({"id": 3, "type": "enqueue", "position": "end",
        "source": {"kind": "stream", "url": "http://x/y.mp3"}}))
        .await;
    assert_eq!(next_of_type(&mut ws, "error").await["code"], "bad_request");

    send(&mut ws, json!({"id": 4, "type": "enqueue", "position": "next",
        "source": {"kind": "playlist", "id": "mock-playlist-1", "plugin_id": first["pluginId"]}}))
        .await;
    assert_eq!(reply_for(&mut ws, 4).await["type"], "ack");
    state_where(&mut ws, |s| s["queue"].as_array().unwrap().len() == 9).await;

    send(&mut ws, json!({"id": 5, "type": "browse", "what": "playlists"})).await;
    assert_eq!(reply_for(&mut ws, 5).await["data"]["kind"], "playlists");
    send(&mut ws, json!({"id": 6, "type": "search", "query": ""})).await;
    assert_eq!(reply_for(&mut ws, 6).await["code"], "invalid_argument");
    send(&mut ws, json!({"id": 7, "type": "get_tracks", "source": {"kind": "liked"}})).await;
    assert_eq!(reply_for(&mut ws, 7).await["data"]["total"], 0);

    // Enqueueing onto an idle queue started playback, so lyrics have a current track.
    send(&mut ws, json!({"id": 10, "type": "get_lyrics"})).await;
    let r = reply_for(&mut ws, 10).await;
    assert_eq!(r["data"]["kind"], "lyrics");
    assert!(r["data"]["track_id"].is_string());

    send(&mut ws, json!({"id": 11, "type": "set_volume", "volume": 0.5})).await;
    reply_for(&mut ws, 11).await;
    send(&mut ws, json!({"id": 12, "type": "volume_step", "delta": 0.1})).await;
    assert_eq!(reply_for(&mut ws, 12).await["type"], "ack");
    state_where(&mut ws, |s| (s["playback"]["volume"].as_f64().unwrap() - 0.6).abs() < 1e-3).await;
    send(&mut ws, json!({"id": 13, "type": "volume_step", "delta": 9.0})).await;
    assert_eq!(reply_for(&mut ws, 13).await["code"], "invalid_argument");
    h.server.stop().await;
}

#[tokio::test]
async fn offline_playlists_browse_and_enqueue_over_ws() {
    let h = harness().await;
    let token = pair(&h).await;
    let mut ws = connect(&h, &token).await;
    next_of_type(&mut ws, "state").await;
    let tracks: Vec<Track> = h.ctrl.get_state().unwrap().queue.into_iter().take(2).collect();
    assert_eq!(tracks.len(), 2);
    let pl = Playlist {
        id: "off-1".into(),
        plugin_id: "ytmusic".into(),
        title: "Saved Mix".into(),
        description: None,
        owner: None,
        artwork_url: None,
        track_count: 2,
    };
    h.ctrl.db().save_offline_playlist(&pl, &tracks).unwrap();
    let before = h.ctrl.get_state().unwrap().queue.len();

    send(&mut ws, json!({"id": 1, "type": "browse", "what": "offline_playlists"})).await;
    let r = reply_for(&mut ws, 1).await;
    assert_eq!(r["data"]["kind"], "offline_playlists");
    assert_eq!(r["data"]["total"], 1);
    assert_eq!(r["data"]["items"][0]["title"], "Saved Mix");
    // Offline playlists never leak into the plain playlists list.
    send(&mut ws, json!({"id": 2, "type": "browse", "what": "playlists"})).await;
    assert_eq!(reply_for(&mut ws, 2).await["data"]["total"], 0);

    let src = json!({"kind": "offline_playlist", "plugin_id": "ytmusic", "id": "off-1"});
    send(&mut ws, json!({"id": 3, "type": "get_tracks", "source": src})).await;
    assert_eq!(reply_for(&mut ws, 3).await["data"]["total"], 2);
    send(&mut ws, json!({"id": 4, "type": "enqueue", "position": "next", "source": src})).await;
    assert_eq!(reply_for(&mut ws, 4).await["type"], "ack");
    state_where(&mut ws, |s| s["queue"].as_array().unwrap().len() == before + 2).await;

    let missing = json!({"kind": "offline_playlist", "plugin_id": "ytmusic", "id": "nope"});
    send(&mut ws, json!({"id": 5, "type": "enqueue", "position": "end", "source": missing})).await;
    assert_eq!(reply_for(&mut ws, 5).await["code"], "not_found");
    h.server.stop().await;
}

#[tokio::test]
async fn add_to_playlist_over_ws() {
    let h = harness().await;
    let token = pair(&h).await;
    let mut ws = connect(&h, &token).await;
    let st = next_of_type(&mut ws, "state").await;
    let rev = st["queue_revision"].as_u64().unwrap();
    let pl = h.ctrl.db().create_user_playlist("Road", None).unwrap();
    send(&mut ws, json!({"id": 1, "type": "play_index", "index": 1, "revision": rev})).await;
    reply_for(&mut ws, 1).await;
    send(&mut ws, json!({"id": 2, "type": "add_to_playlist", "playlist_id": pl.id})).await;
    assert_eq!(reply_for(&mut ws, 2).await["type"], "ack");
    assert_eq!(h.ctrl.db().get_user_playlist_tracks(&pl.id).unwrap().len(), 1);
    send(&mut ws, json!({"id": 3, "type": "add_to_playlist", "playlist_id": "nope"})).await;
    assert_eq!(reply_for(&mut ws, 3).await["code"], "not_found");
    h.server.stop().await;
}

#[tokio::test]
async fn multiple_phones_share_updates_and_revoke_drops_only_one() {
    let h = harness().await;
    let (_id1, t1) = pair_with_id(&h).await;
    let (id2, t2) = pair_with_id(&h).await;
    let (_id3, t3) = pair_with_id(&h).await;
    assert_eq!(h.auth.list_devices().unwrap().len(), 3);
    let mut a = connect(&h, &t1).await;
    let mut b = connect(&h, &t2).await;
    let mut c = connect(&h, &t3).await;
    let st = next_of_type(&mut a, "state").await;
    next_of_type(&mut b, "state").await;
    next_of_type(&mut c, "state").await;
    let rev = st["queue_revision"].as_u64().unwrap();

    // A command from phone A shows up in B and C without them asking.
    send(&mut a, json!({"id": 1, "type": "remove", "index": 2, "revision": rev})).await;
    assert_eq!(reply_for(&mut a, 1).await["type"], "ack");
    state_where(&mut b, |s| s["queue"].as_array().unwrap().len() == 2).await;
    state_where(&mut c, |s| s["queue"].as_array().unwrap().len() == 2).await;
    send(&mut c, json!({"id": 1, "type": "set_sleep_timer", "end_of_track": true})).await;
    reply_for(&mut c, 1).await;
    state_where(&mut a, |s| s["sleep_timer"]["mode"] == "endOfTrack").await;
    state_where(&mut b, |s| s["sleep_timer"]["mode"] == "endOfTrack").await;

    // Revoke phone B: it is closed with 4401 "revoked" and cannot reconnect; A and C keep working.
    assert!(h.auth.revoke(&id2).unwrap());
    h.revoked_tx.send(id2.clone()).unwrap();
    assert_eq!(next_close(&mut b).await, (4401, "revoked".to_string()));
    let mut b2 = connect(&h, &t2).await;
    assert_eq!(next_close(&mut b2).await, (4401, "unauthorized".to_string()));
    assert_eq!(h.auth.list_devices().unwrap().len(), 2);

    send(&mut a, json!({"id": 2, "type": "cancel_sleep_timer"})).await;
    assert_eq!(reply_for(&mut a, 2).await["type"], "ack");
    state_where(&mut c, |s| s["sleep_timer"]["mode"] == "off").await;
    h.server.stop().await;
}

#[tokio::test]
async fn art_endpoint_requires_token_and_serves_cached_image() {
    let h = harness().await;
    let url = image_server(PNG, "image/png").await;
    let mut t = h.ctrl.get_state().unwrap().queue[0].clone();
    t.artwork_url = Some(url);
    h.ctrl.clear_queue().await.unwrap();
    h.ctrl.enqueue_tracks(vec![t.clone()]).await.unwrap();
    let token = pair(&h).await;
    let base = format!("http://{}/art", h.addr);
    let client = reqwest::Client::new();

    // No / wrong token.
    assert_eq!(client.get(&base).send().await.unwrap().status().as_u16(), 401);
    assert_eq!(client.get(&base).bearer_auth("bad").send().await.unwrap().status().as_u16(), 401);
    // Query tokens are no longer accepted.
    assert_eq!(client.get(format!("{base}?token={token}")).send().await.unwrap().status().as_u16(), 401);

    let r = client.get(format!("{base}?kind=current")).bearer_auth(&token).send().await.unwrap();
    assert_eq!(r.status().as_u16(), 200);
    assert_eq!(r.headers()["content-type"], "image/png");
    assert_eq!(r.headers()["x-content-type-options"], "nosniff");
    assert_eq!(r.bytes().await.unwrap().as_ref(), PNG);
    // By id, served from the queue.
    let r = client
        .get(format!("{base}?kind=track&plugin_id={}&id={}", t.plugin_id, t.id))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status().as_u16(), 200);
    // Arbitrary URLs cannot be requested; unknown ids and missing params fail cleanly.
    let r = client.get(format!("{base}?kind=track&plugin_id=x&id=y")).bearer_auth(&token).send().await.unwrap();
    assert_eq!(r.status().as_u16(), 404);
    let r = client.get(format!("{base}?kind=album")).bearer_auth(&token).send().await.unwrap();
    assert_eq!(r.status().as_u16(), 400);
    let r = client.get(format!("{base}?kind=bogus")).bearer_auth(&token).send().await.unwrap();
    assert_eq!(r.status().as_u16(), 400);
    let r = client.get(format!("{base}?url=http://127.0.0.1:1/x")).bearer_auth(&token).send().await.unwrap();
    assert_eq!(r.status().as_u16(), 200, "unknown params are ignored; still the current track's art");

    // Revoked device is refused.
    let id = h.auth.list_devices().unwrap()[0].id.clone();
    h.auth.revoke(&id).unwrap();
    assert_eq!(client.get(&base).bearer_auth(&token).send().await.unwrap().status().as_u16(), 401);
    h.server.stop().await;
}

#[tokio::test]
async fn art_rejects_non_images() {
    let h = harness().await;
    let url = image_server(b"<svg xmlns='http://www.w3.org/2000/svg'/>", "image/svg+xml").await;
    let mut t = h.ctrl.get_state().unwrap().queue[0].clone();
    t.artwork_url = Some(url);
    h.ctrl.clear_queue().await.unwrap();
    h.ctrl.enqueue_tracks(vec![t]).await.unwrap();
    let token = pair(&h).await;
    let r = reqwest::Client::new()
        .get(format!("http://{}/art", h.addr))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status().as_u16(), 502);
    h.server.stop().await;
}

#[tokio::test]
async fn shutdown_closes_sockets_with_desktop_shutdown_code() {
    let h = harness().await;
    let token = pair(&h).await;
    let mut ws = connect(&h, &token).await;
    next_of_type(&mut ws, "hello").await;
    let closer = tokio::spawn(async move { next_close(&mut ws).await });
    h.server.stop().await;
    assert_eq!(closer.await.unwrap(), (4503, "desktop_shutdown".to_string()));
}
