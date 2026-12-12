use std::collections::{HashMap, VecDeque};
use std::f32::consts::PI;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, RwLock, Weak};
use std::time::{Duration, Instant};

use agmusic_plugin_api::{AudioStream, Track};
use async_trait::async_trait;
use reqwest::StatusCode;
use rodio::cpal::traits::{DeviceTrait, HostTrait};
use rodio::source::SeekError;
use rodio::{OutputStream, OutputStreamHandle, Sink, Source};
use symphonia::core::audio::AudioSpec;
use symphonia::core::codecs::audio::{AudioDecoder, AudioDecoderOptions};
use symphonia::core::codecs::registry::CodecRegistry;
use symphonia::core::common::Tier;
use symphonia::core::errors::Error as SymphError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo, TrackType};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::units::Time;
use tauri::AppHandle;
use tracing::warn;
use url::Url;
use uuid::Uuid;

use crate::audio::controller::BackendPlaybackSnapshot;
use crate::audio::{AudioBackend, AudioOutputDevice};
use crate::error::{AppError, AppResult};

pub const EQ_BAND_FREQUENCIES: [f32; 5] = [60.0, 230.0, 910.0, 3600.0, 14000.0];
const SILENCE_THRESHOLD: f32 = 0.008;
const INITIAL_BUFFER_BYTES: u64 = 64 * 1024;
const STREAM_READY_TIMEOUT: Duration = Duration::from_secs(20);
const STREAM_IO_TIMEOUT: Duration = Duration::from_secs(15);
const STREAM_CHUNK_TIMEOUT: Duration = Duration::from_secs(20);
const GOOGLEVIDEO_STREAM_CHUNK_BYTES: u64 = 512 * 1024;
const GOOGLEVIDEO_STREAM_PIPELINE: usize = 3;
const STREAM_CHUNK_MAX_ATTEMPTS: usize = 3;
const STREAM_CHUNK_RETRY_BACKOFFS_MS: [u64; 2] = [300, 800];
const MAX_DECODE_ERRORS: usize = 8;

enum AudioActorCmd {
    Load {
        track: Track,
        stream: AudioStream,
        reply: tokio::sync::oneshot::Sender<AppResult<()>>,
    },
    Pause {
        reply: tokio::sync::oneshot::Sender<AppResult<()>>,
    },
    Resume {
        reply: tokio::sync::oneshot::Sender<AppResult<()>>,
    },
    Seek {
        position_ms: u64,
        reply: tokio::sync::oneshot::Sender<AppResult<()>>,
    },
    SetVolume {
        volume: f32,
        reply: tokio::sync::oneshot::Sender<AppResult<()>>,
    },
    SetSpeed {
        speed: f32,
        reply: tokio::sync::oneshot::Sender<AppResult<()>>,
    },
    SetOutputDevice {
        device_id: Option<String>,
        reply: tokio::sync::oneshot::Sender<AppResult<()>>,
    },
    Stop {
        reply: tokio::sync::oneshot::Sender<AppResult<()>>,
    },
    Snapshot {
        reply: tokio::sync::oneshot::Sender<BackendPlaybackSnapshot>,
    },
}

struct AudioActorState {
    stream_pair: Option<(OutputStream, OutputStreamHandle)>,
    sink: Option<Sink>,
    fade_out_sink: Option<(Sink, Instant, Duration)>,
    fade_out_initial_vol: f32,
    fade_out_cancel: Option<Arc<AtomicBool>>,
    fade_in: Option<(Instant, Duration)>,
    selected_device_id: Option<String>,
    active_cancel: Option<Arc<AtomicBool>>,
    duration_ms: u64,
    has_track: bool,
    paused: bool,
    stopped: bool,
    volume: f32,
    speed: f32,
}

impl Default for AudioActorState {
    fn default() -> Self {
        Self {
            stream_pair: None,
            sink: None,
            fade_out_sink: None,
            fade_out_initial_vol: 1.0,
            fade_out_cancel: None,
            fade_in: None,
            selected_device_id: None,
            active_cancel: None,
            duration_ms: 0,
            has_track: false,
            paused: false,
            stopped: true,
            volume: 1.0,
            speed: 1.0,
        }
    }
}

type ActiveStreamCancelSlot = Arc<Mutex<Option<Weak<StreamShared>>>>;
type PrebufferSlot = Arc<Mutex<Option<(String, ProgressiveHttpReader)>>>;

/// Pure-Rust desktop [`AudioBackend`] powered by `rodio` + direct `symphonia` decoding (no WebKit/GStreamer).
pub struct DesktopAudioBackend {
    tx: mpsc::Sender<AudioActorCmd>,
    eq_bands: Arc<RwLock<[f32; 5]>>,
    normalization: Arc<AtomicBool>,
    skip_silence: Arc<AtomicBool>,
    crossfade_secs: Arc<AtomicU32>,
    selected_device_id: Arc<RwLock<Option<String>>>,
    active_stream_cancel: ActiveStreamCancelSlot,
    prebuffer: PrebufferSlot,
    client: reqwest::Client,
    rt_handle: Option<tokio::runtime::Handle>,
}

impl DesktopAudioBackend {
    /// Creates a new native desktop audio engine on its own dedicated OS audio thread.
    pub fn new(_app_handle: AppHandle) -> Self {
        let rt_handle = Some(tauri::async_runtime::handle().inner().clone());
        Self::spawn_actor(rt_handle)
    }

    #[cfg(test)]
    pub(crate) fn new_for_test() -> Self {
        Self::spawn_actor(tokio::runtime::Handle::try_current().ok())
    }

    fn spawn_actor(rt_handle: Option<tokio::runtime::Handle>) -> Self {
        let (tx, rx) = mpsc::channel::<AudioActorCmd>();
        let eq_bands = Arc::new(RwLock::new([0.0; 5]));
        let normalization = Arc::new(AtomicBool::new(false));
        let skip_silence = Arc::new(AtomicBool::new(false));
        let crossfade_secs = Arc::new(AtomicU32::new(0));
        let selected_device_id = Arc::new(RwLock::new(None));
        let active_stream_cancel: ActiveStreamCancelSlot = Arc::new(Mutex::new(None));
        let prebuffer: PrebufferSlot = Arc::new(Mutex::new(None));
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let eq_clone = Arc::clone(&eq_bands);
        let norm_clone = Arc::clone(&normalization);
        let skip_clone = Arc::clone(&skip_silence);
        let crossfade_clone = Arc::clone(&crossfade_secs);
        let cancel_slot_clone = Arc::clone(&active_stream_cancel);
        let prebuffer_clone = Arc::clone(&prebuffer);
        let actor_client = client.clone();
        let actor_rt = rt_handle.clone();

        let _ = std::thread::Builder::new()
            .name("agmusic-audio".into())
            .spawn(move || {
                run_audio_actor(
                    rx,
                    eq_clone,
                    norm_clone,
                    skip_clone,
                    crossfade_clone,
                    actor_client,
                    actor_rt,
                    cancel_slot_clone,
                    prebuffer_clone,
                );
            });

        Self {
            tx,
            eq_bands,
            normalization,
            skip_silence,
            crossfade_secs,
            selected_device_id,
            active_stream_cancel,
            prebuffer,
            client,
            rt_handle,
        }
    }

    fn cancel_in_flight_stream(&self) {
        let weak = self
            .active_stream_cancel
            .lock()
            .ok()
            .and_then(|mut g| g.take());
        if let Some(shared) = weak.and_then(|w| w.upgrade()) {
            shared.cancel.store(true, Ordering::Relaxed);
            shared.cvar.notify_all();
        }
    }

    /// Updates the 5-band desktop EQ gains (in dB, clamped to `[-12.0, 12.0]`).
    pub fn set_eq_bands(&self, gains: &[f32]) -> [f32; 5] {
        let mut next = [0.0f32; 5];
        for (i, slot) in next.iter_mut().enumerate() {
            if let Some(&val) = gains.get(i) {
                if val.is_finite() {
                    *slot = val.clamp(-12.0, 12.0);
                }
            }
        }
        if let Ok(mut guard) = self.eq_bands.write() {
            *guard = next;
        }
        next
    }

    /// Returns the active 5-band desktop EQ gains in dB.
    pub fn get_eq_bands(&self) -> [f32; 5] {
        self.eq_bands.read().map(|g| *g).unwrap_or([0.0; 5])
    }

    /// No-op compatibility hook for IPC calls; native timing comes directly from `rodio::Sink`.
    pub fn report_state(&self, _position_ms: u64, _duration_ms: u64, _is_playing: bool, _ended: bool) {}

    async fn send_cmd<T>(
        &self,
        make: impl FnOnce(tokio::sync::oneshot::Sender<AppResult<T>>) -> AudioActorCmd,
    ) -> AppResult<T> {
        let (reply_tx, reply_rx) = tokio::sync::oneshot::channel();
        self.tx
            .send(make(reply_tx))
            .map_err(|_| AppError::Audio("desktop audio actor thread stopped".into()))?;
        reply_rx
            .await
            .map_err(|_| AppError::Audio("desktop audio actor dropped reply".into()))?
    }
}

#[async_trait]
impl AudioBackend for DesktopAudioBackend {
    async fn load_and_play(&self, track: &Track, stream: &AudioStream) -> AppResult<()> {
        self.cancel_in_flight_stream();
        let t = track.clone();
        let s = stream.clone();
        self.send_cmd(|reply| AudioActorCmd::Load {
            track: t,
            stream: s,
            reply,
        })
        .await
    }

