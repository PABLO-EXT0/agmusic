// Example Vesper plugin (API v2). Runs in a QuickJS sandbox: no DOM, no Node, no fetch/XHR.
// Only the `host` object is available, and each call is checked against plugin.json permissions.
const ENDPOINT = "https://api.example-scrobble.invalid/1/listen";

function send(type, track, extra) {
  const token = host.secrets.get("token");
  if (!token) {
    host.log("no token configured; skipping");
    return;
  }
  const res = host.fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Token " + token },
    body: JSON.stringify(Object.assign({ type: type, artist: track.artists.join(", "), title: track.title }, extra)),
  });
  if (res.status >= 300) throw new Error("endpoint returned " + res.status);
}

function nowPlaying(track) {
  send("playing_now", track, {});
}

function scrobble(track, playedAtUnix) {
  send("single", track, { listened_at: playedAtUnix });
}
