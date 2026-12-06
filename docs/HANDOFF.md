# AGMUSIC handoff (read first if you are taking over: Antigravity or a human)

## Workflow rules (set by the owner)
- One feature = one Claude session. Finish, push, archive that session, then start a new one. Never reuse a session.
- Ship to desktop (Linux/Windows) AND Android together.
- Push to `main` -> `.github/workflows/release.yml` builds Linux, Windows, Android, then the `release` job
  waits on the `release` GitHub Environment approval. Approve it, then tell the owner so they can test.
- Never push a change that breaks any one of the 3 builds. Run `cargo test --lib` (src-tauri) and `tsc --noEmit` before pushing.
- Ask the owner when unsure; do not guess. Update this file after every feature.

## Architecture quick map
- Rust backend: `src-tauri/src` (commands, core/db, audio, plugins/host). Plugins: `plugins/ytmusic`, `plugins/lrclib`.
- Android bridge: `crates/tauri-plugin-android-audio` (Kotlin ExoPlayer service).
- UI: `src` (React + TS + Tailwind). Settings live in `src/components/shared/SettingsView.tsx`.
- Settings storage: `db.get_setting/set_setting` (frontend `getSetting/setSetting`).

## Done
- Desktop Opus decoding (`src-tauri/src/audio/opus_codec.rs`, pure Rust, WebM/Opus via Symphonia mkv). Opus preferred on all platforms.
- Opt-in extension source (`src-tauri/src/core/extension_source.rs`): Echo-protocol server (`/search`, `/stream/{id}`),
  tried before YouTube when `prefer_extension_audio=true`; servers in `extension_servers` (JSON array). Falls back to YouTube.
- Fix: Android build failed on missing `OpenUrlRequest` import in `crates/tauri-plugin-android-audio/src/mobile.rs`.
- Song/Video switch (full player, `src/components/shared/TrackVideo.tsx`): shows only for `ytmusic` tracks. Design: the native
  audio never pauses; a muted `<video>` plays the muxed itag 18/22 MP4 (`streamingData.formats`, same InnerTube client race as audio)
  and is slaved to the native position (hard seek >0.4 s, rate nudge >0.08 s). So switching never restarts/gaps the track and
  transport/seek/EQ/background audio are untouched. googlevideo needs the resolver's User-Agent and `<video>` cannot set it, so
  `src-tauri/src/core/video_proxy.rs` is a loopback (127.0.0.1) Range proxy; command `resolve_video_stream(videoId)` returns its URL.
  Android release needs cleartext to 127.0.0.1: `network_security_config.xml` (scoped to that host). Desktop track info in the
  player bar now opens the full player.

- Faster downloads (`core/downloads.rs`): ranged googlevideo chunks 2->3 MiB, pipeline 4->6 parallel ranges per file,
  max concurrent downloads 5->3 (bounds memory ~54 MB; googlevideo throttles per connection so ranges, not files, give speed),
  and queued tasks pre-resolve their stream (Background priority, max 2 at once) while waiting for a slot, so the
  slot holder starts transferring immediately. Pause/resume, 403 re-resolve and part-file handling unchanged.
- Playback prefetch (`audio/controller.rs::prefetch_next_track`, already resolved next 2 queue items at Background priority):
  now also skipped when `data_saver=true` (setting key reserved for the Data Saver feature) besides offline mode.
  Speedup is an estimate, not benchmarked: ~1.5x per-file throughput from 6 vs 4 ranges, and 0.5-2 s saved per
  queued download (no resolve in the slot). Not measured; verify on a real playlist.