    async fn pause(&self) -> AppResult<()> {
        self.send_cmd(|reply| AudioActorCmd::Pause { reply }).await
    }

    async fn resume(&self) -> AppResult<()> {
        self.send_cmd(|reply| AudioActorCmd::Resume { reply }).await
    }

    async fn seek(&self, position_ms: u64) -> AppResult<()> {
        self.send_cmd(|reply| AudioActorCmd::Seek { position_ms, reply })
            .await
    }

    async fn set_volume(&self, volume: f32) -> AppResult<()> {
        self.send_cmd(|reply| AudioActorCmd::SetVolume { volume, reply })
            .await
    }

    async fn stop(&self) -> AppResult<()> {
        self.cancel_in_flight_stream();
        if let Ok(mut guard) = self.prebuffer.lock() {
            *guard = None;
        }
        self.send_cmd(|reply| AudioActorCmd::Stop { reply }).await
    }

    async fn get_snapshot(&self) -> Option<BackendPlaybackSnapshot> {
        let (reply_tx, reply_rx) = tokio::sync::oneshot::channel();
        if self
            .tx
            .send(AudioActorCmd::Snapshot { reply: reply_tx })
            .is_err()
        {
            return None;
        }
        reply_rx.await.ok()
    }

    async fn set_playback_speed(&self, speed: f32) -> AppResult<()> {
        self.send_cmd(|reply| AudioActorCmd::SetSpeed { speed, reply })
            .await
    }

    async fn set_normalization(&self, enabled: bool) -> AppResult<()> {
        self.normalization.store(enabled, Ordering::Relaxed);
        Ok(())
    }

    async fn set_skip_silence(&self, enabled: bool) -> AppResult<()> {
        self.skip_silence.store(enabled, Ordering::Relaxed);
        Ok(())
    }

    async fn set_crossfade_secs(&self, secs: u32) -> AppResult<()> {
        self.crossfade_secs.store(secs.min(12), Ordering::Relaxed);
        Ok(())
    }

    async fn list_output_devices(&self) -> AppResult<Vec<AudioOutputDevice>> {
        let selected = self
            .selected_device_id
            .read()
            .ok()
            .and_then(|g| g.clone());
        tokio::task::spawn_blocking(move || {
            let host = rodio::cpal::default_host();
            let default_name = host
                .default_output_device()
                .and_then(|d| d.name().ok());
            let Ok(devices) = host.output_devices() else {
                return Ok(Vec::new());
            };
            let mut out = Vec::new();
            for dev in devices {
                let Ok(name) = dev.name() else {
                    continue;
                };
                let is_default = default_name.as_deref() == Some(name.as_str());
                let is_active = match selected.as_deref() {
                    Some(sel) => sel == name,
                    None => is_default,
                };
                out.push(AudioOutputDevice {
                    id: name.clone(),
                    kind: classify_desktop_device_kind(&name),
                    name,
                    is_default,
                    is_active,
                });
            }
            Ok(out)
        })
        .await
        .map_err(|err| AppError::Audio(format!("failed to enumerate audio devices: {err}")))?
    }

    async fn set_output_device(&self, device_id: Option<String>) -> AppResult<()> {
        let normalized = device_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let id_for_actor = normalized.clone();
        self.send_cmd(|reply| AudioActorCmd::SetOutputDevice {
            device_id: id_for_actor,
            reply,
        })
        .await?;
        if let Ok(mut guard) = self.selected_device_id.write() {
            *guard = normalized;
        }
        Ok(())
    }

    async fn prebuffer_stream(&self, _track: &Track, stream: &AudioStream) {
        if stream.url.starts_with("file://") {
            return;
        }
        if let Ok(guard) = self.prebuffer.lock() {
            if guard
                .as_ref()
                .is_some_and(|(url, reader)| url == &stream.url && reader.is_ready_for_reuse())
            {
                return;
            }
        }

        let client = self.client.clone();
        let url = stream.url.clone();
        let headers = stream.headers.clone().unwrap_or_default();
        let rt_handle = self
            .rt_handle
            .clone()
            .or_else(|| tokio::runtime::Handle::try_current().ok());
        let prebuffer = Arc::clone(&self.prebuffer);

        let _ = tokio::task::spawn_blocking(move || {
            let cancel = Arc::new(AtomicBool::new(false));
            if let Ok(reader) = ProgressiveHttpReader::open(
                client,
                url.clone(),
                headers,
                cancel,
                rt_handle.as_ref(),
            ) {
                if let Ok(mut guard) = prebuffer.lock() {
                    *guard = Some((url, reader));
                }
            }
        })
        .await;
    }
}

fn guard_actor_op(op: impl FnOnce() -> AppResult<()>) -> AppResult<()> {
    match catch_unwind(AssertUnwindSafe(op)) {
        Ok(res) => res,
        Err(payload) => {
            let msg = if let Some(s) = payload.downcast_ref::<&str>() {
                (*s).to_string()
            } else if let Some(s) = payload.downcast_ref::<String>() {
                s.clone()
            } else {
                "unexpected panic in desktop audio engine".to_string()
            };
            Err(AppError::Audio(format!("desktop audio panic prevented: {msg}")))
        }
    }
}

fn classify_desktop_device_kind(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    if lower.contains("bluez")
        || lower.contains("bluetooth")
        || lower.contains("airpods")
        || lower.contains("headset")
        || lower.contains("headphone")
    {
        "bluetooth".to_string()
    } else if lower.contains("usb") || lower.contains("dac") {
        "usb".to_string()
    } else if lower.contains("hdmi") || lower.contains("displayport") {
        "hdmi".to_string()
    } else {
        "speaker".to_string()
    }
}

fn open_output_stream_pair(
    device_id: Option<&str>,
) -> AppResult<(OutputStream, OutputStreamHandle)> {
    if let Some(target_name) = device_id.map(str::trim).filter(|s| !s.is_empty()) {
        let host = rodio::cpal::default_host();
        let devices = host.output_devices().map_err(|err| {
            AppError::Audio(format!("failed to enumerate audio output devices: {err}"))
        })?;
        for dev in devices {
            if dev.name().ok().as_deref() == Some(target_name) {
                return OutputStream::try_from_device(&dev).map_err(|err| {
                    AppError::Audio(format!(
                        "failed to open audio output device '{target_name}': {err}"
                    ))
                });
            }
        }
        return Err(AppError::Audio(format!(
            "audio output device '{target_name}' not found"
        )));
    }
    OutputStream::try_default().map_err(|err| {
        AppError::Audio(format!("failed to initialize desktop audio output device: {err}"))
    })
}

/// Stops the outgoing crossfade sink without touching the incoming sink's fade-in.
fn finish_fade_out_sink(actor: &mut AudioActorState) {
    if let Some(cancel) = actor.fade_out_cancel.take() {
        cancel.store(true, Ordering::Relaxed);
    }
    if let Some((sink, _, _)) = actor.fade_out_sink.take() {
        sink.stop();
    }
}

/// Aborts any crossfade in progress (outgoing sink stopped, incoming fade-in cancelled).
fn stop_fade_out_sink(actor: &mut AudioActorState) {
    finish_fade_out_sink(actor);
    actor.fade_in = None;
}

/// Applies a new user volume to the actor and the active sink, cancelling any fade-in ramp
/// (which would otherwise keep scaling towards the previous volume).
fn apply_user_volume(actor: &mut AudioActorState, volume: f32) {
    let clamped = volume.clamp(0.0, 1.0);
    actor.volume = clamped;
    actor.fade_in = None;
    if let Some(sink) = &actor.sink {
        sink.set_volume(clamped);
    }
}

