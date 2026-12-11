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
use agmusic_lib::remote::server::{start_server, RunningServer};
use agmusic_plugin_api::{Plugin, SearchType, Track};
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
    let server = start_server(
        Arc::clone(&ctrl),
        Arc::clone(&auth),
        "test-pc".into(),
        revoked_tx.clone(),
        None,
        listener,
    )
    .unwrap();
    let addr = server.addr;
    Harness { ctrl, auth, revoked_tx, server, addr }
}

async fn pair(h: &Harness) -> String {
    let code = h.auth.create_pairing().code;
    let resp = reqwest::Client::new()
        .post(format!("http://{}/pair", h.addr))
        .json(&json!({"code": code, "device_name": "Test Phone"}))
        .send()
        .await
        .unwrap();
    assert!(resp.status().is_success());
    let v: Value = resp.json().await.unwrap();
    v["token"].as_str().unwrap().to_string()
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

#[tokio::test]
async fn list_and_enqueue_playlists() {
    let h = harness().await;
    let queued = h.ctrl.get_state().unwrap().queue;
    let pl = h.ctrl.database().create_user_playlist("Road trip", None).unwrap();
    h.ctrl.database().add_track_to_user_playlist(&pl.id, &queued[0]).unwrap();
    h.ctrl.database().add_track_to_user_playlist(&pl.id, &queued[1]).unwrap();
    let empty = h.ctrl.database().create_user_playlist("Empty", None).unwrap();

    let token = pair(&h).await;
    let mut ws = connect(&h, &token).await;
    next_of_type(&mut ws, "state").await;

    ws.send(Message::Text(json!({"id": 10, "type": "list_playlists"}).to_string())).await.unwrap();
    let list = next_of_type(&mut ws, "playlists").await;
    assert_eq!(list["id"], 10);
    let item = list["items"].as_array().unwrap().iter().find(|i| i["id"] == pl.id.as_str()).unwrap();
    assert_eq!(item["source"], "user");
    assert_eq!(item["name"], "Road trip");
    assert_eq!(item["track_count"], 2);

    // Enqueue at end (duplicates allowed): queue grows 3 -> 5.
    ws.send(Message::Text(
        json!({"id": 11, "type": "enqueue_playlist", "source": "user", "playlist_id": pl.id, "mode": "queue"}).to_string(),
    ))
    .await
    .unwrap();
    assert_eq!(next_of_type(&mut ws, "ack").await["id"], 11);
    let q = h.ctrl.get_state().unwrap();
    assert_eq!(q.queue.len(), 5);
    assert_eq!(q.queue[3].id, queued[0].id);
    assert_eq!(q.queue[4].id, queued[1].id);

    // Play next: inserted right after the active track.
    ws.send(Message::Text(
        json!({"id": 12, "type": "enqueue_playlist", "source": "user", "playlist_id": pl.id, "mode": "next"}).to_string(),
    ))
    .await
    .unwrap();
    assert_eq!(next_of_type(&mut ws, "ack").await["id"], 12);
    let q = h.ctrl.get_state().unwrap();
    assert_eq!(q.queue.len(), 7);
    let cur = q.queue_index.unwrap();
    assert_eq!(q.queue[cur + 1].id, queued[0].id);
    assert_eq!(q.queue[cur + 2].id, queued[1].id);

    // Errors: missing, empty, bad composite id.
    for (id, source, pid, code) in [
        (13, "user", "nope".to_string(), "not_found"),
        (14, "user", empty.id.clone(), "invalid_argument"),
        (15, "offline", "nocolon".to_string(), "invalid_argument"),
        (16, "offline", "p:missing".to_string(), "not_found"),
        (17, "plugin", "p:missing".to_string(), "not_found"),
    ] {
        ws.send(Message::Text(
            json!({"id": id, "type": "enqueue_playlist", "source": source, "playlist_id": pid, "mode": "queue"}).to_string(),
        ))
        .await
        .unwrap();
        let err = next_of_type(&mut ws, "error").await;
        assert_eq!(err["id"], id);
        assert_eq!(err["code"], code);
    }
    assert_eq!(h.ctrl.get_state().unwrap().queue.len(), 7);
    h.server.stop().await;
}
