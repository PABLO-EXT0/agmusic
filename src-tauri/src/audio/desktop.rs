use std::collections::HashMap;
use std::f32::consts::PI;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, RwLock};
use std::time::Duration;

use agmusic_plugin_api::{AudioStream, Track};
use async_trait::async_trait;
use rodio::source::SeekError;
use rodio::{Decoder, OutputStream, OutputStreamHandle, Sink, Source};
use tauri::AppHandle;
use tracing::warn;
use uuid::Uuid;

use crate::audio::controller::BackendPlaybackSnapshot;
use crate::audio::AudioBackend;
use crate::error::{AppError, AppResult};

pub const EQ_BAND_FREQUENCIES: [f32; 5] = [60.0, 230.0, 910.0, 3600.0, 14000.0];
const INITIAL_BUFFER_BYTES: u64 = 64 * 1024;
const STREAM_READY_TIMEOUT: Duration = Duration::from_secs(20);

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

/// Pure-Rust desktop [`AudioBackend`] powered by `rodio` + `symphonia` (no WebKit/GStreamer).
pub struct DesktopAudioBackend {
    tx: mpsc::Sender<AudioActorCmd>,
    eq_bands: Arc<RwLock<[f32; 5]>>,
    normalization: Arc<AtomicBool>,
}

impl DesktopAudioBackend {
    /// Creates a new native desktop audio engine on its own dedicated OS audio thread.
    pub fn new(_app_handle: AppHandle) -> Self {
        Self::spawn_actor()
    }

    #[cfg(test)]
    pub(crate) fn new_for_test() -> Self {
        Self::spawn_actor()
    }

