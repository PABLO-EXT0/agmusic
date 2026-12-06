import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  Disc,
  Download,
  Play,
} from 'lucide-react';
import { useEffect } from 'react';
import { getAlbum, isTauriRuntime } from '../../services/tauri';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import type { Album } from '../../types';
import { formatDurationMs } from './format';
import { SelectTracksButton } from './BulkSelectionBar';
import { TrackRow } from './TrackRow';

export interface AlbumDetailViewProps {
  pluginId: string;
  albumId: string;
  initialAlbum?: Album;
  onBack: () => void;
}

/** Album detail drill-down displaying metadata, save/download actions, and full tracklist. */
export function AlbumDetailView({
  pluginId,
  albumId,
  initialAlbum,
  onBack,
}: AlbumDetailViewProps) {
  const play = usePlayerStore((s) => s.play);
  const toggleSaveAlbum = useLibraryStore((s) => s.toggleSaveAlbum);
  const isSaved = useLibraryStore((s) =>
    s.savedAlbums.some((a) => a.pluginId === pluginId && a.id === albumId),
  );
  const downloadPlaylist = useDownloadStore((s) => s.downloadPlaylist);
  const downloadQuality = useSettingsStore((s) => s.downloadQuality);

  useEffect(() => {
    const handleBack = (event: Event) => {
      if (event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      onBack();
    };
    window.addEventListener('agmusic:back', handleBack);
    return () => window.removeEventListener('agmusic:back', handleBack);
  }, [onBack]);

  const albumQuery = useQuery({
    queryKey: ['album', pluginId, albumId],
    queryFn: () => getAlbum(pluginId, albumId),
    enabled: isTauriRuntime(),
  });

  const album = albumQuery.data?.album ?? initialAlbum;
  const tracks = albumQuery.data?.tracks ?? [];
  const totalDurationMs = tracks.reduce((sum, t) => sum + t.durationMs, 0);

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-sm font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
        <span>Back</span>
      </button>

      {/* Album header */}
      <div className="flex flex-col gap-5 rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 sm:flex-row sm:items-end sm:p-6">
        <div className="mx-auto flex h-44 w-44 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] sm:mx-0 sm:h-48 sm:w-48">
          {album?.artworkUrl ? (
            <img
              src={album.artworkUrl}
              alt={album.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <Disc className="h-12 w-12 text-[#6D685E]" strokeWidth={1.5} />
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-3 text-center sm:text-left">
          <div className="space-y-1">
            <p className="text-xs font-medium text-[#D4AF6A]">Album</p>
            <h1 className="text-2xl font-semibold tracking-tight text-[#F4F1EA] md:text-3xl">
              {album?.title ?? 'Loading album'}
            </h1>
            {album && (
              <p className="text-sm font-medium text-[#A09A8E]">
                {album.artists.join(', ')}
              </p>
            )}
            <p className="text-xs tabular-nums text-[#6D685E]">
              {[
                album?.releaseYear ? String(album.releaseYear) : null,
                `${tracks.length || album?.trackCount || 0} tracks`,
                totalDurationMs > 0 ? formatDurationMs(totalDurationMs) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={() => void play(tracks[0], tracks)}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] bg-[#F4F1EA] px-5 py-2 text-sm font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
            >
              <Play className="h-4 w-4 fill-current" strokeWidth={1.5} />
              <span>Play all</span>
            </button>

            {album && (
              <button
                type="button"
                aria-pressed={isSaved}
                onClick={() => void toggleSaveAlbum(album)}
                className={`inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border px-4 py-2 text-sm font-medium transition-colors ${
                  isSaved
                    ? 'border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] text-[#D4AF6A]'
                    : 'border-[rgba(244,241,234,0.08)] bg-[#1C1B18] text-[#F4F1EA] hover:bg-[#24221E]'
                }`}
              >
                {isSaved ? (
                  <BookmarkCheck className="h-4 w-4" strokeWidth={1.5} />
                ) : (
                  <Bookmark className="h-4 w-4" strokeWidth={1.5} />
                )}
                <span>{isSaved ? 'Saved' : 'Save'}</span>
              </button>
            )}

            {album && (
              <button
                type="button"
                disabled={tracks.length === 0}
                onClick={() =>
                  void downloadPlaylist(
                    {
                      id: album.id,
                      pluginId: album.pluginId,
                      title: album.title,
                      artworkUrl: album.artworkUrl,
                      owner: album.artists.join(', '),
                      trackCount: tracks.length,
                    },
                    tracks,
                    downloadQuality,
                  )
                }
                className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-4 py-2 text-sm font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:opacity-40"
              >
                <Download className="h-4 w-4" strokeWidth={1.5} />
                <span>Download album</span>
              </button>
            )}

            <SelectTracksButton tracks={tracks} />
          </div>
        </div>
      </div>

      {/* Tracklist */}
      <section className="space-y-2">
        {albumQuery.isLoading ? (
          <div className="space-y-2 rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div
                key={idx}
                className="h-12 rounded-[8px] bg-[#1C1B18]"
              />
            ))}
          </div>
        ) : albumQuery.isError ? (
          <p className="rounded-[10px] border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-4 py-3 text-sm text-[#D96B6B]">
            {(albumQuery.error as Error).message}
          </p>
        ) : tracks.length === 0 ? (
          <p className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
            No tracks returned for this album
          </p>
        ) : (
          <div className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
            {tracks.map((track, idx) => (
              <TrackRow
                key={`${track.pluginId}:${track.id}:${idx}`}
                track={track}
                queue={tracks}
                index={idx}
                showArtwork={false}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