fn step_crossfade(actor: &mut AudioActorState) {
    if let Some((ref old_sink, started, dur)) = actor.fade_out_sink {
        let elapsed = started.elapsed();
        let ratio = if dur.is_zero() {
            1.0
        } else {
            (elapsed.as_secs_f32() / dur.as_secs_f32()).clamp(0.0, 1.0)
        };
        if ratio >= 1.0 || old_sink.empty() {
            // Only retire the outgoing sink; the incoming sink's fade-in must keep running until
            // it reaches the user's volume (clearing it here left the new track stuck at a
            // partially ramped volume whenever the old track ended before the fade window).
            finish_fade_out_sink(actor);
        } else {
            old_sink.set_volume(actor.fade_out_initial_vol * (1.0 - ratio));
        }
    }

    if let Some((started, dur)) = actor.fade_in {
        if let Some(ref sink) = actor.sink {
            let elapsed = started.elapsed();
            let ratio = if dur.is_zero() {
                1.0
            } else {
                (elapsed.as_secs_f32() / dur.as_secs_f32()).clamp(0.0, 1.0)
            };
            if ratio >= 1.0 {
                sink.set_volume(actor.volume);
                actor.fade_in = None;
            } else {
                sink.set_volume(actor.volume * (0.1 + 0.9 * ratio));
            }
        } else {
            actor.fade_in = None;
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_audio_actor(
    rx: mpsc::Receiver<AudioActorCmd>,
    eq_bands: Arc<RwLock<[f32; 5]>>,
    normalization: Arc<AtomicBool>,
    skip_silence: Arc<AtomicBool>,
    crossfade_secs: Arc<AtomicU32>,
    client: reqwest::Client,
    rt_handle: Option<tokio::runtime::Handle>,
    active_stream_cancel: ActiveStreamCancelSlot,
    prebuffer: PrebufferSlot,
) {
    let mut actor = AudioActorState::default();

    loop {
        let cmd = if actor.fade_out_sink.is_some() || actor.fade_in.is_some() {
            match rx.recv_timeout(Duration::from_millis(40)) {
                Ok(cmd) => {
                    step_crossfade(&mut actor);
                    cmd
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    step_crossfade(&mut actor);
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        } else {
            match rx.recv() {
                Ok(cmd) => cmd,
                Err(_) => break,
            }
        };

        match cmd {
            AudioActorCmd::Load {
                track,
                stream,
                reply,
            } => {
                let res = guard_actor_op(|| {
                    handle_load(
                        &mut actor,
                        &track,
                        &stream,
                        &eq_bands,
                        &normalization,
                        &skip_silence,
                        &crossfade_secs,
                        &client,
                        rt_handle.as_ref(),
                        &active_stream_cancel,
                        &prebuffer,
                    )
                });
                let _ = reply.send(res);
            }
            AudioActorCmd::Pause { reply } => {
                let res = guard_actor_op(|| {
                    stop_fade_out_sink(&mut actor);
                    if let Some(sink) = &actor.sink {
                        sink.pause();
                        sink.set_volume(actor.volume);
                        actor.paused = true;
                    }
                    Ok(())
                });
                let _ = reply.send(res);
            }
            AudioActorCmd::Resume { reply } => {
                let res = guard_actor_op(|| {
                    if let Some(sink) = &actor.sink {
                        sink.play();
                        actor.paused = false;
                    }
                    Ok(())
                });
                let _ = reply.send(res);
            }
            AudioActorCmd::Seek { position_ms, reply } => {
                let res = guard_actor_op(|| {
                    if let Some(sink) = &actor.sink {
                        sink.try_seek(Duration::from_millis(position_ms))
                            .map_err(|err| AppError::Audio(format!("seek failed: {err:?}")))?;
                    }
                    Ok(())
                });
                let _ = reply.send(res);
            }
            AudioActorCmd::SetVolume { volume, reply } => {
                let res = guard_actor_op(|| {
                    apply_user_volume(&mut actor, volume);
                    Ok(())
                });
                let _ = reply.send(res);
            }
            AudioActorCmd::SetSpeed { speed, reply } => {
                let res = guard_actor_op(|| {
                    let clamped = speed.clamp(0.5, 2.0);
                    actor.speed = clamped;
                    if let Some(sink) = &actor.sink {
                        sink.set_speed(clamped);
                    }
                    Ok(())
                });
                let _ = reply.send(res);
            }
            AudioActorCmd::SetOutputDevice { device_id, reply } => {
                let res = guard_actor_op(|| {
                    let pair = open_output_stream_pair(device_id.as_deref())?;
                    stop_active_sink(&mut actor);
                    stop_fade_out_sink(&mut actor);
                    actor.selected_device_id = device_id;
                    actor.stream_pair = Some(pair);
                    Ok(())
                });
                let _ = reply.send(res);
            }
            AudioActorCmd::Stop { reply } => {
                let res = guard_actor_op(|| {
                    stop_active_sink(&mut actor);
                    stop_fade_out_sink(&mut actor);
                    Ok(())
                });
                let _ = reply.send(res);
            }
            AudioActorCmd::Snapshot { reply } => {
                let snap = catch_unwind(AssertUnwindSafe(|| build_snapshot(&actor)))
                    .unwrap_or_default();
                let _ = reply.send(snap);
            }
        }
    }
}

fn stop_active_sink(actor: &mut AudioActorState) {
    if let Some(cancel) = actor.active_cancel.take() {
        cancel.store(true, Ordering::Relaxed);
    }
    if let Some(sink) = actor.sink.take() {
        sink.stop();
    }
    actor.fade_in = None;
    actor.has_track = false;
    actor.paused = false;
    actor.stopped = true;
    actor.duration_ms = 0;
}

fn build_snapshot(actor: &AudioActorState) -> BackendPlaybackSnapshot {
    let Some(sink) = &actor.sink else {
        return BackendPlaybackSnapshot::default();
    };
    let pos_ms = sink.get_pos().as_millis() as u64;
    let empty = sink.empty();
    let ended = actor.has_track && !actor.stopped && !actor.paused && empty;
    let is_playing = actor.has_track && !actor.stopped && !actor.paused && !empty;

    BackendPlaybackSnapshot {
        position_ms: pos_ms,
        duration_ms: actor.duration_ms,
        is_playing,
        ended,
        pending_action: None,
    }
}

fn ensure_output_handle(actor: &mut AudioActorState) -> AppResult<OutputStreamHandle> {
    if let Some((_, handle)) = &actor.stream_pair {
        return Ok(handle.clone());
    }
    let (stream, handle) = match open_output_stream_pair(actor.selected_device_id.as_deref()) {
        Ok(pair) => pair,
        Err(_) if actor.selected_device_id.is_some() => {
            actor.selected_device_id = None;
            open_output_stream_pair(None)?
        }
        Err(err) => return Err(err),
    };
    actor.stream_pair = Some((stream, handle.clone()));
    Ok(handle)
}

fn extension_hint_from_stream(stream: &AudioStream, file_ext: Option<&str>) -> Option<String> {
    if let Some(ext) = file_ext.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(ext.to_ascii_lowercase());
    }
    let mime = stream.mime_type.to_ascii_lowercase();
    if mime.contains("mp4") || mime.contains("m4a") || mime.contains("aac") {
        Some("m4a".to_string())
    } else if mime.contains("mpeg") || mime.contains("mp3") {
        Some("mp3".to_string())
    } else if mime.contains("flac") {
        Some("flac".to_string())
    } else if mime.contains("ogg") || mime.contains("vorbis") {
        Some("ogg".to_string())
    } else if mime.contains("wav") {
        Some("wav".to_string())
    } else if mime.contains("webm") {
        Some("webm".to_string())
    } else {
        None
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_load(
    actor: &mut AudioActorState,
    track: &Track,
    stream: &AudioStream,
    eq_bands: &Arc<RwLock<[f32; 5]>>,
    normalization: &Arc<AtomicBool>,
    skip_silence: &Arc<AtomicBool>,
    crossfade_secs: &Arc<AtomicU32>,
    client: &reqwest::Client,
    rt_handle: Option<&tokio::runtime::Handle>,
    active_stream_cancel: &ActiveStreamCancelSlot,
    prebuffer: &PrebufferSlot,
) -> AppResult<()> {
    let cf_secs = crossfade_secs.load(Ordering::Relaxed);
    let can_crossfade = cf_secs > 0
        && actor.has_track
        && !actor.paused
        && !actor.stopped
        && actor.sink.as_ref().is_some_and(|s| !s.empty());

    stop_fade_out_sink(actor);
    if !can_crossfade {
        stop_active_sink(actor);
    }
    if let Ok(mut slot) = active_stream_cancel.lock() {
        *slot = None;
    }

    let handle = match ensure_output_handle(actor) {
        Ok(h) => h,
        Err(err) => {
            stop_active_sink(actor);
            return Err(err);
        }
    };
    let sink = match Sink::try_new(&handle) {
        Ok(s) => s,
        Err(err) => {
            stop_active_sink(actor);
            return Err(AppError::Audio(format!("failed to create audio sink: {err}")));
        }
    };
    if can_crossfade {
        sink.set_volume((actor.volume * 0.1).min(actor.volume));
    } else {
        sink.set_volume(actor.volume);
    }
    sink.set_speed(actor.speed);

    let mut cancel = Arc::new(AtomicBool::new(false));
    let src_res = if stream.url.starts_with("file://") {
        let open_local = || -> AppResult<SymphoniaSource> {
            let parsed = url::Url::parse(&stream.url).map_err(|err| {
                AppError::Audio(format!("invalid file URL '{}': {err}", stream.url))
            })?;
            let path = parsed.to_file_path().map_err(|_| {
                AppError::Audio(format!("invalid local file path in '{}'", stream.url))
            })?;
            let ext = path.extension().and_then(|e| e.to_str()).map(str::to_string);
            let file = File::open(&path).map_err(|err| {
                AppError::Audio(format!(
                    "failed to open local audio file '{}': {err}",
                    path.display()
                ))
            })?;
            let hint = extension_hint_from_stream(stream, ext.as_deref());
            SymphoniaSource::new(Box::new(file), hint.as_deref())
        };
        open_local()
    } else {
        let prebuffered = prebuffer.lock().ok().and_then(|mut g| g.take());
        let reader_res = match prebuffered {
            Some((cached_url, r)) if cached_url == stream.url && r.is_ready_for_reuse() => {
                cancel = Arc::clone(&r.shared.cancel);
                if let Ok(mut slot) = active_stream_cancel.lock() {
                    *slot = Some(Arc::downgrade(&r.shared));
                }
                Ok(r)
            }
            _ => {
                let headers = stream.headers.clone().unwrap_or_default();
                ProgressiveHttpReader::open_with_cancel_slot(
                    client.clone(),
                    stream.url.clone(),
                    headers,
                    Arc::clone(&cancel),
                    rt_handle,
                    Some(active_stream_cancel),
                )
            }
        };
        reader_res.and_then(|reader| {
            let hint = extension_hint_from_stream(stream, None);
            SymphoniaSource::new(Box::new(reader), hint.as_deref())
        })
    };

    let symphonia_src = match src_res {
        Ok(src) => src,
        Err(err) => {
            stop_active_sink(actor);
            return Err(err);
        }
    };

    let decoded_total_ms = symphonia_src
        .total_duration()
        .map(|d| d.as_millis() as u64);
    let processed_source = EqNormalizerSource::new(
        symphonia_src,
        Arc::clone(eq_bands),
        Arc::clone(normalization),
    )
    .with_skip_silence(Arc::clone(skip_silence));

    if can_crossfade {
        let dur = Duration::from_secs(u64::from(cf_secs));
        if let Some(old_sink) = actor.sink.take() {
            actor.fade_out_cancel = actor.active_cancel.take();
            actor.fade_out_initial_vol = actor.volume;
            actor.fade_out_sink = Some((old_sink, Instant::now(), dur));
        }
        actor.fade_in = Some((Instant::now(), dur));
    }

    sink.append(processed_source);
    sink.play();

    actor.active_cancel = Some(cancel);
    actor.sink = Some(sink);
    actor.has_track = true;
    actor.paused = false;
    actor.stopped = false;
    actor.duration_ms = decoded_total_ms.filter(|&d| d > 0).unwrap_or(track.duration_ms);
    Ok(())
}

/// Direct Symphonia audio decoder implementing `rodio::Source<Item = f32>` cleanly without panicking.
pub struct SymphoniaSource {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn AudioDecoder>,
    track_id: u32,
    spec: AudioSpec,
    buffer: Vec<f32>,
    offset: usize,
    total_duration: Option<Duration>,
}

impl SymphoniaSource {
    /// Probes and opens `media` as a float-32 `rodio::Source` using `symphonia`.
    pub fn new(media: Box<dyn MediaSource>, ext_hint: Option<&str>) -> AppResult<Self> {
        let mut hint = Hint::new();
        if let Some(ext) = ext_hint {
            hint.with_extension(ext);
        }
        let mss = MediaSourceStream::new(media, Default::default());
        let format_opts = FormatOptions::default();
        let mut format = symphonia::default::get_probe()
            .probe(&hint, mss, format_opts, MetadataOptions::default())
            .map_err(|err| AppError::Audio(format!("unsupported audio format: {err}")))?;

        let selected_track = format
            .default_track(TrackType::Audio)
            .or_else(|| format.first_track_known_codec(TrackType::Audio))
            .ok_or_else(|| AppError::Audio("no supported audio stream found".into()))?;

        let track_id = selected_track.id;
        let codec_params = selected_track
            .codec_params
            .as_ref()
            .and_then(|p| p.audio())
            .ok_or_else(|| AppError::Audio("track does not carry audio codec parameters".into()))?
            .clone();
        let total_duration = selected_track
            .time_base
            .zip(selected_track.duration)
            .and_then(|(tb, d)| tb.calc_duration(d))
            .map(|t| Duration::from_nanos(t.as_nanos().max(0) as u64));

        let mut codecs = CodecRegistry::new();
        symphonia::default::register_enabled_codecs(&mut codecs);
        codecs.register_audio_decoder_at_tier::<symphonia_opus::OpusDecoder>(Tier::Fallback);
        let mut decoder = codecs
            .make_audio_decoder(&codec_params, &AudioDecoderOptions::default())
            .map_err(|err| AppError::Audio(format!("unsupported audio codec: {err}")))?;

        let mut err_count = 0usize;
        let (spec, buffer) = loop {
            let packet = match format.next_packet() {
                Ok(Some(pkt)) => pkt,
                Ok(None) => {
                    return Err(AppError::Audio(
                        "audio stream ended before first decoded frame".into(),
                    ));
                }
                Err(err) => {
                    return Err(AppError::Audio(format!("failed reading audio packet: {err}")));
                }
            };
            if packet.track_id != track_id {
                continue;
            }
            match decoder.decode(&packet) {
                Ok(decoded) if decoded.frames() > 0 => {
                    let spec = decoded.spec().clone();
                    let mut buf = Vec::with_capacity(decoded.samples_interleaved());
                    decoded.copy_to_vec_interleaved::<f32>(&mut buf);
                    break (spec, buf);
                }
                Ok(_) => continue,
                Err(SymphError::DecodeError(msg)) => {
                    err_count += 1;
                    if err_count > MAX_DECODE_ERRORS {
                        return Err(AppError::Audio(format!("audio decode failed: {msg}")));
                    }
                }
                Err(err) => {
                    return Err(AppError::Audio(format!("audio decode failed: {err}")));
                }
            }
        };

        Ok(Self {
            format,
            decoder,
            track_id,
            spec,
            buffer,
            offset: 0,
            total_duration,
        })
    }

    fn decode_next_packet(&mut self) -> bool {
        let mut errs = 0usize;
        loop {
            let packet = match self.format.next_packet() {
                Ok(Some(pkt)) => pkt,
                Ok(None) | Err(_) => return false,
            };
            if packet.track_id != self.track_id {
                continue;
            }
            match self.decoder.decode(&packet) {
                Ok(decoded) if decoded.frames() > 0 => {
                    self.spec = decoded.spec().clone();
                    self.buffer.clear();
                    decoded.copy_to_vec_interleaved::<f32>(&mut self.buffer);
                    self.offset = 0;
                    return true;
                }
                Ok(_) => continue,
                Err(SymphError::DecodeError(_)) => {
                    errs += 1;
                    if errs > MAX_DECODE_ERRORS {
                        return false;
                    }
                }
                Err(_) => return false,
            }
        }
    }
}

impl Iterator for SymphoniaSource {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        loop {
            if self.offset < self.buffer.len() {
                let val = self.buffer[self.offset];
                self.offset += 1;
                return Some(val);
            }
            if !self.decode_next_packet() {
                return None;
            }
        }
    }
}

impl Source for SymphoniaSource {
    fn current_frame_len(&self) -> Option<usize> {
        Some(self.buffer.len().saturating_sub(self.offset))
    }

    fn channels(&self) -> u16 {
        self.spec.channels().count().max(1) as u16
    }

    fn sample_rate(&self) -> u32 {
        self.spec.rate().max(1)
    }

    fn total_duration(&self) -> Option<Duration> {
        self.total_duration
    }

    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        let time = Time::from_millis_u64(pos.as_millis() as u64);
        self.format
            .seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time,
                    track_id: Some(self.track_id),
                },
            )
            .map_err(|_| SeekError::NotSupported {
                underlying_source: "symphonia format seek failed",
            })?;
        self.decoder.reset();
        self.offset = self.buffer.len();
        Ok(())
    }
}

struct StreamBufState {
    written: u64,
    total_len: Option<u64>,
    finished: bool,
    error: Option<String>,
}

struct StreamShared {
    lock: Mutex<StreamBufState>,
    cvar: Condvar,
    cancel: Arc<AtomicBool>,
    temp_path: PathBuf,
}

impl Drop for StreamShared {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
        self.cvar.notify_all();
        if let Err(err) = fs::remove_file(&self.temp_path) {
            if err.kind() != std::io::ErrorKind::NotFound {
                warn!(error = %err, path = %self.temp_path.display(), "failed to clean up temp stream file");
            }
        }
    }
}

/// Progressive disk-backed `MediaSource` fed asynchronously from an HTTP response.
pub struct ProgressiveHttpReader {
    file: File,
    pos: u64,
    shared: Arc<StreamShared>,
}

impl Drop for ProgressiveHttpReader {
    fn drop(&mut self) {
        self.shared.cancel.store(true, Ordering::Relaxed);
        self.shared.cvar.notify_all();
    }
}

impl MediaSource for ProgressiveHttpReader {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        self.shared.lock.lock().ok().and_then(|g| g.total_len)
    }
}

