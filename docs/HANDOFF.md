# Vesper (AGMUSIC) — Engineering Handoff

> **Product Name:** Vesper (rebranded from AGMusic in Wave 1)  
> **Internal Package / Bundle ID:** `com.agmusic.app` (preserved intentionally so Android, Linux, Windows, and updater feeds upgrade cleanly in-place without losing local SQLite libraries, downloads, or credentials)  
> **Repository:** `https://github.com/PABLO-EXT0/agmusic` (branch: `main`)  
> **Targets:** Linux (`AppImage`, `.deb`), Windows (`NSIS -setup.exe`), Android (`aarch64 APK`) — every push to `main` builds all 3 via [`.github/workflows/release.yml`](../.github/workflows/release.yml).

---

## 1. Architecture Overview

- **Frontend (`src/`)**: React 19 + TypeScript + Tailwind v4 + Zustand stores (`usePlayerStore`, `useLibraryStore`, `useDownloadStore`, `useSelectionStore`, `useSettingsStore`, `useSyncStore`, `usePluginStore`, `useNavigationStore`, `useUpdateStore`, `useToastStore`).
  - **Design System (`Obsidian — Warm Charcoal & Gold`)**: `#0A0A09` canvas, `#0E0D0B` sidebar/player rail, `#131210` flat cards, `#1C1B18` raised controls, `1px` `rgba(244,241,234,0.08)` hairlines, `#F4F1EA` warm ivory text, `#A09A8E` secondary, `#6D685E` muted, `#D4AF6A` brushed gold accent used sparingly on active nav bars, scrubber fill, and bitrate pill borders. Dynamic matte ambient color behind Now Playing artwork is extracted in [`src/utils/extractArtworkColor.ts`](../src/utils/extractArtworkColor.ts). Multi-track selection (`Select` / `Select all` + `BulkSelectionBar`) allows bulk-adding tracks to any local playlist across Home, Search, Library, Album, and Artist views.
