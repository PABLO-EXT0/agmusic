import { useQuery } from '@tanstack/react-query';
import {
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
import { BackButton, DetailHeader } from './Media';
import { TrackRow } from './TrackRow';
import { btnPrimary, btnSecondary, page } from './ui';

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
    <div className={`${page} space-y-8`}>
      <BackButton onClick={onBack} />

      <DetailHeader
        eyebrow="Album"
        title={album?.title ?? 'Loading album'}
        meta={[
          album?.artists.join(', '),
          album?.releaseYear ? String(album.releaseYear) : null,
          `${tracks.length || album?.trackCount || 0} tracks`,
          totalDurationMs > 0 ? formatDurationMs(totalDurationMs) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
        art={
          album?.artworkUrl ? (
            <img src={album.artworkUrl} alt={album.title} className="object-cover" />
          ) : (
            <span className="flex items-center justify-center text-muted">
              <Disc className="h-14 w-14" strokeWidth={1.5} />
            </span>
          )
        }
        actions={
          <>
            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={() => void play(tracks[0], tracks)}
              className={btnPrimary}
            >
              <Play className="h-4 w-4 fill-current" />
              <span>Play</span>
            </button>
            {album && (
              <button
                type="button"
                aria-pressed={isSaved}
                onClick={() => void toggleSaveAlbum(album)}
                className={btnSecondary}
              >
                {isSaved ? (
                  <BookmarkCheck className="h-4 w-4 text-accent" strokeWidth={1.5} />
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
                className={btnSecondary}
              >
                <Download className="h-4 w-4" strokeWidth={1.5} />
                <span>Download</span>
              </button>
            )}
          </>
        }
      />

      {/* Tracklist */}
      <section className="space-y-2">
        {albumQuery.isLoading ? (
          <div className="space-y-2">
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
          <p className="rounded-xl border border-line px-4 py-8 text-center text-sm text-muted">
            No tracks returned for this album.
          </p>
        ) : (
          <div className="-mx-2">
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
