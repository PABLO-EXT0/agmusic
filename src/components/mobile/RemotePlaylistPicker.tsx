import { useEffect, useState } from 'react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import type { RemoteTrackRef, UserPlaylist } from '../../types';
import { remoteHaptic } from './remoteHaptics';
import { RemoteSheet } from './RemoteSheet';

/** Sheet listing the desktop's playlists; picking one adds `track` (default: the current track). */
export function RemotePlaylistPicker({
  track,
  onClose,
  onDone,
}: {
  track?: RemoteTrackRef;
  onClose: () => void;
  onDone?: (playlist: UserPlaylist) => void;
}) {
  const browse = useRemoteControlStore((s) => s.browse);
  const addToPlaylist = useRemoteControlStore((s) => s.addToPlaylist);
  const [playlists, setPlaylists] = useState<UserPlaylist[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void browse('playlists', 0, 50).then((r) => {
      if (!cancelled) {
        setPlaylists(r && r.kind === 'playlists' ? r.items : []);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [browse]);
  return (
    <RemoteSheet label="Add to playlist" onClose={onClose}>
      <h3 className="px-2 pb-2 text-base font-semibold text-[#F4F1EA]">Add to playlist</h3>
      {playlists === null ? (
        <p className="p-3 text-sm text-[#6D685E]">Loading playlists...</p>
      ) : playlists.length === 0 ? (
        <p className="p-3 text-sm text-[#6D685E]">No playlists on the desktop.</p>
      ) : (
        <ul>
          {playlists.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => {
                  remoteHaptic('tap');
                  void addToPlaylist(p.id, track);
                  onDone?.(p);
                  onClose();
                }}
                className="press flex min-h-[52px] w-full items-center justify-between rounded-[14px] px-4 text-left text-base text-[#F4F1EA] active:bg-[#24221E]"
              >
                <span className="truncate">{p.title}</span>
                <span className="ml-3 shrink-0 text-xs tabular-nums text-[#6D685E]">{p.trackCount}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </RemoteSheet>
  );
}