    fn spawn_actor() -> Self {
        let (tx, rx) = mpsc::channel::<AudioActorCmd>();
        let eq_bands = Arc::new(RwLock::new([0.0; 5]));
        let normalization = Arc::new(AtomicBool::new(false));
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let rt_handle = tokio::runtime::Handle::try_current().ok();

        let eq_clone = Arc::clone(&eq_bands);
        let norm_clone = Arc::clone(&normalization);

        let _ = std::thread::Builder::new()
            .name("agmusic-audio".into())
            .spawn(move || {
                run_audio_actor(rx, eq_clone, norm_clone, client, rt_handle);
            });

        Self {
            tx,
            eq_bands,
            normalization,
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
}

fn run_audio_actor(
    rx: mpsc::Receiver<AudioActorCmd>,
    eq_bands: Arc<RwLock<[f32; 5]>>,
    normalization: Arc<AtomicBool>,
    client: reqwest::Client,
    rt_handle: Option<tokio::runtime::Handle>,
) {
    let mut actor = AudioActorState::default();

    while let Ok(cmd) = rx.recv() {
        match cmd {
            AudioActorCmd::Load {
                track,
                stream,
                reply,
            } => {
                let res = handle_load(
                    &mut actor,
                    &track,
                    &stream,
                    &eq_bands,
                    &normalization,
                    &client,
                    rt_handle.as_ref(),
                );
                let _ = reply.send(res);
            }
            AudioActorCmd::Pause { reply } => {
                if let Some(sink) = &actor.sink {
                    sink.pause();
                    actor.paused = true;
                }
                let _ = reply.send(Ok(()));
            }
            AudioActorCmd::Resume { reply } => {
                if let Some(sink) = &actor.sink {
                    sink.play();
                    actor.paused = false;
                }
                let _ = reply.send(Ok(()));
            }
            AudioActorCmd::Seek { position_ms, reply } => {
                let res = if let Some(sink) = &actor.sink {
                    sink.try_seek(Duration::from_millis(position_ms))
                        .map_err(|err| AppError::Audio(format!("seek failed: {err:?}")))
                } else {
                    Ok(())
                };
                let _ = reply.send(res);
            }
            AudioActorCmd::SetVolume { volume, reply } => {
                let clamped = volume.clamp(0.0, 1.0);
                actor.volume = clamped;
                if let Some(sink) = &actor.sink {
                    sink.set_volume(clamped);
                }
                let _ = reply.send(Ok(()));
            }
            AudioActorCmd::SetSpeed { speed, reply } => {
                let clamped = speed.clamp(0.5, 2.0);
                actor.speed = clamped;
                if let Some(sink) = &actor.sink {
                    sink.set_speed(clamped);
                }
                let _ = reply.send(Ok(()));
            }
            AudioActorCmd::Stop { reply } => {
                stop_active_sink(&mut actor);
                let _ = reply.send(Ok(()));
            }
            AudioActorCmd::Snapshot { reply } => {
                let snap = build_snapshot(&actor);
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
    let (stream, handle) = OutputStream::try_default().map_err(|err| {
        AppError::Audio(format!("failed to initialize desktop audio output device: {err}"))
    })?;
    actor.stream_pair = Some((stream, handle.clone()));
    Ok(handle)
}

fn handle_load(
    actor: &mut AudioActorState,
    track: &Track,
    stream: &AudioStream,
    eq_bands: &Arc<RwLock<[f32; 5]>>,
    normalization: &Arc<AtomicBool>,
    client: &reqwest::Client,
    rt_handle: Option<&tokio::runtime::Handle>,
) -> AppResult<()> {
    stop_active_sink(actor);

    let handle = ensure_output_handle(actor)?;
    let sink = Sink::try_new(&handle)
        .map_err(|err| AppError::Audio(format!("failed to create audio sink: {err}")))?;
    sink.set_volume(actor.volume);
    sink.set_speed(actor.speed);

    let cancel = Arc::new(AtomicBool::new(false));
    let (decoded_total_ms, processed_source): (Option<u64>, EqNormalizerSource<Box<dyn Source<Item = f32> + Send>>) =
        if stream.url.starts_with("file://") {
            let parsed = url::Url::parse(&stream.url).map_err(|err| {
                AppError::Audio(format!("invalid file URL '{}': {err}", stream.url))
            })?;
            let path = parsed.to_file_path().map_err(|_| {
                AppError::Audio(format!("invalid local file path in '{}'", stream.url))
            })?;
            let file = File::open(&path).map_err(|err| {
                AppError::Audio(format!("failed to open local audio file '{}': {err}", path.display()))
            })?;
            let decoder = Decoder::new(BufReader::new(file)).map_err(|err| {
                AppError::Audio(format!("failed to decode '{}': {err}", path.display()))
            })?;
            let dur = decoder.total_duration().map(|d| d.as_millis() as u64);
            let boxed: Box<dyn Source<Item = f32> + Send> = Box::new(decoder.convert_samples::<f32>());
            (
                dur,
                EqNormalizerSource::new(boxed, Arc::clone(eq_bands), Arc::clone(normalization)),
            )
        } else {
            let headers = stream.headers.clone().unwrap_or_default();
            let reader = ProgressiveHttpReader::open(
                client.clone(),
                stream.url.clone(),
                headers,
                Arc::clone(&cancel),
                rt_handle,
            )?;
            let decoder = Decoder::new(reader).map_err(|err| {
                AppError::Audio(format!("failed to decode remote audio stream: {err}"))
            })?;
            let dur = decoder.total_duration().map(|d| d.as_millis() as u64);
            let boxed: Box<dyn Source<Item = f32> + Send> = Box::new(decoder.convert_samples::<f32>());
            (
                dur,
                EqNormalizerSource::new(boxed, Arc::clone(eq_bands), Arc::clone(normalization)),
            )
        };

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

/// Progressive disk-backed `Read + Seek` stream fed asynchronously from an HTTP response.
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

impl ProgressiveHttpReader {
    /// Starts streaming `url` with custom request headers into a temp file and blocks until buffered.
    pub fn open(
        client: reqwest::Client,
        url: String,
        headers: HashMap<String, String>,
        cancel: Arc<AtomicBool>,
        rt_handle: Option<&tokio::runtime::Handle>,
    ) -> AppResult<Self> {
        let temp_path =
            std::env::temp_dir().join(format!("agmusic-stream-{}.tmp", Uuid::new_v4()));
        let mut writer = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&temp_path)
            .map_err(|err| AppError::Audio(format!("failed to create temp stream file: {err}")))?;
        let reader_file = File::open(&temp_path)
            .map_err(|err| AppError::Audio(format!("failed to open temp stream reader: {err}")))?;

        let shared = Arc::new(StreamShared {
            lock: Mutex::new(StreamBufState {
                written: 0,
                total_len: None,
                finished: false,
                error: None,
            }),
            cvar: Condvar::new(),
            cancel,
            temp_path,
        });

        let shared_bg = Arc::clone(&shared);
        let task = async move {
            let mut req = client.get(&url);
            for (k, v) in &headers {
                let lower = k.to_ascii_lowercase();
                if matches!(lower.as_str(), "host" | "connection" | "content-length") {
                    continue;
                }
                req = req.header(k, v);
            }

            let resp = match req.send().await {
                Ok(r) => r,
                Err(err) => {
                    mark_stream_error(&shared_bg, format!("HTTP stream request failed: {err}"));
                    return;
                }
            };

            if !resp.status().is_success() {
                mark_stream_error(
                    &shared_bg,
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
                match resp.chunk().await {
                    Ok(Some(chunk)) => {
                        if let Err(err) = writer.write_all(&chunk) {
                            mark_stream_error(
                                &shared_bg,
                                format!("failed writing stream buffer: {err}"),
                            );
                            return;
                        }
                        if let Ok(mut g) = shared_bg.lock.lock() {
                            g.written += chunk.len() as u64;
                            shared_bg.cvar.notify_all();
                        }
                    }
                    Ok(None) => break,
                    Err(err) => {
                        mark_stream_error(&shared_bg, format!("stream download error: {err}"));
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

        let deadline = std::time::Instant::now() + STREAM_READY_TIMEOUT;
        let mut guard = shared
            .lock
            .lock()
            .map_err(|_| AppError::Audio("stream buffer lock poisoned".into()))?;
        while guard.written < INITIAL_BUFFER_BYTES
            && !guard.finished
            && !shared.cancel.load(Ordering::Relaxed)
        {
            let now = std::time::Instant::now();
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

        while self.pos >= guard.written
            && !guard.finished
            && !self.shared.cancel.load(Ordering::Relaxed)
        {
            guard = self
                .shared
                .cvar
                .wait(guard)
                .map_err(|_| std::io::Error::other("stream wait failed"))?;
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

        let target: i64 = match pos {
            SeekFrom::Start(p) => p as i64,
            SeekFrom::Current(delta) => (self.pos as i64).saturating_add(delta),
            SeekFrom::End(delta) => {
                while guard.total_len.is_none()
                    && !guard.finished
                    && !self.shared.cancel.load(Ordering::Relaxed)
                {
                    guard = self
                        .shared
                        .cvar
                        .wait(guard)
                        .map_err(|_| std::io::Error::other("stream seek wait failed"))?;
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
        while target_u64 > guard.written
            && !guard.finished
            && !self.shared.cancel.load(Ordering::Relaxed)
        {
            guard = self
                .shared
                .cvar
                .wait(guard)
                .map_err(|_| std::io::Error::other("stream forward seek failed"))?;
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
        // Low-shelf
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
        // High-shelf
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
        // Peaking EQ (Q = 1.0)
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

/// 5-band biquad EQ + soft-knee loudness normalizer wrapping any `rodio::Source<Item = f32>`.
pub struct EqNormalizerSource<S> {
    inner: S,
    eq_bands: Arc<RwLock<[f32; 5]>>,
    normalization: Arc<AtomicBool>,
    cached_gains: [f32; 5],
    cached_rate: u32,
    coeffs: [BiquadCoeffs; 5],
    channel_states: Vec<[BiquadState; 5]>,
    channel_idx: usize,
    sample_counter: u32,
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
            cached_gains: initial_gains,
            cached_rate: rate,
            coeffs,
            channel_states: vec![[BiquadState::default(); 5]; channels],
            channel_idx: 0,
            sample_counter: 0,
            env: 0.0,
        }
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
}

impl<S: Source<Item = f32>> Iterator for EqNormalizerSource<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        let mut sample = self.inner.next()?;
        let channels = self.inner.channels().max(1) as usize;
        if self.channel_states.len() != channels {
            self.channel_states.resize(channels, [BiquadState::default(); 5]);
        }

        if self.sample_counter == 0 {
            let rate = self.inner.sample_rate().max(1);
            self.refresh_coeffs_if_needed(rate);
        }
        self.sample_counter = (self.sample_counter + 1) & 127;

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
        self.env = 0.0;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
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
}