impl ProgressiveHttpReader {
    fn is_ready_for_reuse(&self) -> bool {
        if self.shared.cancel.load(Ordering::Relaxed) {
            return false;
        }
        self.shared
            .lock
            .lock()
            .is_ok_and(|g| !(g.finished && g.written == 0 && g.error.is_some()))
    }

    /// Starts streaming `url` with custom request headers into a temp file and blocks until buffered.
    pub fn open(
        client: reqwest::Client,
        url: String,
        headers: HashMap<String, String>,
        cancel: Arc<AtomicBool>,
        rt_handle: Option<&tokio::runtime::Handle>,
    ) -> AppResult<Self> {
        Self::open_with_cancel_slot(client, url, headers, cancel, rt_handle, None)
    }

    /// Variant of [`Self::open`] that registers its shared state for preemptive cross-thread cancellation.
    fn open_with_cancel_slot(
        client: reqwest::Client,
        url: String,
        headers: HashMap<String, String>,
        cancel: Arc<AtomicBool>,
        rt_handle: Option<&tokio::runtime::Handle>,
        cancel_slot: Option<&ActiveStreamCancelSlot>,
    ) -> AppResult<Self> {
        let temp_path =
            std::env::temp_dir().join(format!("agmusic-stream-{}.tmp", Uuid::new_v4()));
        let writer = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&temp_path)
            .map_err(|err| AppError::Audio(format!("failed to create temp stream file: {err}")))?;
        let reader_file = File::open(&temp_path)
            .map_err(|err| AppError::Audio(format!("failed to open temp stream reader: {err}")))?;

        let googlevideo_clen = parse_googlevideo_clen(&url);
        let initial_total = googlevideo_clen.as_ref().map(|(_, clen)| *clen);

        let shared = Arc::new(StreamShared {
            lock: Mutex::new(StreamBufState {
                written: 0,
                total_len: initial_total,
                finished: false,
                error: None,
            }),
            cvar: Condvar::new(),
            cancel,
            temp_path,
        });

