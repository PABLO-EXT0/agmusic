# Vesper (AGMUSIC) — Engineering Handoff

> **Product Name:** Vesper (rebranded from AGMusic in Wave 1)  
> **Internal Package / Bundle ID:** `com.agmusic.app` (preserved intentionally so Android, Linux, Windows, and updater feeds upgrade cleanly in-place without losing local SQLite libraries, downloads, or credentials)  
> **Repository:** `https://github.com/PABLO-EXT0/agmusic` (branch: `main`)  
> **Targets:** Linux (`AppImage`, `.deb`), Windows (`NSIS -setup.exe`), Android (`aarch64 APK`) — every push to `main` builds all 3 via [`.github/workflows/release.yml`](../.github/workflows/release.yml).

---

## 1. Architecture Overview

- **Frontend (`src/`)**: React 19 + TypeScript + Tailwind v4 + Zustand stores (`usePlayerStore`, `useLibraryStore`, `useDownloadStore`, `useSettingsStore`, `useSyncStore`, `usePluginStore`, `useNavigationStore`, `useUpdateStore`, `useToastStore`).
  - **Design System (`Obsidian — Warm Charcoal & Gold`)**: `#0A0A09` canvas, `#0E0D0B` sidebar/player rail, `#131210` flat cards, `#1C1B18` raised controls, `1px` `rgba(244,241,234,0.08)` hairlines, `#F4F1EA` warm ivory text, `#A09A8E` secondary, `#6D685E` muted, `#D4AF6A` brushed gold accent used sparingly on active nav bars, scrubber fill, and bitrate pill borders. Dynamic matte ambient color behind Now Playing artwork is extracted in [`src/utils/extractArtworkColor.ts`](../src/utils/extractArtworkColor.ts).
