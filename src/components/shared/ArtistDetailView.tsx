import { useQuery } from '@tanstack/react-query';
import {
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
import { BackButton, DetailHeader, MediaCard, Shelf } from './Media';
import { TrackRow } from './TrackRow';
import { btnPrimary, btnSecondary, page, sectionTitle } from './ui';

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
    <Shelf title={title}>
      {items.map((album) => (
        <MediaCard
          key={`${album.pluginId}:${album.id}`}
          title={album.title}
          subtitle={album.releaseYear ? String(album.releaseYear) : album.artists.join(', ')}
          artworkUrl={album.artworkUrl}
          Fallback={Disc}
          onOpen={() => onOpenAlbum(album)}
        />
      ))}
    </Shelf>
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
    <div className={`${page} space-y-8`}>
      <BackButton onClick={onBack} />

      <DetailHeader
        eyebrow="Artist"
        title={artist?.name ?? 'Loading artist'}
        meta={
          artist?.followers !== undefined
            ? `${artist.followers.toLocaleString()} followers`
            : undefined
        }
        art={
          artist?.artworkUrl ? (
            <img src={artist.artworkUrl} alt={artist.name} className="object-cover" />
          ) : (
            <span className="flex items-center justify-center text-muted">
              <User className="h-12 w-12" strokeWidth={1.5} />
            </span>
          )
        }
        actions={
          <>
            <button
              type="button"
              disabled={topTracks.length === 0}
              onClick={() => void play(topTracks[0], topTracks)}
              className={btnPrimary}
            >
              <Play className="h-4 w-4 fill-current" />
              <span>Play top songs</span>
            </button>
            {artist && (
              <button
                type="button"
                aria-pressed={isSaved}
                onClick={() => void toggleSaveArtist(artist)}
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
          </>
        }
      />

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
            <h2 className={sectionTitle}>Top songs</h2>
            {topTracks.length === 0 ? (
              <p className="rounded-xl border border-line px-4 py-6 text-center text-sm text-muted">
                No top songs available.
              </p>
            ) : (
              <div className="-mx-2">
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
            title="Singles and EPs"
            items={singles}
            onOpenAlbum={(single) => openAlbum(single.pluginId, single.id, single)}
          />
        </div>
      )}
    </div>
  );
}
