import {
  Check,
  Download,
  Heart,
  Loader2,
  MoreVertical,
  Music2,
  Trash2,
  Volume2,
} from 'lucide-react';
import { memo, useEffect, useRef } from 'react';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { mediaKey } from '../../stores/utils';
import type { Track } from '../../types';
import { triggerHaptic } from '../../utils/haptics';
import { formatDurationMs } from './format';

export interface TrackRowProps {
  track: Track;
  queue?: Track[];
  index?: number;
  showArtwork?: boolean;
  subtitle?: string;
  compact?: boolean;
  onRemove?: () => void;
}

const LONG_PRESS_MS = 500;

/** Reusable track row with playback, like toggle, download progress, and long-press context menu. */
export const TrackRow = memo(function TrackRow({
  track,
  queue,
  index,
  showArtwork = true,
  subtitle,
  compact = false,
  onRemove,
}: TrackRowProps) {
  const isActive = usePlayerStore(
    (s) =>
      s.playback.currentTrack?.id === track.id &&
      s.playback.currentTrack?.pluginId === track.pluginId,
  );
  const isLiked = useLibraryStore((s) =>
    Boolean(s.likedIds[mediaKey(track.pluginId, track.id)]),
  );
  const toggleLike = useLibraryStore((s) => s.toggleLike);

  const downloadItem = useDownloadStore(
    (s) => s.downloadsByKey[mediaKey(track.pluginId, track.id)],
  );
  const downloadTrack = useDownloadStore((s) => s.downloadTrack);
  const cancelDownload = useDownloadStore((s) => s.cancelDownload);

  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggeredRef = useRef(false);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  useEffect(() => clearLongPress, []);

  const handleTouchStart = () => {
    clearLongPress();
    longPressTriggeredRef.current = false;
    longPressTimerRef.current = setTimeout(() => {
      longPressTriggeredRef.current = true;
      triggerHaptic('medium');
      useNavigationStore.getState().openContextMenu(track);
    }, LONG_PRESS_MS);
  };

  const handleRowPlay = () => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    void usePlayerStore.getState().play(track, queue);
  };

  const secondaryLine =
    subtitle ??
    [track.artists.join(', '), track.album].filter(Boolean).join(' · ');

  const isDownloading =
    downloadItem?.status === 'queued' || downloadItem?.status === 'downloading';
  const isCompleted = downloadItem?.status === 'completed';
  const downloadPercent =
    downloadItem && downloadItem.bytesTotal > 0
      ? Math.min(
          100,
          Math.round((downloadItem.bytesDownloaded / downloadItem.bytesTotal) * 100),
        )
      : null;

  const handleDownloadClick = () => {
    if (isDownloading) {
      void cancelDownload(track.pluginId, track.id);
      return;
    }
    if (!isCompleted) {
      void downloadTrack(track);
    }
  };

  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchMove={clearLongPress}
      onTouchEnd={clearLongPress}
      onTouchCancel={clearLongPress}
      className={`group flex min-h-[44px] items-center justify-between gap-2 rounded-xl border px-2 transition ${
        compact ? 'py-1.5' : 'py-2'
      } ${
        isActive
          ? 'border-emerald-500/30 bg-emerald-500/10'
          : 'border-transparent hover:bg-zinc-800/60 active:bg-zinc-800/80'
      }`}
    >
      <button
        type="button"
        onClick={handleRowPlay}
        className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 text-left"
      >
        {index !== undefined && (
          <span className="flex w-6 shrink-0 items-center justify-center font-mono text-xs text-zinc-400">
            {isActive ? (
              <Volume2 className="h-4 w-4 text-emerald-400" />
            ) : (
              index + 1
            )}
          </span>
        )}

        {showArtwork && (
          <div
            className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-800 ${
              compact ? 'h-10 w-10' : 'h-11 w-11'
            }`}
          >
            {track.artworkUrl ? (
              <img
                src={track.artworkUrl}
                alt={track.title}
                loading="lazy"
                className="h-full w-full object-cover"
              />
            ) : (
              <Music2 className="h-4 w-4 text-zinc-500" />
            )}
            {isActive && index === undefined && (
              <span className="absolute inset-0 flex items-center justify-center bg-black/50">
                <Volume2 className="h-4 w-4 text-emerald-400" />
              </span>
            )}
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p
              className={`truncate text-sm font-medium ${
                isActive ? 'text-emerald-300' : 'text-zinc-100'
              }`}
            >
              {track.title}
            </p>
            {track.explicit && (
              <span className="shrink-0 rounded bg-zinc-700 px-1 py-0.5 text-[10px] font-bold uppercase leading-none text-zinc-200">
                E
              </span>
            )}
          </div>
          <p className="truncate text-xs text-zinc-400">
            {secondaryLine || 'Unknown artist'}
          </p>
        </div>
      </button>

      <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
        <span className="hidden pr-1.5 font-mono text-xs text-zinc-400 sm:inline">
          {formatDurationMs(track.durationMs)}
        </span>

        <button
          type="button"
          aria-label={isLiked ? `Unlike ${track.title}` : `Like ${track.title}`}
          aria-pressed={isLiked}
          onClick={() => void toggleLike(track)}
          className={`flex min-h-[44px] min-w-[40px] items-center justify-center rounded-lg transition hover:bg-zinc-800 ${
            isLiked ? 'text-rose-400' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Heart className={`h-4 w-4 ${isLiked ? 'fill-current' : ''}`} />
        </button>

        <button
          type="button"
          aria-label={
            isDownloading
              ? `Cancel download ${track.title}`
              : isCompleted
                ? `${track.title} downloaded`
                : `Download ${track.title}`
          }
          title={
            isDownloading
              ? 'Cancel download'
              : isCompleted
                ? 'Downloaded offline'
                : 'Download track'
          }
          onClick={handleDownloadClick}
          className={`flex min-h-[44px] min-w-[40px] items-center justify-center gap-1 rounded-lg px-1.5 transition hover:bg-zinc-800 ${
            isCompleted
              ? 'text-emerald-400'
              : isDownloading
                ? 'text-sky-300'
                : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          {isDownloading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {downloadPercent !== null && (
                <span className="font-mono text-[10px]">{downloadPercent}%</span>
              )}
            </>
          ) : isCompleted ? (
            <Check className="h-4 w-4" />
          ) : (
            <Download className="h-4 w-4" />
          )}
        </button>

        {onRemove && (
          <button
            type="button"
            aria-label={`Remove ${track.title}`}
            onClick={onRemove}
            className="flex min-h-[44px] min-w-[40px] items-center justify-center rounded-lg text-zinc-400 transition hover:bg-red-500/15 hover:text-red-300"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}

        <button
          type="button"
          aria-label={`More actions for ${track.title}`}
          onClick={() => useNavigationStore.getState().openContextMenu(track)}
          className="flex min-h-[44px] min-w-[40px] items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
        >
          <MoreVertical className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
});
