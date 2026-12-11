import { useEffect, useState } from 'react';
import { ListMusic, RefreshCw } from 'lucide-react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import type { EnqueueMode, RemotePlaylistSummary } from '../../services/remoteClient';

export interface PlaylistFeedback {
  ok: boolean;
  text: string;
}

/** Sends one enqueue action and turns the outcome into inline feedback text. */
export async function runPlaylistAction(
  playlist: RemotePlaylistSummary,
  mode: EnqueueMode,
  enqueue: (
    source: RemotePlaylistSummary['source'],
    id: string,
    mode: EnqueueMode,
  ) => Promise<{ ok: true } | { ok: false; error: string }>,
): Promise<PlaylistFeedback> {
  const res = await enqueue(playlist.source, playlist.id, mode);
  if (res.ok) {
    return {
      ok: true,
      text: mode === 'next' ? `"${playlist.name}" will play next.` : `Added "${playlist.name}" to the queue.`,
    };
  }
  return { ok: false, text: res.error };
}

function countLabel(n: number | undefined): string {
  if (n == null) {
    return '';
  }
  return `${n} ${n === 1 ? 'track' : 'tracks'}`;
}

/** Desktop playlists: tap a row for "Add to queue" / "Play next". `initialSelectedKey` is for tests. */
export function RemotePlaylists({
  connected,
  initialSelectedKey = null,
}: {
  connected: boolean;
  initialSelectedKey?: string | null;
}) {
  const playlists = useRemoteControlStore((s) => s.playlists);
  const loading = useRemoteControlStore((s) => s.playlistsLoading);
  const loadError = useRemoteControlStore((s) => s.playlistsError);
  const loadPlaylists = useRemoteControlStore((s) => s.loadPlaylists);
  const enqueuePlaylist = useRemoteControlStore((s) => s.enqueuePlaylist);
  const [selected, setSelected] = useState<string | null>(initialSelectedKey);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<PlaylistFeedback | null>(null);

  useEffect(() => {
    if (connected) {
      void loadPlaylists();
    }
  }, [connected, loadPlaylists]);

  const act = async (p: RemotePlaylistSummary, mode: EnqueueMode) => {
    setBusy(true);
    setFeedback(null);
    try {
      setFeedback(await runPlaylistAction(p, mode, enqueuePlaylist));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 p-3">
      <div className="flex items-center justify-between px-1">
        <h3 className="text-sm font-semibold text-[#F4F1EA]">Desktop playlists</h3>
        <button
          type="button"
          aria-label="Refresh playlists"
          disabled={!connected || loading}
          onClick={() => void loadPlaylists()}
          className="flex h-11 w-11 items-center justify-center rounded-[8px] text-[#A09A8E] active:bg-[#1C1B18] disabled:opacity-40"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.5} />
        </button>
      </div>

      {feedback && (
        <p
          role="status"
          className={`rounded-[8px] bg-[#131210] px-3 py-2 text-xs ${feedback.ok ? 'text-[#D4AF6A]' : 'text-[#D96B6B]'}`}
        >
          {feedback.text}
        </p>
      )}

      {!connected && playlists === null ? (
        <div className="p-10 text-center text-sm text-[#6D685E]">Connect to your computer to see its playlists.</div>
      ) : loading && playlists === null ? (
        <div role="status" className="p-10 text-center text-sm text-[#6D685E]">
          Loading playlists…
        </div>
      ) : loadError && playlists === null ? (
        <div className="flex flex-col items-center gap-2 p-10 text-center text-sm text-[#D96B6B]">
          {loadError}
        </div>
      ) : !playlists || playlists.length === 0 ? (
        <div className="flex flex-col items-center gap-2 p-10 text-sm text-[#6D685E]">
          <ListMusic className="h-8 w-8" strokeWidth={1.5} />
          No playlists on the desktop.
        </div>
      ) : (
        <ul className="space-y-1">
          {loadError && <li className="px-1 text-xs text-[#D96B6B]">{loadError}</li>}
          {playlists.map((p) => {
            const key = `${p.source}:${p.id}`;
            const open = selected === key;
            return (
              <li key={key} className={`rounded-[8px] ${open ? 'bg-[#1C1B18]' : ''}`}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setSelected(open ? null : key)}
                  className="flex min-h-11 w-full items-center gap-3 rounded-[8px] p-2 text-left active:bg-[#1C1B18]"
                >
                  <ListMusic className="h-4 w-4 shrink-0 text-[#6D685E]" strokeWidth={1.5} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-[#F4F1EA]">{p.name}</span>
                  <span className="shrink-0 text-xs tabular-nums text-[#A09A8E]">{countLabel(p.track_count)}</span>
                </button>
                {open && (
                  <div className="flex gap-2 px-2 pb-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void act(p, 'queue')}
                      className="min-h-11 flex-1 rounded-[8px] border border-[rgba(244,241,234,0.08)] text-sm text-[#F4F1EA] active:bg-[#131210] disabled:opacity-40"
                    >
                      Add to queue
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void act(p, 'next')}
                      className="min-h-11 flex-1 rounded-[8px] border border-[rgba(244,241,234,0.08)] text-sm text-[#F4F1EA] active:bg-[#131210] disabled:opacity-40"
                    >
                      Play next
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