## Design system (Graphite)
Tokens live in `src/styles/index.css` (`@theme`). Always use these Tailwind utilities, never raw zinc/emerald/etc:
- Surfaces: `bg-page` #141416, `bg-panel` #1b1b1e, `bg-raised` #2b2b30, `bg-hover` (white 7%).
- Borders: `border-line` (hairline). Text: `text-fg` #ececee, `text-muted` #8a8a92.
- Accent: `bg-accent` / `text-accent` amber #e8a45c, ONLY for play button, progress fill, active nav, focus ring (`:focus-visible` is global), selected state.
- Rules: radii 6-8px (`rounded-md`/`rounded-lg`; circles only for play/avatars), two weights (`font-medium`, `font-semibold`), sentence case (no uppercase), 4/8pt spacing, no gradients/glows/shadows/backdrop-blur/emoji. Segmented controls: small, `bg-raised`, rounded-md, 11-12px. Progress 3px amber. Icons: lucide. Errors may use red; do not add other hues.
- Album-art palette (`src/utils/palette`) is only a 16% tint on the Now Playing background.
- Known gaps: native range inputs use `accent-color` (not a custom 3px track); no visual QA pass on device was done.

## Known limits
- Anonymous YouTube tops out ~130-160 kbps; 256 kbps (itag 141/774) needs a Premium cookie. Not spoofed on purpose.
- Video: 360p/720p only (muxed formats); needs H.264 in the WebView (WebKitGTK needs gst-libav); lip-sync can be off on Bluetooth.
  **ROOT CAUSE of Video failing on ALL platforms (verified with curl, 2026-12-06):** muxed itag 18/22 googlevideo URLs return 403 even with
  the right UA/Range (need a PO token); adaptive URLs (itag 134 avc1 mp4 video-only, 243 vp9) return 206. `pick_muxed_video_format`
  (`innertube.rs`) now prefers adaptive video-only avc1 mp4 <= 480p (video is muted, so no audio track needed), muxed only as fallback.
  Proxy/CSP/cleartext were fine. Resolve/playback errors now toast.
  **Linux (v0.1.17 attempt, UNTESTED on a built AppImage):** v0.1.16 crashed on Video click (`WebKitWebProcess` SIGABRT inside the
  AppImage-bundled libwebkit2gtk, probably missing/mismatched GStreamer H.264/AAC plugins; not catchable from JS). Fix: `tauri.conf.json`
  `bundle.linux.appimage.bundleMediaFramework=true` + CI installs gst plugins-good/bad/libav (`release.yml`), and the toggle is visible again
  but `canPlayMuxedVideo()` (`TrackVideo.tsx`, `canPlayType` avc1+mp4a) gates it: unsupported -> toast, no `<video>` created.
  If a built AppImage still aborts: re-hide with `!isLinuxDesktop` in `NowPlayingSheet.tsx` `canShowVideo`, or switch to a video-only WebM/VP9
  adaptive itag (243/247) slaved to audio (not implemented).
  **Android (UNTESTED, no device):** network_security_config already allows cleartext to 127.0.0.1; added in `MainActivity.onWebViewCreate`
  `mixedContentMode=ALWAYS_ALLOW` and `mediaPlaybackRequiresUserGesture=false`. Failure text now shows the `<video>` MediaError code
  (1 aborted, 2 network, 3 decode, 4 src not supported) - ask the tester for it; 4 = codec/URL (proxy/403), 2 = loopback blocked.
- Untested: Android Opus path, live streams, Opus seek/gapless.

## Backlog (ported from Echo Music README; order = proposed priority, owner may reorder)
1. ~~Song/Video switch~~ DONE
2. ~~Faster downloads + prefetch~~ DONE
3. ~~UI redesign~~ DONE: Graphite theme (see Design system)
4. Synced lyrics: word-by-word, animation styles, translation
5. Crossfade, Data Saver, Pause-on-mute / Resume-on-Bluetooth
6. Echo Brain (queue auto-fill), smart recommendations, charts/moods/genres browsing
7. Music DNA (Genius + Wikipedia), Odesli share
8. Echo Find (audio recognition), Echo Connect (LAN sync/handoff), ringtone, canvas animations
9. Customization: density, hide shorts/video songs, crop art
