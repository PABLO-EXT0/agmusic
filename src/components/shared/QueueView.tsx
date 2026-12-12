import { ListMusic, Pause, Play, Shuffle } from 'lucide-react';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { formatDurationMs } from './format';
import { QueuePanel } from './QueuePanel';
import { Art } from './Art';

/** Dedicated editorial Queue screen accessible from Sidebar, PlayerBar, and Mobile navigation. */
export function QueueView() {
  const playback = usePlayerStore((s) => s.playback);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);

  const queue = playback.queue;
  const currentTrack = playback.currentTrack;
  const currentStream = playback.currentStream;
  const isPlaying = playback.status === 'playing';
  const totalDurationMs = queue.reduce((acc, item) => acc + (item.durationMs || 0), 0);

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[rgba(244,241,234,0.08)] pb-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[#F4F1EA]">
            Queue
          </h1>
          <p className="text-xs tabular-nums text-[#A09A8E]">
            {queue.length} {queue.length === 1 ? 'track' : 'tracks'}
            {totalDurationMs > 0 ? ` · ${formatDurationMs(totalDurationMs)} total` : ''}
            {currentStream ? ` · ${currentStream.bitrate} kbps` : ''}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-pressed={playback.shuffle}
            onClick={() => void toggleShuffle()}
            className={`inline-flex h-9 items-center gap-1.5 rounded-[8px] border px-3 text-xs font-medium transition-colors ${
              playback.shuffle
                ? 'border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] text-[#D4AF6A]'
                : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]'
            }`}
          >
            <Shuffle className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>Shuffle</span>
          </button>

          {currentTrack && (
            <button
              type="button"
              onClick={() => void togglePlayPause()}
              className="inline-flex h-9 items-center gap-1.5 rounded-[8px] bg-[#F4F1EA] px-3.5 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA]"
            >
              {isPlaying ? (
                <Pause className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
              )}
              <span>{isPlaying ? 'Pause' : 'Resume'}</span>
            </button>
          )}
        </div>
      </div>

      {currentTrack && (
        <section className="flex items-center justify-between gap-4 rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
              {currentTrack.artworkUrl ? (
                <Art
                  src={currentTrack.artworkUrl}
                  alt={currentTrack.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <ListMusic className="h-5 w-5 text-[#6D685E]" strokeWidth={1.5} />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#D4AF6A]">
                {isPlaying ? 'Now playing' : 'Current track'}
              </p>
              <p className="truncate text-sm font-semibold text-[#F4F1EA]">
                {currentTrack.title}
              </p>
              <p className="truncate text-xs text-[#A09A8E]">
                {currentTrack.artists.join(', ')}
              </p>
            </div>
          </div>

          {currentStream && (
            <div className="hidden shrink-0 items-center gap-2 sm:flex">
              <span className="rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#D4AF6A]">
                {currentStream.bitrate} kbps
              </span>
              <span className="text-xs tabular-nums text-[#6D685E]">
                {currentStream.resolverPluginId}
              </span>
            </div>
          )}
        </section>
      )}

      <QueuePanel />
    </div>
  );
}