- **Backend Core (`src-tauri/src/`)**:
  - `audio/controller.rs`: Platform-agnostic queue, playback state, sleep timer, 403 multi-attempt retry + resolver session rotation, next-track stream prefetch & prebuffering, SponsorBlock auto-skip, auto-skip on error (capped at 3 consecutive failures), Data Saver (`StreamQuality::Low` + no prefetch), Pause on Mute, Resume on Bluetooth, Crossfade trigger, Android notification `"reload"` recovery at saved position, content filters (`blocked_artists`, `disliked_tracks`, `hide_explicit`, `hide_video_songs`, `hide_shorts`), and Discord Rich Presence updates.
  - `audio/desktop.rs`: Native desktop `AudioBackend` using `rodio` (`cpal` audio output) + direct `symphonia` (`alac`) + `symphonia-opus` (100% safe pure-Rust Opus, ALAC, FLAC, AAC/M4A, MP3, Vorbis, WAV) + `ProgressiveHttpReader` (chunked `googlevideo` streaming + bounded timeouts + preemptive cancellation + 1-slot pre-buffered next track) + 5-band biquad EQ, normalizer, frame-aligned `skip_silence`, non-blocking sink crossfade ramp, and runtime audio output device switching. **Never** use WebKitGTK `<audio>` on Linux (Ubuntu 22.04 AppImage GStreamer aborts on Arch Linux).
  - `audio/logs.rs`: Thread-safe 300-entry `PlaybackLogBuffer` (`PlaybackLogEntry`) exposed via `get_playback_logs` / `clear_playback_logs`.
  - `audio/sponsorblock.rs`: Async `SponsorBlockClient` (`sponsor`/`selfpromo`/`intro`/`outro`/`interaction`/`music_offtopic`) with 3s timeout and bounded 64-entry cache.
  - `audio/video_proxy.rs`: Local `127.0.0.1:0` HTTP proxy enabling synchronized Song/Video switching everywhere:
    - `/video/{id}`: Chunked Range-capable proxy with upstream headers (used by Windows WebView2 & Android WebView `<video muted playsInline>` with extrapolated clock sync).
    - `/mjpeg/{id}?start_ms=...`: AppImage-sanitized `ffmpeg` MJPEG frame stream rendered via `fetch()` `ReadableStream` + `<canvas>` (`createImageBitmap`) on Linux desktop (completely sidesteps WebKitGTK's broken GStreamer video pipeline).
  - `audio/android.rs`: Tauri mobile bridge forwarding playback commands, headers, `skip_silence`, `pause_on_mute`, `resume_on_bluetooth`, and audio output device routing to Android Media3.
  - `core/cache.rs`: `CacheManager` tracking temporary stream caches (`agmusic-stream-*` / `vesper-stream-*`), enforcing oldest-first `song_cache_limit_mb`, and clearing song caches.
  - `core/discord.rs`: Pure-Rust non-blocking Discord Rich Presence IPC worker thread (`discord-rich-presence = "1.1"`, hardcoded default App ID `1579132044141662360`) showing active track metadata or `"In Vesper"` idle state with the Vesper logo and `vortexmc.space` button on desktop; zero-cost no-op stub on Android/iOS.
  - `plugins/`:
    - `plugins/ytmusic`: Pure-Rust InnerTube client (`ANDROID_VR`, `VISIONOS`, `TVHTML5_SIMPLY`, `IOS`) with optional cookie auth (`SAPISIDHASH` -> 256 kbps YouTube Music Premium streams with anonymous fallback), verified HTTP range probing for video streams, and AppImage-sanitized desktop `yt-dlp` fallback (`plugins/desktop_ytdlp.rs`).
    - `src-tauri/src/plugins/extension320.rs`: Opt-in 320 kbps & Lossless (FLAC / ALAC via `?quality=lossless` with automatic fallback) extension source implementing Echo's Saavn extension contract (`GET /search?q=`, `GET /stream/{id}`). Automatic fallback to YouTube Music on no-match/timeout/error.
  - `core/downloads.rs`: High-concurrency (`8` concurrent tracks, `6`-chunk `2 MiB` pipelined `googlevideo` transfers, `pool_max_idle_per_host(32)`).
  - `core/sync.rs`: Private GitHub Gist bidirectional sync (`agmusic-sync.json`) syncing **playlists (LWW + tombstones), liked tracks (LWW timestamps + unlike tombstones), cross-device downloads (LWW + tombstones, Wi-Fi-only gating on Android), and ALL syncable settings** listed below. Uses `30s` foreground polling, focus/visibility sync triggers, content-aware Gist diffs, and race-free queued resyncs.
  - `core/secrets.rs`: `HybridSecretStore` on desktop (OS Keyring primary + `FileSecretStore` fallback so large YouTube Music cookies >2560 UTF-16 bytes work on Windows) and `FileSecretStore` on Android.
- **Android Native Bridge (`crates/tauri-plugin-android-audio/`)**:
  - `PlaybackService.kt`: Media3 `MediaSessionService` + `ExoPlayer` using `YouTubeRangeDataSource` (`2 MiB` chunks, `15s` connect / `20s` read timeouts, 3-attempt chunk retry + read-error chunk reopen, safe cleanup), 3x backoff error retries + `PARTIAL_WAKE_LOCK` (`Vesper:TransitionWakeLock`) during background track transitions/reloads, `ForwardingPlayer` `COMMAND_PLAY_PAUSE` recovery (re-prepares `STATE_IDLE`/ended tracks or triggers Rust `"reload"` at current position when notification Play is clicked), `skipSilenceEnabled`, `AudioManager` volume-zero pause-on-mute observer, `AudioDeviceCallback` Bluetooth resume, `setPreferredAudioDevice` routing, and custom `ic_stat_vesper` monochrome notification icon.
  - `AudioPlugin.kt`: Bridges Tauri commands, safely normalizes `file://` URIs, resets `STATE_IDLE` safely on `loadAndPlay` / `resume`, reports accurate `isPlaying` (`STATE_READY`), opens external `https://` links in system browser (`openExternalUrl` for Google Sign-In/Passkeys), embeds `youtubedl-android`, SAF folder importer, APK updater, and uses `ic_stat_vesper` on download notifications.
  - `MainActivity.kt`: Enables `MIXED_CONTENT_ALWAYS_ALLOW` and `mediaPlaybackRequiresUserGesture = false` on WebView so `127.0.0.1` `<video>` proxy works seamlessly.
  - `src-tauri/gen/android/app/src/main/res/xml/network_security_config.xml`: Permits HTTP cleartext strictly for `127.0.0.1` and `localhost` so local video proxy works in release APKs.

---

## 2. Pre-Ship Verification Commands (Run Before Pushing)

```bash
# 1. Linux Rust workspace check + tests
# (Linux build deps incl. libdbus-1-dev + pkg-config for MPRIS media controls via souvlaki;
#  AppImage/.deb need no extra runtime dep beyond a D-Bus session bus, failures are non-fatal)
cargo check --workspace
cargo test --workspace

# 2. Android Rust cross-compilation check
CC_aarch64_linux_android=/opt/android-ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android24-clang \
AR_aarch64_linux_android=/opt/android-ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-ar \
CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=/opt/android-ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android24-clang \
cargo check -p agmusic --target aarch64-linux-android

# 3. Android Kotlin compilation check (explicit universal flavor task)
cd src-tauri/gen/android && ./gradlew :tauri-plugin-android-audio:compileDebugKotlin :app:compileUniversalDebugKotlin :app:processUniversalDebugResources

# 4. Frontend typecheck, unit tests, and production bundle
npx tsc --noEmit && npm test && npm run build
```

---

## 3. Cloud-Synced Settings Keys

Keys stored in SQLite `settings` and synchronized via `CloudSyncPayload.settings` (`src-tauri/src/core/sync.rs` + `src-tauri/src/core/db.rs`):

- `wifi_quality`
- `cellular_quality`
- `download_quality`
- `autoplay`
- `normalization`
- `playback_speed`
- `offline_mode`
- `extension_servers`
- `extension_prefer_first`
- `extension_prefer_lossless`
- `crossfade_secs`
- `sponsorblock_enabled`
- `auto_skip_on_error`
- `data_saver`
- `pause_on_mute`
- `resume_on_bluetooth`
- `skip_silence`
- `close_to_tray`
- `discord_rpc_enabled`
- `discord_app_id`
- `song_cache_limit_mb`
- `image_cache_limit_mb`
- `blocked_artists`
- `disliked_tracks`
- `hide_explicit`
- `hide_video_songs`
- `hide_shorts`
- `library_sort`
- `playlist_custom_orders`

> **Standing Rule:** Any new user-facing setting added in future waves MUST be added to `SYNCABLE_SETTING_KEYS` in `src-tauri/src/core/db.rs` so it syncs automatically across devices via GitHub Gist.

---

## 4. Echo Music Port Backlog

- **Wave 1 (Shipped in v0.1.21)**:
  - Rebrand AGMusic -> **Vesper** + warm charcoal/gold icon & monochrome `ic_stat_vesper` notification icons
  - Global **Obsidian — Warm Charcoal & Gold** UI redesign + dynamic album-art backdrop + responsive verification (`375px` / `768px` / `1280px`)
  - Fix Android ~1:01 stream cutoff, silent timer, and offline switch crash
  - Live **Song | Video** segmented switch UI & initial video proxy architecture
  - Desktop pure-Rust Opus (`symphonia-opus`) playback
  - Fast 8x parallel / 6-chunk pipelined downloads + next-track pre-buffering
  - Opt-in 320 kbps extension source (Echo Saavn protocol `/search?q=` + `/stream/{id}` + step-by-step Cloudflare Workers Settings guide), cloud-synced across devices
- **Wave 2 (Shipped in v0.1.22)**:
  - Audio behavior & playback ergonomics: configurable Crossfade (0–12s), Skip Silence, SponsorBlock auto-skip, Auto-skip on error, Data Saver, Pause on Mute, Resume on Bluetooth (Android), `-10s`/`+10s` seek buttons, Lossless / Hi-Res (FLAC/ALAC) extension support, Audio Output Device switcher, and Playback Logs dialog
  - Library, storage & stats (excluding Jellyfin/Navidrome): Song & artwork cache limits/clearing, Library track filter chips + sort + custom drag/move playlist ordering, YouTube Music URL playlist import, RFC-4180 CSV import/export, Blocked artists / Disliked songs + Hide Explicit / Video Songs / Shorts filters, and Listening Stats & Wrapped summary
  - Integrations: Desktop Discord Rich Presence (`discord-rich-presence`)
- **Wave 2.1 (Shipped in v0.1.23 — Video, Android Reliability, Discord & Multi-Select)**:
  - Dedicated Cross-Platform Video Playback Fix (Linux AppImage `ffmpeg`/`yt-dlp` env sanitization + MJPEG `<canvas>` reader, InnerTube `IOS` client + 403 range probe, Android WebView mixed content + autoplay, Windows/Android `<video>` clock extrapolation)
  - Android locked/minimized background transition WakeLock (`Vesper:TransitionWakeLock`), chunk read-retry recovery, 3x backoff retries, and notification Play button recovery (`"reload"` at saved position)
  - Discord Rich Presence: hardcoded App ID `1579132044141662360`, `"In Vesper"` idle state with app logo, and clickable `vortexmc.space` button
  - UI fixes: PlayerBar desktop responsive flex layout eliminating bottom-right control overlap + Multi-Select (`Select` / `Select all` + floating `BulkSelectionBar`) to add multiple tracks to playlists at once
- **Wave 2.2 (Shipped in v0.1.24 — Desktop System Tray)**:
  - Desktop system tray (`tray-icon` in `src-tauri/src/lib.rs`) with `Show Vesper`, `Play / Pause`, `Next Track`, and `Quit Vesper` menu items; left-clicking/double-clicking tray restores window; closing the main desktop window hides Vesper to tray by default (`close_to_tray` setting synced via GitHub Gist) so Vesper is only exited via tray `Quit Vesper` (or disabling `Close to system tray` in Settings).
- **Wave 2.3 (Current Release — Bidirectional Like/Unlike & Fast Cross-Device Sync)**:
  - Replaced pure-union liked-track sync with timestamped LWW + unlike tombstones (`SyncedLikedTrack`, `DeletedLikeEntry`, `cloud_sync_unliked_tracks`) so unliking a track on desktop or phone removes it from both devices without resurrecting, while a newer re-like clears the tombstone.
  - Added race-free `pendingResync` queueing in `useSyncStore.syncNow`, `likesRemoved` library refresh triggers, `1.5s` mutation debounce, `30s` foreground polling + focus/visibility sync, and content-only Gist diff checks (`payload_content_equals`) to avoid redundant GitHub PATCH calls.
- **Next Waves (Planned)**:
  - Wave 3: Synced lyrics upgrades (word-by-word karaoke timing, smooth scroll animations, live lyrics translation), personalized discovery (`recommendations`, `charts`, `moods & genres`), `Music DNA` & share links, and theme/layout customization options