        if let Some(slot) = cancel_slot {
            if let Ok(mut guard) = slot.lock() {
                *guard = Some(Arc::downgrade(&shared));
            }
        }

        let shared_bg = Arc::clone(&shared);
        let task = async move {
            if let Some((base_url, clen)) = googlevideo_clen {
                stream_googlevideo_chunked(
                    &client,
                    &base_url,
                    clen,
                    &headers,
                    writer,
                    &shared_bg,
                )
                .await;
            } else {
                stream_single_http_response(
                    &client,
                    &url,
                    &headers,
                    writer,
                    &shared_bg,
                )
                .await;
            }
        };

        if let Some(handle) = rt_handle {
            handle.spawn(task);
        } else {
            let _ = std::thread::Builder::new()
                .name("agmusic-http-stream".into())
                .spawn(move || {
                    if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                    {
                        rt.block_on(task);
                    }
                });
        }

        let deadline = Instant::now() + STREAM_READY_TIMEOUT;
        let mut guard = shared
            .lock
            .lock()
            .map_err(|_| AppError::Audio("stream buffer lock poisoned".into()))?;
        while guard.written < INITIAL_BUFFER_BYTES
            && !guard.finished
            && !shared.cancel.load(Ordering::Relaxed)
        {
            let now = Instant::now();
            if now >= deadline {
                return Err(AppError::Audio(
                    "timed out waiting for audio stream data".into(),
                ));
            }
            let (next_g, _) = shared
                .cvar
                .wait_timeout(guard, deadline - now)
                .map_err(|_| AppError::Audio("stream wait interrupted".into()))?;
            guard = next_g;
        }

        if shared.cancel.load(Ordering::Relaxed) {
            return Err(AppError::Audio("audio stream cancelled".into()));
        }

        if guard.written == 0 {
            if let Some(err) = guard.error.take() {
                return Err(AppError::Audio(err));
            }
        }
        drop(guard);

        Ok(Self {
            file: reader_file,
            pos: 0,
            shared,
        })
    }
}

pub(crate) fn parse_googlevideo_clen(raw_url: &str) -> Option<(Url, u64)> {
    let url = Url::parse(raw_url).ok()?;
    let host = url.host_str()?;
    if !host.contains("googlevideo.com") {
        return None;
    }
    if url.query_pairs().any(|(k, _)| k == "range") {
        return None;
    }
    let clen = url
        .query_pairs()
        .find(|(k, _)| k == "clen")
        .and_then(|(_, v)| v.parse::<u64>().ok())
        .filter(|&n| n > 0)?;
    Some((url, clen))
}

fn apply_stream_headers(
    mut req: reqwest::RequestBuilder,
    headers: &HashMap<String, String>,
    skip_range: bool,
) -> reqwest::RequestBuilder {
    for (k, v) in headers {
        let lower = k.to_ascii_lowercase();
        if matches!(lower.as_str(), "host" | "connection" | "content-length")
            || (skip_range && lower == "range")
        {
            continue;
        }
        req = req.header(k, v);
    }
    req
}

async fn fetch_googlevideo_stream_chunk(
    client: reqwest::Client,
    chunk_url: Url,
    headers: HashMap<String, String>,
    offset: u64,
    end: u64,
    cancel: Arc<AtomicBool>,
) -> Result<Vec<u8>, String> {
    let mut last_retry_err: Option<String> = None;

    for attempt in 0..STREAM_CHUNK_MAX_ATTEMPTS {
        if cancel.load(Ordering::Relaxed) {
            return Err("audio stream cancelled".to_string());
        }

        let req = apply_stream_headers(client.get(chunk_url.clone()), &headers, true)
            .timeout(STREAM_CHUNK_TIMEOUT);
        let resp = match req.send().await {
            Ok(r) => r,
            Err(err) => {
                last_retry_err = Some(format!("HTTP stream chunk request failed: {err}"));
                if attempt + 1 < STREAM_CHUNK_MAX_ATTEMPTS {
                    tokio::time::sleep(Duration::from_millis(STREAM_CHUNK_RETRY_BACKOFFS_MS[attempt]))
                        .await;
                }
                continue;
            }
        };

        let status = resp.status();
        if matches!(
            status,
            StatusCode::FORBIDDEN
                | StatusCode::UNAUTHORIZED
                | StatusCode::NOT_FOUND
                | StatusCode::GONE
        ) {
            return Err(format!("HTTP stream returned status {status}"));
        }
        if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
            last_retry_err = Some(format!(
                "HTTP stream returned status {status} for range {offset}-{end}"
            ));
            if attempt + 1 < STREAM_CHUNK_MAX_ATTEMPTS {
                tokio::time::sleep(Duration::from_millis(STREAM_CHUNK_RETRY_BACKOFFS_MS[attempt]))
                    .await;
            }
            continue;
        }
        if !status.is_success() {
            return Err(format!("HTTP stream returned status {status}"));
        }

        match tokio::time::timeout(STREAM_CHUNK_TIMEOUT, resp.bytes()).await {
            Ok(Ok(bytes)) if !bytes.is_empty() => return Ok(bytes.to_vec()),
            Ok(Ok(_)) => {
                last_retry_err = Some(format!("empty chunk received at offset {offset}"));
            }
            Ok(Err(err)) => {
                last_retry_err = Some(format!("stream chunk read error: {err}"));
            }
            Err(_) => {
                last_retry_err = Some(format!("timed out reading stream chunk {offset}-{end}"));
            }
        }

        if attempt + 1 < STREAM_CHUNK_MAX_ATTEMPTS {
            tokio::time::sleep(Duration::from_millis(STREAM_CHUNK_RETRY_BACKOFFS_MS[attempt])).await;
        }
    }

    Err(last_retry_err.unwrap_or_else(|| {
        format!("stream chunk failed after {STREAM_CHUNK_MAX_ATTEMPTS} attempts")
    }))
}

async fn stream_googlevideo_chunked(
    client: &reqwest::Client,
    base_url: &Url,
    clen: u64,
    headers: &HashMap<String, String>,
    mut writer: File,
    shared_bg: &Arc<StreamShared>,
) {
    let mut next_spawn_offset = 0u64;
    let mut inflight: VecDeque<tokio::task::JoinHandle<Result<Vec<u8>, String>>> =
        VecDeque::with_capacity(GOOGLEVIDEO_STREAM_PIPELINE);

    let spawn_next = |spawn_off: u64| {
        let end = (spawn_off + GOOGLEVIDEO_STREAM_CHUNK_BYTES - 1).min(clen - 1);
        let mut chunk_url = base_url.clone();
        chunk_url
            .query_pairs_mut()
            .append_pair("range", &format!("{spawn_off}-{end}"));

        let handle = tokio::spawn(fetch_googlevideo_stream_chunk(
            client.clone(),
            chunk_url,
            headers.clone(),
            spawn_off,
            end,
            Arc::clone(&shared_bg.cancel),
        ));
        (end + 1, handle)
    };

    while next_spawn_offset < clen && inflight.len() < GOOGLEVIDEO_STREAM_PIPELINE {
        let (next_off, handle) = spawn_next(next_spawn_offset);
        next_spawn_offset = next_off;
        inflight.push_back(handle);
    }

    while let Some(front) = inflight.pop_front() {
        if shared_bg.cancel.load(Ordering::Relaxed) {
            front.abort();
            for handle in inflight {
                handle.abort();
            }
            mark_stream_cancelled(shared_bg);
            return;
        }

        while next_spawn_offset < clen && inflight.len() + 1 < GOOGLEVIDEO_STREAM_PIPELINE {
            let (next_off, handle) = spawn_next(next_spawn_offset);
            next_spawn_offset = next_off;
            inflight.push_back(handle);
        }

        let buf = match front.await {
            Ok(Ok(buf)) => buf,
            Ok(Err(err)) => {
                for handle in inflight {
                    handle.abort();
                }
                mark_stream_error(shared_bg, err);
                return;
            }
            Err(join_err) => {
                for handle in inflight {
                    handle.abort();
                }
                mark_stream_error(shared_bg, format!("stream chunk task failed: {join_err}"));
                return;
            }
        };

        if let Err(err) = writer.write_all(&buf).and_then(|_| writer.flush()) {
            for handle in inflight {
                handle.abort();
            }
            mark_stream_error(shared_bg, format!("failed writing stream buffer: {err}"));
            return;
        }

        if let Ok(mut g) = shared_bg.lock.lock() {
            g.written += buf.len() as u64;
            shared_bg.cvar.notify_all();
        }
    }

    let _ = writer.flush();
    if let Ok(mut g) = shared_bg.lock.lock() {
        g.total_len = Some(g.written.max(clen));
        g.finished = true;
        shared_bg.cvar.notify_all();
    }
}