- **Backend Core (`src-tauri/src/`)**:
  - `audio/controller.rs`: Platform-agnostic queue, playback state, sleep timer, 403 multi-attempt retry + resolver session rotation, next-track stream prefetch & prebuffering.
  - `audio/desktop.rs`: Native desktop `AudioBackend` using `rodio` (`cpal` audio output) + direct `symphonia` + `symphonia-opus` (100% safe pure-Rust Opus, AAC/M4A, MP3, FLAC, Vorbis, WAV) + `ProgressiveHttpReader` (chunked `googlevideo` streaming + bounded timeouts + preemptive cancellation + 1-slot pre-buffered next track) + 5-band biquad EQ & normalizer. **Never** use WebKitGTK `<audio>` on Linux (Ubuntu 22.04 AppImage GStreamer aborts on Arch Linux).
  - `audio/video_proxy.rs`: Local `127.0.0.1:0` HTTP proxy enabling synchronized Song/Video switching everywhere:
    - `/video/{id}`: Chunked Range-capable proxy with upstream headers (used by Windows WebView2 & Android WebView `<video muted playsInline>`).
    - `/mjpeg/{id}?start_ms=...`: `ffmpeg` MJPEG frame stream rendered in `<img>` on Linux desktop (completely sidesteps WebKitGTK's broken GStreamer video pipeline).
  - `audio/android.rs`: Tauri mobile bridge forwarding playback commands & headers to Android Media3.
  - `plugins/`:
    - `plugins/ytmusic`: Pure-Rust InnerTube client (`ANDROID_VR`, `VISIONOS`, `TVHTML5_SIMPLY`) with optional cookie auth (`SAPISIDHASH` -> 256 kbps YouTube Music Premium streams with anonymous fallback), video stream resolution, and desktop `yt-dlp` fallback (`plugins/desktop_ytdlp.rs`).
    - `src-tauri/src/plugins/extension320.rs`: Opt-in 320 kbps extension source implementing Echo's Saavn extension contract (`GET /search?q=`, `GET /stream/{id}`). Automatic fallback to YouTube Music on no-match/timeout/error.
  - `core/downloads.rs`: High-concurrency (`8` concurrent tracks, `6`-chunk `2 MiB` pipelined `googlevideo` transfers, `pool_max_idle_per_host(32)`).
  - `core/sync.rs`: Private GitHub Gist bidirectional sync (`agmusic-sync.json`) syncing **playlists (LWW + tombstones), liked tracks (union), cross-device downloads (LWW + tombstones, Wi-Fi-only gating on Android), and ALL syncable settings** (`wifi_quality`, `cellular_quality`, `download_quality`, `autoplay`, `normalization`, `playback_speed`, `offline_mode`, `extension_servers`, `extension_prefer_first`).
  - `core/secrets.rs`: `HybridSecretStore` on desktop (OS Keyring primary + `FileSecretStore` fallback so large YouTube Music cookies >2560 UTF-16 bytes work on Windows) and `FileSecretStore` on Android.
- **Android Native Bridge (`crates/tauri-plugin-android-audio/`)**:
  - `PlaybackService.kt`: Media3 `MediaSessionService` + `ExoPlayer` using `YouTubeRangeDataSource` (`2 MiB` chunks, `15s` connect / `20s` read timeouts, 3-attempt chunk retry, safe cleanup) + auto-retry once on transient `PlaybackException` + custom `ic_stat_vesper` monochrome notification icon.
  - `AudioPlugin.kt`: Bridges Tauri commands, safely normalizes `file://` URIs, resets `STATE_IDLE` safely on `loadAndPlay` / `resume`, reports accurate `isPlaying` (`STATE_READY`), opens external `https://` links in system browser (`openExternalUrl` for Google Sign-In/Passkeys), embeds `youtubedl-android`, SAF folder importer, APK updater, and uses `ic_stat_vesper` on download notifications.
  - `src-tauri/gen/android/app/src/main/res/xml/network_security_config.xml`: Permits HTTP cleartext strictly for `127.0.0.1` and `localhost` so local video proxy works in release APKs.

---

## 2. Pre-Ship Verification Commands (Run Before Pushing)

```bash
# 1. Linux Rust workspace check + tests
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

> **Standing Rule:** Any new user-facing setting added in future waves MUST be added to `SYNCABLE_SETTING_KEYS` in `src-tauri/src/core/db.rs` so it syncs automatically across devices via GitHub Gist.

---

## 4. Echo Music Port Backlog

- **Wave 1 (Shipped / In Progress)**:
  - Rebrand AGMusic -> **Vesper** + warm charcoal/gold icon & monochrome `ic_stat_vesper` notification icons
  - Global **Obsidian — Warm Charcoal & Gold** UI redesign + dynamic album-art backdrop + responsive verification (`375px` / `768px` / `1280px`)
  - Fix Android ~1:01 stream cutoff, silent timer, and offline switch crash
  - Working live **Song | Video** segmented switch inside Player Bar & Now Playing across Linux (MJPEG `<img>`), Windows (`mp4` proxy), and Android (`mp4` proxy + localhost cleartext)
  - Desktop pure-Rust Opus (`symphonia-opus`) playback
  - Fast 8x parallel / 6-chunk pipelined downloads + next-track pre-buffering
  - Opt-in 320 kbps extension source (Echo Saavn protocol `/search?q=` + `/stream/{id}` + step-by-step Cloudflare Workers Settings guide), cloud-synced across devices
- **Next Waves (Planned)**:
  - Wave 2: Synced lyrics upgrades (word-by-word karoke timing, smooth scroll animations, live lyrics translation)
  - Wave 3: Audio behavior & QoL (`crossfade`, `Data Saver`, `pause-on-mute`, `resume on Bluetooth` connect)
  - Wave 4: Discovery (`personalized recommendations`, `charts`, `moods & genres`)
  - Wave 5: Social & Customization (`Music DNA listening stats`, `share links`, `theme/accent & layout customization options`)
