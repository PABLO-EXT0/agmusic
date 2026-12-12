import { Heart, ListPlus, Moon, X } from 'lucide-react';
import { useState } from 'react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import type { UserPlaylist } from '../../types';
import { triggerHaptic } from '../../utils/haptics';
import { formatSleepTimer } from './remoteUi';

export const SLEEP_PRESETS = [15, 30, 45, 60, 90] as const;

const iconBtn =
  'flex h-10 w-10 items-center justify-center rounded-full transition-colors active:bg-[#1C1B18]';

/** Like, add-to-playlist and sleep-timer controls for the desktop's current track. */
export function RemoteTrackActions() {
  const snapshot = useRemoteControlStore((s) => s.snapshot);
  const setLike = useRemoteControlStore((s) => s.setLike);
  const addToPlaylist = useRemoteControlStore((s) => s.addToPlaylist);
  const browse = useRemoteControlStore((s) => s.browse);
  const setSleepTimer = useRemoteControlStore((s) => s.setSleepTimer);
  const cancelSleepTimer = useRemoteControlStore((s) => s.cancelSleepTimer);
  const [panel, setPanel] = useState<'none' | 'playlist' | 'sleep'>('none');
  const [playlists, setPlaylists] = useState<UserPlaylist[] | null>(null);

  const hasTrack = !!snapshot?.playback.currentTrack;
  const liked = snapshot?.liked === true;
  const sleepLabel = formatSleepTimer(snapshot?.sleepTimer);

  const openPlaylists = () => {
    setPanel(panel === 'playlist' ? 'none' : 'playlist');
    if (!playlists) {
      void browse('playlists', 0, 50).then((r) => {
        if (r && r.kind === 'playlists') {
          setPlaylists(r.items);
        }
      });
    }
  };

  return (
    <div className="relative shrink-0">
      <div className="flex items-center justify-around">
        <button
          type="button"
          aria-label={liked ? 'Unlike' : 'Like'}
          aria-pressed={liked}
          disabled={!hasTrack}
          onClick={() => {
            triggerHaptic();
            void setLike(!liked);
          }}
          className={`${iconBtn} disabled:opacity-40 ${liked ? 'text-[#D4AF6A]' : 'text-[#A09A8E]'}`}
        >
          <Heart className="h-5 w-5" strokeWidth={1.5} fill={liked ? 'currentColor' : 'none'} />
        </button>
        <button
          type="button"
          aria-label="Add to playlist"
          disabled={!hasTrack}
          onClick={openPlaylists}
          className={`${iconBtn} text-[#A09A8E] disabled:opacity-40`}
        >
          <ListPlus className="h-5 w-5" strokeWidth={1.5} />
        </button>
        <button
          type="button"
          aria-label="Sleep timer"
          onClick={() => setPanel(panel === 'sleep' ? 'none' : 'sleep')}
          className={`${iconBtn} gap-1 ${sleepLabel ? 'w-auto px-3 text-[#D4AF6A]' : 'text-[#A09A8E]'}`}
        >
          <Moon className="h-5 w-5" strokeWidth={1.5} />
          {sleepLabel && <span className="text-xs tabular-nums">{sleepLabel}</span>}
        </button>
      </div>

      {panel === 'playlist' && (
        <div role="dialog" aria-label="Add to playlist" className="absolute inset-x-0 bottom-full z-10 mb-1 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
          {playlists === null ? (
            <p className="p-2 text-xs text-[#6D685E]">Loading playlists...</p>
          ) : playlists.length === 0 ? (
            <p className="p-2 text-xs text-[#6D685E]">No playlists on the desktop.</p>
          ) : (
            <ul className="max-h-48 overflow-y-auto">
              {playlists.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => {
                      void addToPlaylist(p.id);
                      setPanel('none');
                    }}
                    className="flex min-h-11 w-full items-center justify-between rounded-[6px] px-2 text-left text-sm text-[#F4F1EA] active:bg-[#1C1B18]"
                  >
                    <span className="truncate">{p.title}</span>
                    <span className="ml-2 shrink-0 text-xs tabular-nums text-[#6D685E]">{p.trackCount}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {panel === 'sleep' && (
        <div role="dialog" aria-label="Sleep timer" className="absolute inset-x-0 bottom-full z-10 mb-1 flex flex-wrap gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
          {SLEEP_PRESETS.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                void setSleepTimer(m);
                setPanel('none');
              }}
              className="min-h-11 rounded-[8px] border border-[rgba(244,241,234,0.08)] px-3 text-sm text-[#F4F1EA] active:bg-[#1C1B18]"
            >
              {m} min
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              void setSleepTimer('endOfTrack');
              setPanel('none');
            }}
            className="min-h-11 rounded-[8px] border border-[rgba(244,241,234,0.08)] px-3 text-sm text-[#F4F1EA] active:bg-[#1C1B18]"
          >
            End of track
          </button>
          {sleepLabel && (
            <button
              type="button"
              onClick={() => {
                void cancelSleepTimer();
                setPanel('none');
              }}
              className="flex min-h-11 items-center gap-1 rounded-[8px] px-3 text-sm text-[#D96B6B] active:bg-[#1C1B18]"
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
              Cancel timer
            </button>
          )}
        </div>
      )}
    </div>
  );
}
