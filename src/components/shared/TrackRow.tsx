import {
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  Heart,
  Loader2,
  MoreVertical,
  Music2,
  Trash2,
  Volume2,
} from 'lucide-react';
import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { useSelectionStore } from '../../stores/useSelectionStore';
import { mediaKey } from '../../stores/utils';
import type { Track } from '../../types';
import { triggerHaptic } from '../../utils/haptics';
import { formatDurationMs } from './format';
import { Art } from './Art';

export interface TrackRowProps {
  track: Track;
  queue?: Track[];
  index?: number;
  showArtwork?: boolean;
  subtitle?: string;
  compact?: boolean;
  bitrateLabel?: string;
  onRemove?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  disableMoveUp?: boolean;
  disableMoveDown?: boolean;
}

const LONG_PRESS_MS = 500;
const ENTRANCE_CAP = 12;
/** Track ids whose entrance animation already played, so virtualized remounts do not replay it. */
const entranceSeen = new Set<string>();

/** Reusable track row with playback, bitrate tag, like toggle, download progress, and long-press menu. */
export const TrackRow = memo(function TrackRow({
  track,
  queue,
  index,
  showArtwork = true,
  subtitle,
  compact = false,
  bitrateLabel,
  onRemove,
  onMoveUp,
  onMoveDown,
  disableMoveUp = false,
  disableMoveDown = false,
}: TrackRowProps) {
  const isActive = usePlayerStore(
    (s) =>
      s.playback.currentTrack?.id === track.id &&
      s.playback.currentTrack?.pluginId === track.pluginId,
  );
  const activeStreamBitrate = usePlayerStore((s) =>
    s.playback.currentTrack?.id === track.id &&
    s.playback.currentTrack?.pluginId === track.pluginId
      ? s.playback.currentStream?.bitrate
      : undefined,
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

  const selectionMode = useSelectionStore((s) => s.selectionMode);
  const isSelected = useSelectionStore((s) =>
    Boolean(s.selectedByKey[mediaKey(track.pluginId, track.id)]),
  );
  const toggleTrackSelection = useSelectionStore((s) => s.toggleTrack);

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
    if (selectionMode) {
      return;
    }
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
    if (selectionMode) {
      toggleTrackSelection(track);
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

  const effectiveBitrateTag =
    bitrateLabel ??
    (activeStreamBitrate
      ? `${activeStreamBitrate} kbps`
      : isCompleted && downloadItem?.bitrate
        ? `${downloadItem.bitrate} kbps`
        : undefined);

  const handleDownloadClick = () => {
    if (isDownloading) {
      void cancelDownload(track.pluginId, track.id);
      return;
    }
    if (!isCompleted) {
      void downloadTrack(track);
    }
  };

  const [animateEntrance] = useState(() => {
    if (index === undefined || index >= ENTRANCE_CAP || entranceSeen.has(track.id)) return false;
    entranceSeen.add(track.id);
    return true;
  });

  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchMove={clearLongPress}
      onTouchEnd={clearLongPress}
      onTouchCancel={clearLongPress}
      style={{ '--i': Math.min(index ?? 0, 12) } as CSSProperties}
      className={`tr-row ${animateEntrance ? 'tr-row-enter' : ''} group flex items-center justify-between gap-2 rounded-[var(--r-row)] border px-2 ${
        compact ? 'py-1' : 'py-1.5'
      } ${
        selectionMode && isSelected
          ? 'border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.12)]'
          : isActive
            ? 'tr-row-active border-[rgba(212,175,106,0.36)] bg-[#1C1B18]'
            : 'border-transparent hover:border-[rgba(244,241,234,0.06)] hover:bg-[#1C1B18]/75'
      }`}
    >
      <button
        type="button"
        aria-pressed={selectionMode ? isSelected : undefined}
        onClick={handleRowPlay}
        style={{ columnGap: 'var(--row-gap)' }}
        className="flex min-h-[44px] min-w-0 flex-1 items-center text-left"
      >
        {selectionMode && (
          <span
            aria-hidden="true"
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] border transition-colors ${
              isSelected
                ? 'border-[#D4AF6A] bg-[#D4AF6A] text-[#0A0A09]'
                : 'border-[rgba(244,241,234,0.28)] bg-[#0E0D0B] text-transparent'
            }`}
          >
            <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
          </span>
        )}
        {index !== undefined && (
          <span className="flex w-6 shrink-0 items-center justify-center text-xs tabular-nums text-[#6D685E]">
            {isActive ? (
              <Volume2 className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
            ) : (
              index + 1
            )}
          </span>
        )}

        {showArtwork && (
          <div
            style={{
              width: compact ? 'max(32px, calc(var(--row-h) - 16px))' : 'max(32px, calc(var(--row-h) - 12px))',
              height: compact ? 'max(32px, calc(var(--row-h) - 16px))' : 'max(32px, calc(var(--row-h) - 12px))',
            }}
            className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]"
          >
            {track.artworkUrl ? (
              <Art
                src={track.artworkUrl}
                alt={track.title}
                loading="lazy"
                className="h-full w-full object-cover"
              />
            ) : (
              <Music2 className="h-4 w-4 text-[#6D685E]" strokeWidth={1.5} />
            )}
            {isActive && index === undefined && (
              <span className="absolute inset-0 flex items-center justify-center bg-[#0A0A09]/60">
                <Volume2 className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
              </span>
            )}
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p
              className={`truncate text-sm font-medium ${
                isActive ? 'text-[#D4AF6A]' : 'text-[#F4F1EA]'
              }`}
            >
              {track.title}
            </p>
            {track.explicit && (
              <span className="shrink-0 rounded-[4px] border border-[rgba(244,241,234,0.14)] bg-[#1C1B18] px-1 py-0.5 text-[10px] font-medium leading-none text-[#A09A8E]">
                E
              </span>
            )}
          </div>
          <p className="truncate text-xs text-[#A09A8E]">
            {secondaryLine || 'Unknown artist'}
          </p>
        </div>
      </button>

      <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
        {effectiveBitrateTag && (
          <span className="hidden rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#131210] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-[#D4AF6A] sm:inline-block">
            {effectiveBitrateTag}
          </span>
        )}

        <span className="hidden min-w-[40px] pr-1.5 text-right text-xs tabular-nums text-[#6D685E] sm:inline">
          {formatDurationMs(track.durationMs)}
        </span>

        <button
          type="button"
          aria-label={isLiked ? `Unlike ${track.title}` : `Like ${track.title}`}
          aria-pressed={isLiked}
          onClick={() => void toggleLike(track)}
          className={`flex min-h-[40px] min-w-[36px] items-center justify-center rounded-full transition-colors hover:bg-[#24221E] ${
            isLiked ? 'text-[#D4AF6A]' : 'text-[#6D685E] hover:text-[#F4F1EA]'
          }`}
        >
          <Heart
            className={`h-4 w-4 ${isLiked ? 'fill-current' : ''}`}
            strokeWidth={1.5}
          />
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
          className={`flex min-h-[40px] min-w-[36px] items-center justify-center gap-1 rounded-full px-1.5 transition-colors hover:bg-[#24221E] ${
            isCompleted
              ? 'text-[#7FB685]'
              : isDownloading
                ? 'text-[#D4AF6A]'
                : 'text-[#6D685E] hover:text-[#F4F1EA]'
          }`}
        >
          {isDownloading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
              {downloadPercent !== null && (
                <span className="text-[11px] tabular-nums">{downloadPercent}%</span>
              )}
            </>
          ) : isCompleted ? (
            <Check className="h-4 w-4" strokeWidth={1.5} />
          ) : (
            <Download className="h-4 w-4" strokeWidth={1.5} />
          )}
        </button>

        {onMoveUp && (
          <button
            type="button"
            aria-label={`Move ${track.title} up`}
            disabled={disableMoveUp}
            onClick={onMoveUp}
            className="flex min-h-[40px] min-w-[32px] items-center justify-center rounded-full text-[#6D685E] transition-colors hover:bg-[#24221E] hover:text-[#F4F1EA] disabled:opacity-30"
          >
            <ChevronUp className="h-4 w-4" strokeWidth={1.5} />
          </button>
        )}

        {onMoveDown && (
          <button
            type="button"
            aria-label={`Move ${track.title} down`}
            disabled={disableMoveDown}
            onClick={onMoveDown}
            className="flex min-h-[40px] min-w-[32px] items-center justify-center rounded-full text-[#6D685E] transition-colors hover:bg-[#24221E] hover:text-[#F4F1EA] disabled:opacity-30"
          >
            <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
          </button>
        )}

        {onRemove && (
          <button
            type="button"
            aria-label={`Remove ${track.title}`}
            onClick={onRemove}
            className="flex min-h-[40px] min-w-[36px] items-center justify-center rounded-full text-[#6D685E] transition-colors hover:bg-[#24221E] hover:text-[#D96B6B]"
          >
            <Trash2 className="h-4 w-4" strokeWidth={1.5} />
          </button>
        )}

        <button
          type="button"
          aria-label={`More actions for ${track.title}`}
          onClick={() => useNavigationStore.getState().openContextMenu(track)}
          className="flex min-h-[40px] min-w-[36px] items-center justify-center rounded-full text-[#6D685E] transition-colors hover:bg-[#24221E] hover:text-[#F4F1EA]"
        >
          <MoreVertical className="h-4 w-4" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
});
