# Playlist import capability (`playlist_import`)

Lets an installed (JS) plugin import playlists from another service into local Vesper playlists.
Metadata only: the host never takes audio from the source service. Each imported track is matched
to a playable catalog track (YouTube Music search by default, scored by `TrackMatcher`, minimum
score 0.7, ISRC match scores 1.0) and unmatched tracks are listed in the import summary.

## Manifest

- capability `playlist_import` (requires permission `playlistWrite`; shown at install and
  re-approved on update like any other permission). The plugin never gets database access:
  `playlistWrite` only allows the host to create playlists from the plugin's results.
- optional `oauth` block: `{ "authorizeUrl", "tokenUrl", "scopes": [], "clientIdSetting": "clientId" }`.
  Both URLs must be https on hosts listed in `permissions.network`; requires `permissions.secrets`;
  `clientIdSetting` must name a declared setting (the user's own OAuth client id).

## JS globals

- `listSources()` -> `[{ id, name, trackCount? }]`
- `fetchPlaylist(sourceId, cursor)` -> `{ tracks: [{ id?, title, artists[], album?, durationMs?, isrc? }], next?: string }`
  (`cursor` is `null` on the first call; the host calls again with `next` until it is absent; each call has the usual 20 s budget).
- `host.oauth.getAccessToken()` -> access token string or `null` when not signed in (refreshed automatically).

## OAuth helper (host)

Authorization Code + PKCE (S256), public client, no client secret. The host binds a listener on
`127.0.0.1` (ephemeral port, or the plugin setting `redirectPort`), opens the system browser, accepts
exactly one request (Host header must be the loopback address), then closes the listener. `state` is
random and checked; the code verifier is 244 random bits; the sign-in times out after 5 minutes.
If no listener can be bound (or the redirect cannot reach it, e.g. on Android) the UI offers a manual
paste of the final redirect URL, which goes through the same state check. Tokens live only in the
secret store under `oauth:<plugin id>:*` (not readable through `host.secrets`) and are never logged.

## Commands

`plugin_oauth_start|status|submit|sign_out`, `plugin_import_sources`, `plugin_import_run`
(emits `plugin-import-progress`), `plugin_get_setting|set_setting` (declared non-secret settings only).
