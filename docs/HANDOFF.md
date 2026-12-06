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

## Design system (Graphite, UI rework)
Direction: calm, dense, editorial. Neutral graphite surfaces; amber accent `#e8a45c` ONLY for play button, active nav marker, liked/active states, progress/selection. No glows, gradient text, emoji or rose hues; borders over shadows; sentence-case copy.
- **Tokens** (`src/styles/index.css` `@theme`): `bg-page/panel/raised/hover`, `border-line` / `border-line-strong`, `text-fg` / `text-fg-2` / `text-muted`, radii sm4 md6 lg8 xl12 2xl16 (controls `rounded-lg`, cards/groups `rounded-xl`, small art `rounded-md`). Type: `.t-display` (Space Grotesk, page titles), `.t-title` (section titles), `.num` (tabular-nums, use instead of font-mono). 4/8 spacing.
- **Fonts**: Inter (variable) + Space Grotesk Medium, self-hosted latin subsets in `src/assets/fonts/` (OFL), `@font-face` in index.css. No CDN, no new npm deps.
- **Motion**: global rules in index.css: 120ms, one easing, only color/bg/border/opacity/transform, `button:active` scale .98, `prefers-reduced-motion` disables it.
- **Range sliders**: custom 3px track filled via `--pct`; set it with `rangeFill(value,max)` from `shared/ui.ts` (webkit gradient + moz progress).
- **Shared building blocks**: `shared/ui.ts` (btnPrimary/Secondary/Ghost, iconBtn, card, page, sectionTitle, rangeFill); `shared/Media.tsx` (MediaCard, Shelf, BackButton, DetailHeader). Use these instead of new one-off markup.
- **Shell**: desktop `Sidebar` w-56 (Browse: Home/Search; Your music: Library, Liked, playlists list; Settings pinned bottom; active = bg-hover + 2px accent marker). Mobile `BottomNav` h-14, accent top rule on active tab. `PlayerBar`: mobile slim row with 2px progress line; desktop 3-column (track | transport+scrubber | lyrics+volume). `NowPlayingSheet`: tabs Player/Queue/Lyrics, lg two-column player.
- **Pages**: Home = h1 + Continue listening / Quick picks lead grid then shelves; Album/Artist = DetailHeader + TrackRows; Settings = max-w-3xl, grouped sections with divided rows, switches neutral/accent.
- **Merge hotspots** (also touched by the fix-video-crash work): `TrackVideo.tsx` (only SongVideoToggle class strings changed), `NowPlayingSheet.tsx`, `PlayerBar.tsx`.
- Known gaps: Settings is still one card per section (not split into sub-pages); Library/Search/Plugins got the token/legacy-class cleanup only, not a structural rework; no on-device (Android/Windows) visual QA, only browser preview at 375/768/1280 with no horizontal overflow; sidebar playlist rows only navigate to Library.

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
- **Android stall at ~1:01 / silent progress / offline crash (UNTESTED, no device; fix on branch claude/android-stall-a3ff51):**
  Root cause of the *silence-with-moving-bar*: `AndroidAudioBackend::load_and_play` resolves as soon as `controller.play()` is issued, so
  async ExoPlayer errors never reached Rust (the 403 retry in `controller.rs` only saw load-time errors) and the UI extrapolated position.
  Also after an error the player is IDLE and `play()` is a no-op. The *trigger* at ~1:01 is NOT proven: 61 s of ~130 kbps audio is ~1 MiB =
  exactly two `YouTubeRangeDataSource` 512 KiB chunks, so the 3rd `&range=` chunk request most likely fails (403/expired); check `adb logcat -s AGMusicPlayback`.
  Changes: `PlaybackBridgeState.lastError` set in `onPlayerError`, returned as `error` by `getPosition` -> `BackendPlaybackSnapshot.error`;
  monitor calls `PlaybackController::recover_stream_error` (re-resolve + load + seek to last position, max 3, then `record_error` -> UI error);
  `resume` re-prepares an IDLE player; `loadAndPlay` does stop()+clearMediaItems() first, builds `file://` URIs with `Uri.fromFile` and skips the
  mime hint for local files (offline-crash hardening; true crash cause unknown - get the logcat trace if it persists);
  Android now ranks m4a/AAC above Opus/WebM (`codec_preference_rank`, cfg android). If still stalling: log the failing chunk URL/status in `YouTubeRangeDataSource.openNextChunk`.
- Untested: Android Opus path, live streams, Opus seek/gapless.

## Backlog (ported from Echo Music README; order = proposed priority, owner may reorder)
1. ~~Song/Video switch~~ DONE
2. ~~Faster downloads + prefetch~~ DONE
3. ~~UI redesign~~ DONE: structural rework of shell, Home, player, detail pages (see Design system); Library/Search/Settings need a deeper pass
4. Synced lyrics: word-by-word, animation styles, translation
5. Crossfade, Data Saver, Pause-on-mute / Resume-on-Bluetooth
6. Echo Brain (queue auto-fill), smart recommendations, charts/moods/genres browsing
7. Music DNA (Genius + Wikipedia), Odesli share
8. Echo Find (audio recognition), Echo Connect (LAN sync/handoff), ringtone, canvas animations
9. Customization: density, hide shorts/video songs, crop art