async fn stream_single_http_response(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    mut writer: File,
    shared_bg: &Arc<StreamShared>,
) {
    let req = apply_stream_headers(client.get(url), headers, false);
    let resp = match tokio::time::timeout(STREAM_CHUNK_TIMEOUT, req.send()).await {
        Ok(Ok(r)) => r,
        Ok(Err(err)) => {
            mark_stream_error(shared_bg, format!("HTTP stream request failed: {err}"));
            return;
        }
        Err(_) => {
            mark_stream_error(shared_bg, "HTTP stream request timed out".to_string());
            return;
        }
    };

    if !resp.status().is_success() {
        mark_stream_error(
            shared_bg,
            format!("HTTP stream returned status {}", resp.status()),
        );
        return;
    }

    if let Some(len) = resp.content_length() {
        if let Ok(mut g) = shared_bg.lock.lock() {
            g.total_len = Some(len);
            shared_bg.cvar.notify_all();
        }
    }

    let mut resp = resp;
    while !shared_bg.cancel.load(Ordering::Relaxed) {
        match tokio::time::timeout(STREAM_CHUNK_TIMEOUT, resp.chunk()).await {
            Ok(Ok(Some(chunk))) => {
                if let Err(err) = writer.write_all(&chunk) {
                    mark_stream_error(
                        shared_bg,
                        format!("failed writing stream buffer: {err}"),
                    );
                    return;
                }
                if let Ok(mut g) = shared_bg.lock.lock() {
                    g.written += chunk.len() as u64;
                    shared_bg.cvar.notify_all();
                }
            }
            Ok(Ok(None)) => break,
            Ok(Err(err)) => {
                mark_stream_error(shared_bg, format!("stream download error: {err}"));
                return;
            }
            Err(_) => {
                mark_stream_error(shared_bg, "timed out reading stream body".to_string());
                return;
            }
        }
    }

    let _ = writer.flush();
    if let Ok(mut g) = shared_bg.lock.lock() {
        if g.total_len.is_none() {
            g.total_len = Some(g.written);
        }
        g.finished = true;
        shared_bg.cvar.notify_all();
    }
}

fn mark_stream_cancelled(shared: &StreamShared) {
    if let Ok(mut g) = shared.lock.lock() {
        g.finished = true;
        shared.cvar.notify_all();
    }
}

fn mark_stream_error(shared: &StreamShared, msg: String) {
    if let Ok(mut g) = shared.lock.lock() {
        g.error = Some(msg);
        g.finished = true;
        shared.cvar.notify_all();
    }
}

impl Read for ProgressiveHttpReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }

        let mut guard = self
            .shared
            .lock
            .lock()
            .map_err(|_| std::io::Error::other("stream lock poisoned"))?;

        let deadline = Instant::now() + STREAM_IO_TIMEOUT;
        while self.pos >= guard.written
            && !guard.finished
            && !self.shared.cancel.load(Ordering::Relaxed)
        {
            let now = Instant::now();
            if now >= deadline {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "timed out waiting for audio stream data",
                ));
            }
            let (next_g, _) = self
                .shared
                .cvar
                .wait_timeout(guard, deadline - now)
                .map_err(|_| std::io::Error::other("stream wait failed"))?;
            guard = next_g;
        }

        if self.shared.cancel.load(Ordering::Relaxed) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                "audio stream cancelled",
            ));
        }

        if let Some(err) = &guard.error {
            if self.pos >= guard.written {
                return Err(std::io::Error::other(err.clone()));
            }
        }

        if self.pos >= guard.written {
            return Ok(0);
        }

        let avail = (guard.written - self.pos) as usize;
        drop(guard);

        self.file.seek(SeekFrom::Start(self.pos))?;
        let to_read = buf.len().min(avail);
        let n = self.file.read(&mut buf[..to_read])?;
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for ProgressiveHttpReader {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        let mut guard = self
            .shared
            .lock
            .lock()
            .map_err(|_| std::io::Error::other("stream lock poisoned"))?;

        let deadline = Instant::now() + STREAM_IO_TIMEOUT;
        let target: i64 = match pos {
            SeekFrom::Start(p) => p as i64,
            SeekFrom::Current(delta) => (self.pos as i64).saturating_add(delta),
            SeekFrom::End(delta) => {
                while guard.total_len.is_none()
                    && !guard.finished
                    && !self.shared.cancel.load(Ordering::Relaxed)
                {
                    let now = Instant::now();
                    if now >= deadline {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::TimedOut,
                            "timed out waiting for stream length",
                        ));
                    }
                    let (next_g, _) = self
                        .shared
                        .cvar
                        .wait_timeout(guard, deadline - now)
                        .map_err(|_| std::io::Error::other("stream seek wait failed"))?;
                    guard = next_g;
                }
                if self.shared.cancel.load(Ordering::Relaxed) {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::Interrupted,
                        "audio stream cancelled",
                    ));
                }
                let total = guard.total_len.unwrap_or(guard.written) as i64;
                total.saturating_add(delta)
            }
        };

        if target < 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "cannot seek before beginning of stream",
            ));
        }

        let target_u64 = target as u64;
        let forward_deadline = Instant::now() + STREAM_IO_TIMEOUT;
        while target_u64 > guard.written
            && !guard.finished
            && !self.shared.cancel.load(Ordering::Relaxed)
        {
            let now = Instant::now();
            if now >= forward_deadline {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "timed out waiting to seek audio stream",
                ));
            }
            let (next_g, _) = self
                .shared
                .cvar
                .wait_timeout(guard, forward_deadline - now)
                .map_err(|_| std::io::Error::other("stream forward seek failed"))?;
            guard = next_g;
        }

        if self.shared.cancel.load(Ordering::Relaxed) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                "audio stream cancelled",
            ));
        }

        if let Some(err) = &guard.error {
            if target_u64 > guard.written {
                return Err(std::io::Error::other(err.clone()));
            }
        }

        self.pos = target_u64.min(guard.written);
        Ok(self.pos)
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct BiquadCoeffs {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
}

#[derive(Debug, Clone, Copy, Default)]
struct BiquadState {
    z1: f32,
    z2: f32,
}

impl BiquadState {
    #[inline]
    fn process(&mut self, x: f32, c: &BiquadCoeffs) -> f32 {
        let y = c.b0 * x + self.z1;
        self.z1 = c.b1 * x - c.a1 * y + self.z2;
        self.z2 = c.b2 * x - c.a2 * y;
        y
    }
}

