import { Heart, ListPlus, Mic2, Moon, Volume2, X } from 'lucide-react';
import { useState } from 'react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import { remoteHaptic } from './remoteHaptics';
import { formatSleepTimer } from './remoteUi';
import { RemotePlaylistPicker } from './RemotePlaylistPicker';
import { RemoteSheet } from './RemoteSheet';

export const SLEEP_PRESETS = [15, 30, 45, 60, 90] as const;

const chip =
  'press flex h-12 min-w-0 flex-1 flex-col items-center justify-center rounded-2xl border transition-colors disabled:opacity-40';
const chipOff = 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E]';
const chipOn = 'border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] text-[#D4AF6A]';

interface RemoteTrackActionsProps {
  lyricsOpen?: boolean;
  onToggleLyrics?: () => void;
  volumeOpen?: boolean;
  onToggleVolume?: () => void;
}

/** Chips row under the transport: like, add to playlist, sleep timer, lyrics, volume. */
export function RemoteTrackActions({
  lyricsOpen = false,
  onToggleLyrics,
  volumeOpen = false,
  onToggleVolume,
}: RemoteTrackActionsProps) {
  const snapshot = useRemoteControlStore((s) => s.snapshot);
  const setLike = useRemoteControlStore((s) => s.setLike);
  const setSleepTimer = useRemoteControlStore((s) => s.setSleepTimer);
  const cancelSleepTimer = useRemoteControlStore((s) => s.cancelSleepTimer);
  const [panel, setPanel] = useState<'none' | 'playlist' | 'sleep'>('none');

  const hasTrack = !!snapshot?.playback.currentTrack;
  const liked = snapshot?.liked === true;
  const sleepLabel = formatSleepTimer(snapshot?.sleepTimer);
  const close = () => setPanel('none');

  return (
    <div className="shrink-0">
      <div className="flex items-stretch gap-2">
        <button
          type="button"
          aria-label={liked ? 'Unlike' : 'Like'}
          aria-pressed={liked}
          disabled={!hasTrack}
          onClick={() => {
            remoteHaptic('tap');
            void setLike(!liked);
          }}
          className={`${chip} ${liked ? chipOn : chipOff}`}
        >
          <Heart className="h-5 w-5" strokeWidth={1.6} fill={liked ? 'currentColor' : 'none'} />
        </button>
        <button
          type="button"
          aria-label="Add to playlist"
          disabled={!hasTrack}
          onClick={() => {
            remoteHaptic('sheet');
            setPanel('playlist');
          }}
          className={`${chip} ${chipOff}`}
        >
          <ListPlus className="h-5 w-5" strokeWidth={1.6} />
        </button>
        <button
          type="button"
          aria-label="Sleep timer"
          aria-pressed={!!sleepLabel}
          onClick={() => {
            remoteHaptic('sheet');
            setPanel('sleep');
          }}
          className={`${chip} ${sleepLabel ? chipOn : chipOff}`}
        >
          <Moon className="h-5 w-5" strokeWidth={1.6} />
          {sleepLabel && <span className="-mt-0.5 max-w-full truncate text-[9px] tabular-nums leading-none">{sleepLabel}</span>}
        </button>
        <button
          type="button"
          aria-label="Lyrics"
          aria-pressed={lyricsOpen}
          onClick={onToggleLyrics}
          className={`${chip} ${lyricsOpen ? chipOn : chipOff}`}
        >
          <Mic2 className="h-5 w-5" strokeWidth={1.6} />
        </button>
        <button
          type="button"
          aria-label="Volume"
          aria-pressed={volumeOpen}
          onClick={onToggleVolume}
          className={`${chip} ${volumeOpen ? chipOn : chipOff}`}
        >
          <Volume2 className="h-5 w-5" strokeWidth={1.6} />
        </button>
      </div>

      {panel === 'playlist' && <RemotePlaylistPicker onClose={close} />}

      {panel === 'sleep' && (
        <RemoteSheet label="Sleep timer" onClose={close}>
          <h3 className="px-2 pb-2 text-base font-semibold text-[#F4F1EA]">Sleep timer</h3>
          <div className="flex flex-wrap gap-2 px-1 pb-2">
            {SLEEP_PRESETS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  void setSleepTimer(m);
                  close();
                }}
                className="press min-h-11 rounded-full border border-[rgba(244,241,234,0.14)] px-4 text-sm text-[#F4F1EA] active:bg-[#24221E]"
              >
                {m} min
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                void setSleepTimer('endOfTrack');
                close();
              }}
              className="press min-h-11 rounded-full border border-[rgba(244,241,234,0.14)] px-4 text-sm text-[#F4F1EA] active:bg-[#24221E]"
            >
              End of track
            </button>
            {sleepLabel && (
              <button
                type="button"
                onClick={() => {
                  void cancelSleepTimer();
                  close();
                }}
                className="press flex min-h-11 items-center gap-1 rounded-full px-4 text-sm text-[#D96B6B] active:bg-[#24221E]"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
                Cancel timer
              </button>
            )}
          </div>
        </RemoteSheet>
      )}
    </div>
  );
}
