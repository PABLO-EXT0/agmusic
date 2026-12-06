import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  Disc,
  Play,
  User,
} from 'lucide-react';
import { useEffect } from 'react';
import { getArtist, isTauriRuntime } from '../../services/tauri';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import type { Album, Artist } from '../../types';
import { TrackRow } from './TrackRow';

export interface ArtistDetailViewProps {
  pluginId: string;
  artistId: string;
  initialArtist?: Artist;
  onBack: () => void;
}

function ReleaseGrid({
  title,
  items,
  onOpenAlbum,
}: {
  title: string;
  items: Album[];
  onOpenAlbum: (album: Album) => void;
}) {
  if (items.length === 0) {
    return null;
  }

  return (
    <section className="space-y-3">
      <h2 className="text-base font-semibold text-fg">{title}</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {items.map((album) => (
          <button
            key={`${album.pluginId}:${album.id}`}
            type="button"
            onClick={() => onOpenAlbum(album)}
            className="group rounded-lg border border-line bg-panel p-3 text-left transition hover:border-accent/40 hover:bg-panel"
          >
            <div className="mb-2.5 flex aspect-square items-center justify-center overflow-hidden rounded-lg bg-raised">
              {album.artworkUrl ? (
                <img
                  src={album.artworkUrl}
                  alt={album.title}
                  loading="lazy"
                  className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                />
              ) : (
                <Disc className="h-8 w-8 text-muted" />
              )}
            </div>
            <p className="truncate text-sm font-medium text-fg">
              {album.title}
            </p>
            <p className="truncate text-xs text-muted">
              {album.releaseYear ?? album.artists.join(', ')}
            </p>
          </button>
        ))}
      </div>
    </section>
  );
}

/** Artist profile view displaying top songs, albums, singles, and follow/play actions. */
export function ArtistDetailView({
  pluginId,
  artistId,
  initialArtist,
  onBack,
}: ArtistDetailViewProps) {
  const play = usePlayerStore((s) => s.play);
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const toggleSaveArtist = useLibraryStore((s) => s.toggleSaveArtist);
  const isSaved = useLibraryStore((s) =>
    s.savedArtists.some((a) => a.pluginId === pluginId && a.id === artistId),
  );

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

  const artistQuery = useQuery({
    queryKey: ['artist', pluginId, artistId],
    queryFn: () => getArtist(pluginId, artistId),
    enabled: isTauriRuntime(),
  });

  const artist = artistQuery.data?.artist ?? initialArtist;
  const topTracks = artistQuery.data?.topTracks ?? [];
  const albums = artistQuery.data?.albums ?? [];
  const singles = artistQuery.data?.singles ?? [];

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

      {/* Artist header */}
      <div className="flex flex-col items-center gap-5 rounded-lg border border-line bg-panel p-5 text-center sm:flex-row sm:items-end sm:p-6 sm:text-left">
        <div className="flex h-32 w-32 shrink-0 items-center justify-center overflow-hidden rounded-full bg-raised sm:h-36 sm:w-36">
          {artist?.artworkUrl ? (
            <img
              src={artist.artworkUrl}
              alt={artist.name}
              className="h-full w-full object-cover"
            />
          ) : (
            <User className="h-12 w-12 text-muted" />
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-accent">
              Artist
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-fg md:text-3xl">
              {artist?.name ?? 'Loading artist...'}
            </h1>
            {artist?.followers !== undefined && (
              <p className="text-xs text-muted">
                {artist.followers.toLocaleString()} followers
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5 sm:justify-start">
            <button
              type="button"
              disabled={topTracks.length === 0}
              onClick={() => void play(topTracks[0], topTracks)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-page transition disabled:opacity-40"
            >
              <Play className="h-4 w-4 fill-current" />
              <span>Play Top Songs</span>
            </button>

            {artist && (
              <button
                type="button"
                aria-pressed={isSaved}
                onClick={() => void toggleSaveArtist(artist)}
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
                <span>{isSaved ? 'Saved Artist' : 'Save Artist'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {artistQuery.isLoading ? (
        <div className="space-y-3">
          <div className="h-14 animate-pulse rounded-lg bg-panel" />
          <div className="h-14 animate-pulse rounded-lg bg-panel" />
          <div className="h-14 animate-pulse rounded-lg bg-panel" />
        </div>
      ) : artistQuery.isError ? (
        <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {(artistQuery.error as Error).message}
        </p>
      ) : (
        <div className="space-y-8">
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-fg">Top Songs</h2>
            {topTracks.length === 0 ? (
              <p className="rounded-lg border border-line bg-panel px-4 py-6 text-center text-sm text-muted">
                No top songs available.
              </p>
            ) : (
              <div className="rounded-lg border border-line bg-panel p-1.5 sm:p-2">
                {topTracks.map((track, idx) => (
                  <TrackRow
                    key={`${track.pluginId}:${track.id}:${idx}`}
                    track={track}
                    queue={topTracks}
                    index={idx}
                  />
                ))}
              </div>
            )}
          </section>

          <ReleaseGrid
            title="Albums"
            items={albums}
            onOpenAlbum={(album) => openAlbum(album.pluginId, album.id, album)}
          />

          <ReleaseGrid
            title="Singles & EPs"
            items={singles}
            onOpenAlbum={(single) => openAlbum(single.pluginId, single.id, single)}
          />
        </div>
      )}
    </div>
  );
}
