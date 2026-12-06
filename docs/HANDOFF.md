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

## Known limits
- Anonymous YouTube tops out ~130-160 kbps; 256 kbps (itag 141/774) needs a Premium cookie. Not spoofed on purpose.
- Untested: Android Opus path, live streams, Opus seek/gapless.

## Backlog (ported from Echo Music README; order = proposed priority, owner may reorder)
1. Song/Video switch in player
2. Faster downloads + next-track prefetch
3. UI redesign (owner picks a reference direction)
4. Synced lyrics: word-by-word, animation styles, translation
5. Crossfade, Data Saver, Pause-on-mute / Resume-on-Bluetooth
6. Echo Brain (queue auto-fill), smart recommendations, charts/moods/genres browsing
7. Music DNA (Genius + Wikipedia), Odesli share
8. Echo Find (audio recognition), Echo Connect (LAN sync/handoff), ringtone, canvas animations
9. Customization: density, hide shorts/video songs, crop art
