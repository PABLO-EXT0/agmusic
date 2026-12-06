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
        className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line bg-panel px-3.5 py-2 text-sm font-medium text-fg transition hover:bg-raised"
      >
        <ArrowLeft className="h-4 w-4" />
        <span>Back</span>
      </button>

      {/* Album header */}
      <div className="flex flex-col gap-5 rounded-lg border border-line bg-panel p-4 sm:flex-row sm:items-end sm:p-6">
        <div className="mx-auto flex h-44 w-44 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-raised sm:mx-0 sm:h-48 sm:w-48">
          {album?.artworkUrl ? (
            <img
              src={album.artworkUrl}
              alt={album.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <Disc className="h-14 w-14 text-muted" />
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-3 text-center sm:text-left">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-accent">
              Album
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-fg md:text-3xl">
              {album?.title ?? 'Loading album...'}
            </h1>
            {album && (
              <p className="text-sm font-medium text-muted">
                {album.artists.join(', ')}
              </p>
            )}
            <p className="text-xs text-muted">
              {[
                album?.releaseYear ? String(album.releaseYear) : null,
                `${tracks.length || album?.trackCount || 0} tracks`,
                totalDurationMs > 0 ? formatDurationMs(totalDurationMs) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5 sm:justify-start">
            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={() => void play(tracks[0], tracks)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-page transition disabled:opacity-40"
            >
              <Play className="h-4 w-4 fill-current" />
              <span>Play All</span>
            </button>

            {album && (
              <button
                type="button"
                aria-pressed={isSaved}
                onClick={() => void toggleSaveAlbum(album)}
                className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition ${
                  isSaved
                    ? 'border-accent/40 bg-accent/15 text-accent'
                    : 'border-line bg-panel text-fg hover:bg-raised'
                }`}
              >
                {isSaved ? (
                  <BookmarkCheck className="h-4 w-4" />
                ) : (
                  <Bookmark className="h-4 w-4" />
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
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line bg-panel px-4 py-2.5 text-sm font-medium text-fg transition hover:bg-raised disabled:opacity-40"
              >
                <Download className="h-4 w-4" />
                <span>Download Album</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Tracklist */}
      <section className="space-y-2">
        {albumQuery.isLoading ? (
          <div className="space-y-2 rounded-lg border border-line bg-panel p-4">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div
                key={idx}
                className="h-12 animate-pulse rounded-lg bg-raised"
              />
            ))}
          </div>
        ) : albumQuery.isError ? (
          <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
            {(albumQuery.error as Error).message}
          </p>
        ) : tracks.length === 0 ? (
          <p className="rounded-lg border border-line bg-panel px-4 py-8 text-center text-sm text-muted">
            No tracks returned for this album.
          </p>
        ) : (
          <div className="rounded-lg border border-line bg-panel p-1.5 sm:p-2">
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
