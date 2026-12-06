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
      <h2 className="text-base font-semibold text-zinc-100">{title}</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {items.map((album) => (
          <button
            key={`${album.pluginId}:${album.id}`}
            type="button"
            onClick={() => onOpenAlbum(album)}
            className="group rounded-2xl border border-white/10 bg-zinc-900/60 p-3 text-left transition hover:border-emerald-500/40 hover:bg-zinc-900"
          >
            <div className="mb-2.5 flex aspect-square items-center justify-center overflow-hidden rounded-xl bg-zinc-800">
              {album.artworkUrl ? (
                <img
                  src={album.artworkUrl}
                  alt={album.title}
                  loading="lazy"
                  className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                />
              ) : (
                <Disc className="h-8 w-8 text-zinc-500" />
              )}
            </div>
            <p className="truncate text-sm font-medium text-zinc-100">
              {album.title}
            </p>
            <p className="truncate text-xs text-zinc-400">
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
        className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/10 bg-zinc-900 px-3.5 py-2 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800"
      >
        <ArrowLeft className="h-4 w-4" />
        <span>Back</span>
      </button>

      {/* Artist header */}
      <div className="flex flex-col items-center gap-5 rounded-3xl border border-white/10 bg-zinc-900/60 p-5 text-center sm:flex-row sm:items-end sm:p-6 sm:text-left">
        <div className="flex h-32 w-32 shrink-0 items-center justify-center overflow-hidden rounded-full bg-zinc-800 shadow-lg sm:h-36 sm:w-36">
          {artist?.artworkUrl ? (
            <img
              src={artist.artworkUrl}
              alt={artist.name}
              className="h-full w-full object-cover"
            />
          ) : (
            <User className="h-12 w-12 text-zinc-500" />
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
              Artist
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-zinc-100 md:text-3xl">
              {artist?.name ?? 'Loading artist...'}
            </h1>
            {artist?.followers !== undefined && (
              <p className="text-xs text-zinc-400">
                {artist.followers.toLocaleString()} followers
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5 sm:justify-start">
            <button
              type="button"
              disabled={topTracks.length === 0}
              onClick={() => void play(topTracks[0], topTracks)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
            >
              <Play className="h-4 w-4 fill-current" />
              <span>Play Top Songs</span>
            </button>

            {artist && (
              <button
                type="button"
                aria-pressed={isSaved}
                onClick={() => void toggleSaveArtist(artist)}
                className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-medium transition ${
                  isSaved
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/10 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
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
          <div className="h-14 animate-pulse rounded-2xl bg-zinc-900/60" />
          <div className="h-14 animate-pulse rounded-2xl bg-zinc-900/60" />
          <div className="h-14 animate-pulse rounded-2xl bg-zinc-900/60" />
        </div>
      ) : artistQuery.isError ? (
        <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {(artistQuery.error as Error).message}
        </p>
      ) : (
        <div className="space-y-8">
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-zinc-100">Top Songs</h2>
            {topTracks.length === 0 ? (
              <p className="rounded-2xl border border-white/10 bg-zinc-900/40 px-4 py-6 text-center text-sm text-zinc-400">
                No top songs available.
              </p>
            ) : (
              <div className="rounded-2xl border border-white/10 bg-zinc-900/40 p-1.5 sm:p-2">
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