fn compute_biquad_coeffs(band_idx: usize, freq_hz: f32, gain_db: f32, sample_rate: f32) -> BiquadCoeffs {
    if gain_db.abs() < 0.01 || sample_rate <= 0.0 || freq_hz >= sample_rate * 0.48 {
        return BiquadCoeffs {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
        };
    }

    let a = 10.0f32.powf(gain_db / 40.0);
    let w0 = 2.0 * PI * freq_hz / sample_rate;
    let cos_w0 = w0.cos();
    let sin_w0 = w0.sin();

    let (b0, b1, b2, a0, a1, a2) = if band_idx == 0 {
        let alpha = sin_w0 * 0.5 * 2.0f32.sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        (
            a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
            2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0),
            a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
            (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
            -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0),
            (a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
        )
    } else if band_idx == EQ_BAND_FREQUENCIES.len() - 1 {
        let alpha = sin_w0 * 0.5 * 2.0f32.sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        (
            a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
            -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0),
            a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
            (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
            2.0 * ((a - 1.0) - (a + 1.0) * cos_w0),
            (a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
        )
    } else {
        let alpha = sin_w0 / 2.0;
        (
            1.0 + alpha * a,
            -2.0 * cos_w0,
            1.0 - alpha * a,
            1.0 + alpha / a,
            -2.0 * cos_w0,
            1.0 - alpha / a,
        )
    };

    BiquadCoeffs {
        b0: b0 / a0,
        b1: b1 / a0,
        b2: b2 / a0,
        a1: a1 / a0,
        a2: a2 / a0,
    }
}

/// 5-band biquad EQ + soft-knee loudness normalizer + silence skipper wrapping any `rodio::Source<Item = f32>`.
pub struct EqNormalizerSource<S> {
    inner: S,
    eq_bands: Arc<RwLock<[f32; 5]>>,
    normalization: Arc<AtomicBool>,
    skip_silence: Arc<AtomicBool>,
    cached_gains: [f32; 5],
    cached_rate: u32,
    coeffs: [BiquadCoeffs; 5],
    channel_states: Vec<[BiquadState; 5]>,
    channel_idx: usize,
    sample_counter: u32,
    consecutive_silent_samples: usize,
    pending_frame: VecDeque<f32>,
    env: f32,
}

impl<S: Source<Item = f32>> EqNormalizerSource<S> {
    /// Creates an equalizer + normalizer source adapter reading live EQ/normalization controls.
    pub fn new(
        inner: S,
        eq_bands: Arc<RwLock<[f32; 5]>>,
        normalization: Arc<AtomicBool>,
    ) -> Self {
        let channels = inner.channels().max(1) as usize;
        let rate = inner.sample_rate().max(1);
        let initial_gains = eq_bands.read().map(|g| *g).unwrap_or([0.0; 5]);
        let mut coeffs = [BiquadCoeffs::default(); 5];
        for (i, c) in coeffs.iter_mut().enumerate() {
            *c = compute_biquad_coeffs(i, EQ_BAND_FREQUENCIES[i], initial_gains[i], rate as f32);
        }

        Self {
            inner,
            eq_bands,
            normalization,
            skip_silence: Arc::new(AtomicBool::new(false)),
            cached_gains: initial_gains,
            cached_rate: rate,
            coeffs,
            channel_states: vec![[BiquadState::default(); 5]; channels],
            channel_idx: 0,
            sample_counter: 0,
            consecutive_silent_samples: 0,
            pending_frame: VecDeque::with_capacity(channels),
            env: 0.0,
        }
    }

    /// Attaches a live `skip_silence` atomic toggle to this audio source.
    pub fn with_skip_silence(mut self, skip_silence: Arc<AtomicBool>) -> Self {
        self.skip_silence = skip_silence;
        self
    }

    fn refresh_coeffs_if_needed(&mut self, rate: u32) {
        let gains = self.eq_bands.read().map(|g| *g).unwrap_or(self.cached_gains);
        if rate != self.cached_rate || gains != self.cached_gains {
            self.cached_rate = rate;
            self.cached_gains = gains;
            for (i, c) in self.coeffs.iter_mut().enumerate() {
                *c = compute_biquad_coeffs(i, EQ_BAND_FREQUENCIES[i], gains[i], rate as f32);
            }
        }
    }

    fn next_raw_sample(&mut self, rate: u32, channels: usize) -> Option<f32> {
        if let Some(buffered) = self.pending_frame.pop_front() {
            return Some(buffered);
        }

        let sample = self.inner.next()?;
        if sample.abs() < SILENCE_THRESHOLD {
            self.consecutive_silent_samples = self.consecutive_silent_samples.saturating_add(1);
        } else {
            self.consecutive_silent_samples = 0;
            return Some(sample);
        }

        let min_silence_samples = (rate as usize).saturating_mul(channels) / 4;
        if min_silence_samples == 0
            || self.consecutive_silent_samples < min_silence_samples
            || !self.skip_silence.load(Ordering::Relaxed)
            || self.channel_idx != 0
        {
            return Some(sample);
        }

        // Current sample at channel 0 is silent; complete its frame first to preserve L/R alignment.
        let mut frame = Vec::with_capacity(channels);
        frame.push(sample);
        for _ in 1..channels {
            let Some(s) = self.inner.next() else {
                for rem in frame.into_iter().skip(1) {
                    self.pending_frame.push_back(rem);
                }
                return Some(sample);
            };
            frame.push(s);
        }
        if frame.iter().any(|s| s.abs() >= SILENCE_THRESHOLD) {
            self.consecutive_silent_samples = 0;
            let first = frame[0];
            for rem in frame.into_iter().skip(1) {
                self.pending_frame.push_back(rem);
            }
            return Some(first);
        }

        // Skip silent frames up to 1s (sample_rate * channels) per callback to stay realtime-safe.
        let max_skip_samples = (rate as usize).saturating_mul(channels).max(channels);
        let mut skipped = channels;
        while skipped < max_skip_samples {
            frame.clear();
            for _ in 0..channels {
                let Some(s) = self.inner.next() else {
                    return None;
                };
                frame.push(s);
            }
            if frame.iter().any(|s| s.abs() >= SILENCE_THRESHOLD) {
                self.consecutive_silent_samples = 0;
                let first = frame[0];
                for rem in frame.into_iter().skip(1) {
                    self.pending_frame.push_back(rem);
                }
                return Some(first);
            }
            skipped += channels;
        }

        let first = frame[0];
        for rem in frame.into_iter().skip(1) {
            self.pending_frame.push_back(rem);
        }
        Some(first)
    }
}

impl<S: Source<Item = f32>> Iterator for EqNormalizerSource<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        let channels = self.inner.channels().max(1) as usize;
        if self.channel_states.len() != channels {
            self.channel_states.resize(channels, [BiquadState::default(); 5]);
        }

        let rate = self.inner.sample_rate().max(1);
        if self.sample_counter == 0 {
            self.refresh_coeffs_if_needed(rate);
        }
        self.sample_counter = (self.sample_counter + 1) & 127;

        let mut sample = self.next_raw_sample(rate, channels)?;

        let ch = self.channel_idx % channels;
        self.channel_idx = (ch + 1) % channels;

        let states = &mut self.channel_states[ch];
        for band in 0..5 {
            sample = states[band].process(sample, &self.coeffs[band]);
        }

        if self.normalization.load(Ordering::Relaxed) {
            let abs = sample.abs();
            if abs > self.env {
                self.env = 0.01 * abs + 0.99 * self.env;
            } else {
                self.env = 0.0005 * abs + 0.9995 * self.env;
            }
            if self.env > 0.25 {
                let target_gain = 0.25 / self.env + 0.25 * (1.0 - 0.25 / self.env);
                sample *= target_gain;
            }
            sample = (sample * 1.15).clamp(-0.98, 0.98);
        }

        Some(sample)
    }
}

impl<S: Source<Item = f32>> Source for EqNormalizerSource<S> {
    fn current_frame_len(&self) -> Option<usize> {
        self.inner.current_frame_len()
    }

    fn channels(&self) -> u16 {
        self.inner.channels()
    }

    fn sample_rate(&self) -> u32 {
        self.inner.sample_rate()
    }

    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }

    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        self.inner.try_seek(pos)?;
        for ch_state in &mut self.channel_states {
            *ch_state = [BiquadState::default(); 5];
        }
        self.channel_idx = 0;
        self.consecutive_silent_samples = 0;
        self.pending_frame.clear();
        self.env = 0.0;
        Ok(())
    }
}

#[cfg(test)]
mod tests {

    fn idle_sink(volume: f32) -> Sink {
        let (sink, _out) = Sink::new_idle();
        sink.set_volume(volume);
        sink
    }

    /// Crossfade where the outgoing track ends early: the incoming sink must still ramp to the
    /// user's volume instead of being stranded at a partially faded level.
    #[test]
    fn fade_in_completes_when_outgoing_sink_ends_early() {
        let mut actor = AudioActorState {
            volume: 0.8,
            ..AudioActorState::default()
        };
        let dur = Duration::from_millis(200);
        // Idle sinks report `empty()`, i.e. the outgoing track already finished.
        actor.fade_out_sink = Some((idle_sink(0.8), Instant::now(), dur));
        actor.fade_out_initial_vol = 0.8;
        actor.sink = Some(idle_sink(0.08));
        actor.fade_in = Some((Instant::now(), dur));

        step_crossfade(&mut actor);
        assert!(actor.fade_out_sink.is_none());
        assert!(actor.fade_in.is_some(), "fade-in must outlive the outgoing sink");

        std::thread::sleep(dur + Duration::from_millis(50));
        step_crossfade(&mut actor);
        assert!(actor.fade_in.is_none());
        let vol = actor.sink.as_ref().unwrap().volume();
        assert!((vol - 0.8).abs() < 1e-6, "got {vol}");
    }

    /// A volume change (slider or phone remote) mid-crossfade must stick on the incoming sink and
    /// for every later load (which reads `actor.volume`).
    #[test]
    fn volume_change_during_crossfade_is_not_overridden() {
        let mut actor = AudioActorState {
            volume: 0.3,
            ..AudioActorState::default()
        };
        let dur = Duration::from_millis(100);
        actor.fade_out_sink = Some((idle_sink(0.3), Instant::now(), dur));
        actor.sink = Some(idle_sink(0.03));
        actor.fade_in = Some((Instant::now(), dur));

        apply_user_volume(&mut actor, 0.9);
        std::thread::sleep(dur + Duration::from_millis(30));
        step_crossfade(&mut actor);
        assert!((actor.volume - 0.9).abs() < 1e-6);
        assert!((actor.sink.as_ref().unwrap().volume() - 0.9).abs() < 1e-6);
        assert!(actor.fade_out_sink.is_none());
    }
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    struct SineSource {
        freq: f32,
        sample_rate: u32,
        idx: usize,
        len: usize,
    }

    impl Iterator for SineSource {
        type Item = f32;
        fn next(&mut self) -> Option<f32> {
            if self.idx >= self.len {
                return None;
            }
            let t = self.idx as f32 / self.sample_rate as f32;
            self.idx += 1;
            Some((2.0 * PI * self.freq * t).sin() * 0.4)
        }
    }

    impl Source for SineSource {
        fn current_frame_len(&self) -> Option<usize> {
            None
        }
        fn channels(&self) -> u16 {
            1
        }
        fn sample_rate(&self) -> u32 {
            self.sample_rate
        }
        fn total_duration(&self) -> Option<Duration> {
            Some(Duration::from_secs_f32(self.len as f32 / self.sample_rate as f32))
        }
    }

    fn build_test_wav_bytes(sample_rate: u32, samples: &[i16]) -> Vec<u8> {
        let data_len = (samples.len() * 2) as u32;
        let riff_len = 36 + data_len;
        let mut buf = Vec::with_capacity(44 + data_len as usize);
        buf.extend_from_slice(b"RIFF");
        buf.extend_from_slice(&riff_len.to_le_bytes());
        buf.extend_from_slice(b"WAVE");
        buf.extend_from_slice(b"fmt ");
        buf.extend_from_slice(&16u32.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes());
        buf.extend_from_slice(&sample_rate.to_le_bytes());
        buf.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        buf.extend_from_slice(&2u16.to_le_bytes());
        buf.extend_from_slice(&16u16.to_le_bytes());
        buf.extend_from_slice(b"data");
        buf.extend_from_slice(&data_len.to_le_bytes());
        for &s in samples {
            buf.extend_from_slice(&s.to_le_bytes());
        }
        buf
    }

    #[test]
    fn symphonia_source_decodes_seeks_and_rejects_corrupt_data_without_panic() {
        let dir = std::env::temp_dir().join(format!("agmusic-symph-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        let bad_path = dir.join("bad.m4a");
        fs::write(&bad_path, b"not a valid audio stream").unwrap();
        let bad_file = File::open(&bad_path).unwrap();
        assert!(SymphoniaSource::new(Box::new(bad_file), Some("m4a")).is_err());

        let wav_path = dir.join("tone.wav");
        let pcm: Vec<i16> = (0..8000)
            .map(|i| ((i as f32 * 0.05).sin() * 12000.0) as i16)
            .collect();
        fs::write(&wav_path, build_test_wav_bytes(16000, &pcm)).unwrap();
        let wav_file = File::open(&wav_path).unwrap();
        let mut src = SymphoniaSource::new(Box::new(wav_file), Some("wav")).unwrap();
        assert_eq!(src.channels(), 1);
        assert_eq!(src.sample_rate(), 16000);
        assert!(src.try_seek(Duration::from_millis(100)).is_ok());
        assert!(src.next().is_some());

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn actor_remains_alive_after_load_failure() {
        let backend = DesktopAudioBackend::new_for_test();
        let track = Track {
            id: "bad-1".into(),
            plugin_id: "local".into(),
            title: "Bad".into(),
            artists: vec!["Artist".into()],
            album: None,
            album_id: None,
            duration_ms: 1000,
            isrc: None,
            artwork_url: None,
            explicit: None,
        };
        let stream = AudioStream {
            url: "file:///nonexistent_agmusic_test_file.m4a".into(),
            mime_type: "audio/mp4".into(),
            bitrate: 128,
            expires_at: None,
            headers: None,
            resolver_plugin_id: "local".into(),
            resolved_track_id: Some("bad-1".into()),
        };

        let first = backend.load_and_play(&track, &stream).await;
        assert!(first.is_err());
        let snap = backend.get_snapshot().await;
        assert!(snap.is_some());
    }

    #[test]
    fn eq_bands_clamp_safely_and_boost_low_frequencies() {
        let backend = DesktopAudioBackend::new_for_test();
        let clamped = backend.set_eq_bands(&[20.0, -25.0, 3.0, 0.0, f32::NAN]);
        assert_eq!(clamped, [12.0, -12.0, 3.0, 0.0, 0.0]);
        assert_eq!(backend.get_eq_bands(), [12.0, -12.0, 3.0, 0.0, 0.0]);

        let flat_eq = Arc::new(RwLock::new([0.0; 5]));
        let boost_eq = Arc::new(RwLock::new([9.0, 0.0, 0.0, 0.0, 0.0]));
        let norm = Arc::new(AtomicBool::new(false));

        let flat_rms: f32 = EqNormalizerSource::new(
            SineSource {
                freq: 60.0,
                sample_rate: 44100,
                idx: 0,
                len: 2000,
            },
            flat_eq,
            Arc::clone(&norm),
        )
        .map(|s| s * s)
        .sum::<f32>()
        .sqrt();

        let boosted_rms: f32 = EqNormalizerSource::new(
            SineSource {
                freq: 60.0,
                sample_rate: 44100,
                idx: 0,
                len: 2000,
            },
            boost_eq,
            norm,
        )
        .map(|s| s * s)
        .sum::<f32>()
        .sqrt();

        assert!(boosted_rms > flat_rms * 1.4);
    }

    #[test]
    fn eq_normalizer_limits_loud_peaks_when_enabled() {
        let eq = Arc::new(RwLock::new([12.0, 0.0, 0.0, 0.0, 0.0]));
        let norm = Arc::new(AtomicBool::new(true));
        let max_sample = EqNormalizerSource::new(
            SineSource {
                freq: 60.0,
                sample_rate: 44100,
                idx: 0,
                len: 4000,
            },
            eq,
            norm,
        )
        .map(f32::abs)
        .fold(0.0f32, f32::max);

        assert!(max_sample <= 0.98);
        assert!(max_sample > 0.1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn progressive_http_reader_reads_seeks_and_cleans_up_temp_file() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let payload = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".to_vec();
        let expected = payload.clone();

        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req_buf = [0u8; 512];
            let _ = sock.read(&mut req_buf).await;
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                payload.len()
            );
            sock.write_all(header.as_bytes()).await.unwrap();
            sock.write_all(&payload).await.unwrap();
        });

        let client = reqwest::Client::new();
        let cancel = Arc::new(AtomicBool::new(false));
        let handle = tokio::runtime::Handle::current();
        let url = format!("http://{addr}/audio.m4a");

        tokio::task::spawn_blocking(move || {
            let mut reader = ProgressiveHttpReader::open(
                client,
                url,
                HashMap::new(),
                cancel,
                Some(&handle),
            )
            .unwrap();

            let temp_path = reader.shared.temp_path.clone();
            assert!(temp_path.exists());

            let mut all = Vec::new();
            reader.read_to_end(&mut all).unwrap();
            assert_eq!(all, expected);

            reader.seek(SeekFrom::Start(26)).unwrap();
            let mut tail = [0u8; 10];
            reader.read_exact(&mut tail).unwrap();
            assert_eq!(&tail, b"0123456789");

            drop(reader);
            for _ in 0..20 {
                if !temp_path.exists() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            assert!(!temp_path.exists());
        })
        .await
        .unwrap();
    }

    #[test]
    fn parse_googlevideo_clen_extracts_clen_and_skips_existing_range() {
        let url = "https://rr3---sn-4g5e6nsz.googlevideo.com/videoplayback?itag=140&clen=3548217&mime=audio%2Fmp4";
        let (parsed, clen) = parse_googlevideo_clen(url).expect("should parse googlevideo clen");
        assert_eq!(clen, 3_548_217);
        assert_eq!(parsed.host_str(), Some("rr3---sn-4g5e6nsz.googlevideo.com"));

        let with_range = "https://rr3---sn-4g5e6nsz.googlevideo.com/videoplayback?itag=140&clen=3548217&range=0-100";
        assert!(parse_googlevideo_clen(with_range).is_none());

        let other_host = "https://example.com/audio.m4a?clen=3548217";
        assert!(parse_googlevideo_clen(other_host).is_none());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn progressive_http_reader_cancels_promptly_when_stalled() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req_buf = [0u8; 512];
            let _ = sock.read(&mut req_buf).await;
            // Declare a large Content-Length and send 70 KB (enough for INITIAL_BUFFER_BYTES),
            // then hold the socket open without sending the rest so seeking forward would stall.
            let initial = vec![b'A'; 70 * 1024];
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                512 * 1024
            );
            let _ = sock.write_all(header.as_bytes()).await;
            let _ = sock.write_all(&initial).await;
            tokio::time::sleep(Duration::from_secs(30)).await;
        });

        let client = reqwest::Client::new();
        let cancel = Arc::new(AtomicBool::new(false));
        let handle = tokio::runtime::Handle::current();
        let url = format!("http://{addr}/stalled.m4a");

        let slot: ActiveStreamCancelSlot = Arc::new(Mutex::new(None));
        let slot_for_task = Arc::clone(&slot);
        let cancel_reader = Arc::clone(&cancel);

        let read_task = tokio::task::spawn_blocking(move || {
            let mut reader = ProgressiveHttpReader::open_with_cancel_slot(
                client,
                url,
                HashMap::new(),
                cancel_reader,
                Some(&handle),
                Some(&slot_for_task),
            )
            .unwrap();
            // Seeking past 70 KB blocks until cancelled via slot.
            reader.seek(SeekFrom::Start(200 * 1024))
        });

        // Wait briefly for reader to register in slot, then cancel preemptively.
        for _ in 0..50 {
            if slot.lock().unwrap().is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
        if let Some(shared) = slot.lock().unwrap().take().and_then(|w| w.upgrade()) {
            shared.cancel.store(true, Ordering::Relaxed);
            shared.cvar.notify_all();
        }

        let err = tokio::time::timeout(Duration::from_secs(2), read_task)
            .await
            .expect("stalled seek must unblock promptly after cancel")
            .unwrap()
            .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::Interrupted);
    }

    struct VecSource {
        samples: Vec<f32>,
        idx: usize,
        channels: u16,
        sample_rate: u32,
    }

    impl Iterator for VecSource {
        type Item = f32;
        fn next(&mut self) -> Option<f32> {
            let val = self.samples.get(self.idx).copied()?;
            self.idx += 1;
            Some(val)
        }
    }

    impl Source for VecSource {
        fn current_frame_len(&self) -> Option<usize> {
            None
        }
        fn channels(&self) -> u16 {
            self.channels
        }
        fn sample_rate(&self) -> u32 {
            self.sample_rate
        }
        fn total_duration(&self) -> Option<Duration> {
            None
        }
    }

    #[test]
    fn skip_silence_skips_sustained_silence_and_preserves_audio() {
        let rate = 8000u32;
        let mut samples = Vec::new();
        // 200ms loud audio
        samples.extend(std::iter::repeat_n(0.4f32, 1600));
        // 1250ms silence (> 250ms threshold)
        samples.extend(std::iter::repeat_n(0.0f32, 10000));
        // 200ms loud audio
        samples.extend(std::iter::repeat_n(0.4f32, 1600));

        let total_input = samples.len();
        let eq = Arc::new(RwLock::new([0.0; 5]));
        let norm = Arc::new(AtomicBool::new(false));
        let skip = Arc::new(AtomicBool::new(true));

        let out: Vec<f32> = EqNormalizerSource::new(
            VecSource {
                samples,
                idx: 0,
                channels: 1,
                sample_rate: rate,
            },
            eq,
            norm,
        )
        .with_skip_silence(skip)
        .collect();

        // Expect ~250ms (2000 samples) + ~200ms*2 loud = ~5200 samples, far less than 13200
        assert!(out.len() < total_input - 7000, "got {} samples", out.len());
        assert!(out.iter().filter(|&&s| s.abs() > 0.2).count() >= 3000);
    }
}
