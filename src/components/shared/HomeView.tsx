import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Disc,
  Download,
  ListMusic,
  Music2,
  Pause,
  Play,
  Settings,
  WifiOff,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  getHomeFeed,
  getPlaylistTracks,
  getUserPlaylists,
  isTauriRuntime,
} from '../../services/tauri';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { usePluginStore } from '../../stores/usePluginStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { mediaKey } from '../../stores/utils';
import type { Playlist, Track } from '../../types';
import { PullToRefresh } from './PullToRefresh';
import { BackButton, DetailHeader, MediaCard, Shelf } from './Media';
import { TrackRow } from './TrackRow';
import { btnGhost, btnPrimary, btnSecondary, page, sectionTitle } from './ui';

function TrackShelf({
  title,
  tracks,
  currentTrackId,
  onPlay,
}: {
  title: string;
  tracks: Track[];
  currentTrackId?: string;
  onPlay: (track: Track, queue: Track[]) => void;
}) {
  const openContextMenu = useNavigationStore((s) => s.openContextMenu);
  return (
    <Shelf title={title}>
      {tracks.map((track, idx) => (
        <MediaCard
          key={`${track.pluginId}:${track.id}:${idx}`}
          title={track.title}
          subtitle={track.artists.join(', ')}
          artworkUrl={track.artworkUrl}
          Fallback={Music2}
          active={currentTrackId === track.id}
          onOpen={() => onPlay(track, tracks)}
          onMore={() => openContextMenu(track)}
        />
      ))}
    </Shelf>
  );
}

/** Home discovery view with Continue Listening, Quick Picks, Recently Played, and catalog feed carousels. */
export function HomeView() {
  const activeCatalogPluginId = usePluginStore((s) => s.activeCatalogPluginId);
  const playback = usePlayerStore((s) => s.playback);
  const play = usePlayerStore((s) => s.play);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const openNowPlaying = usePlayerStore((s) => s.openNowPlaying);

  const likedTracks = useLibraryStore((s) => s.likedTracks);
  const history = useLibraryStore((s) => s.history);

  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const queryClient = useQueryClient();
  const downloadPlaylist = useDownloadStore((s) => s.downloadPlaylist);
  const downloadQuality = useSettingsStore((s) => s.downloadQuality);
  const offlineMode = useSettingsStore((s) => s.offlineMode);
  const setOfflineMode = useSettingsStore((s) => s.setOfflineMode);

  const [selectedPlaylist, setSelectedPlaylist] = useState<Playlist | null>(null);

  useEffect(() => {
    if (!selectedPlaylist) {
      return;
    }
    const handleBack = (event: Event) => {
      if (event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      setSelectedPlaylist(null);
    };
    window.addEventListener('agmusic:back', handleBack);
    return () => window.removeEventListener('agmusic:back', handleBack);
  }, [selectedPlaylist]);

  const canQueryCatalog = isTauriRuntime() && Boolean(activeCatalogPluginId);

  const feedQuery = useQuery({
    queryKey: ['homeFeed', activeCatalogPluginId],
    queryFn: () => getHomeFeed(activeCatalogPluginId ?? undefined),
    enabled: canQueryCatalog,
  });

  const userPlaylistsQuery = useQuery({
    queryKey: ['userPlaylists', activeCatalogPluginId],
    queryFn: () => getUserPlaylists(activeCatalogPluginId ?? undefined),
    enabled: canQueryCatalog,
  });

  const playlistTracksQuery = useQuery({
    queryKey: ['playlistTracks', selectedPlaylist?.pluginId, selectedPlaylist?.id],
    queryFn: () =>
      getPlaylistTracks(selectedPlaylist!.pluginId, selectedPlaylist!.id),
    enabled: isTauriRuntime() && Boolean(selectedPlaylist),
  });

  const quickPicks = useMemo(() => {
    const seen = new Set<string>();
    const collected: Track[] = [];
    const feedTracks = (feedQuery.data ?? []).flatMap((section) => section.tracks);

    for (const track of [...likedTracks, ...history, ...feedTracks]) {
      const key = mediaKey(track.pluginId, track.id);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      collected.push(track);
      if (collected.length >= 8) {
        break;
      }
    }
    return collected;
  }, [likedTracks, history, feedQuery.data]);

  const currentTrack = playback.currentTrack;
  const isPlaying = playback.status === 'playing';

  const handleRefreshHome = async () => {
    await queryClient.invalidateQueries({ queryKey: ['homeFeed'] });
    await queryClient.invalidateQueries({ queryKey: ['userPlaylists'] });
    await feedQuery.refetch();
  };

  if (selectedPlaylist) {
    const tracks = playlistTracksQuery.data ?? [];
    return (
      <div className={`${page} space-y-8`}>
        <BackButton onClick={() => setSelectedPlaylist(null)} label="Home" />
        <DetailHeader
          eyebrow="Playlist"
          title={selectedPlaylist.title}
          meta={`${tracks.length || selectedPlaylist.trackCount} tracks${selectedPlaylist.owner ? ` · ${selectedPlaylist.owner}` : ''}`}
          art={
            selectedPlaylist.artworkUrl ? (
              <img src={selectedPlaylist.artworkUrl} alt="" className="object-cover" />
            ) : (
              <span className="flex items-center justify-center text-muted">
                <ListMusic className="h-12 w-12" strokeWidth={1.5} />
              </span>
            )
          }
          actions={
            <>
              <button type="button" disabled={tracks.length === 0} onClick={() => void play(tracks[0], tracks)} className={btnPrimary}>
                <Play className="h-4 w-4 fill-current" />
                <span>Play</span>
              </button>
              <button
                type="button"
                disabled={tracks.length === 0}
                onClick={() => void downloadPlaylist(selectedPlaylist, tracks, downloadQuality)}
                className={btnSecondary}
              >
                <Download className="h-4 w-4" strokeWidth={1.5} />
                <span>Download</span>
              </button>
            </>
          }
        />
        {playlistTracksQuery.isLoading ? (
          <p className="text-sm text-muted">Loading tracks</p>
        ) : playlistTracksQuery.isError ? (
          <p className="rounded-xl border border-red-500/30 px-4 py-3 text-sm text-red-300">
            {(playlistTracksQuery.error as Error).message}
          </p>
        ) : (
          <div className="-mx-2">
            {tracks.map((track, idx) => (
              <TrackRow key={`${track.pluginId}:${track.id}:${idx}`} track={track} queue={tracks} index={idx} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <PullToRefresh onRefresh={handleRefreshHome}>
      <div className={`${page} space-y-12`}>
        <h1 className="t-display text-3xl text-fg md:text-5xl">Home</h1>

        {offlineMode && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line-strong px-4 py-3 text-sm text-fg-2">
            <span className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.5} />
              Offline mode is on. Streaming is disabled; play from Downloads in Library.
            </span>
            <span className="flex items-center gap-2">
              <button type="button" onClick={() => setActiveTab('library')} className={`${btnSecondary} h-9`}>
                Open library
              </button>
              <button type="button" onClick={() => void setOfflineMode(false)} className={`${btnGhost} h-9`}>
                Go online
              </button>
            </span>
          </div>
        )}

        {/* Lead: continue listening beside quick picks */}
        {(currentTrack || quickPicks.length > 0) && (
          <section className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            {currentTrack && (
              <div className="space-y-4">
                <h2 className={sectionTitle}>Continue listening</h2>
                <div className="overflow-hidden rounded-xl border border-line bg-panel">
                  <button
                    type="button"
                    onClick={openNowPlaying}
                    aria-label="Open full player"
                    className="block aspect-[16/10] w-full bg-raised"
                  >
                    {currentTrack.artworkUrl ? (
                      <img src={currentTrack.artworkUrl} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center text-muted">
                        <Music2 className="h-10 w-10" strokeWidth={1.5} />
                      </span>
                    )}
                  </button>
                  <div className="flex items-center justify-between gap-4 p-4">
                    <div className="min-w-0">
                      <p className="truncate text-base font-medium text-fg">{currentTrack.title}</p>
                      <p className="truncate text-sm text-muted">
                        {currentTrack.artists.join(', ')}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={isPlaying ? 'Pause playback' : 'Resume playback'}
                      onClick={() => void togglePlayPause()}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-page"
                    >
                      {isPlaying ? (
                        <Pause className="h-5 w-5 fill-current" />
                      ) : (
                        <Play className="h-5 w-5 translate-x-0.5 fill-current" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {quickPicks.length > 0 && (
              <div className="min-w-0 space-y-4">
                <div className="flex items-end justify-between gap-4">
                  <h2 className={sectionTitle}>Quick picks</h2>
                  <button
                    type="button"
                    onClick={() => void play(quickPicks[0], quickPicks)}
                    className={`${btnSecondary} h-9 px-3`}
                  >
                    <Play className="h-3.5 w-3.5 fill-current text-accent" />
                    <span>Play all</span>
                  </button>
                </div>
                <div className="-mx-2">
                  {quickPicks.map((track, idx) => (
                    <TrackRow
                      key={`${track.pluginId}:${track.id}:${idx}`}
                      track={track}
                      queue={quickPicks}
                      compact
                    />
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {history.length > 0 && (
          <TrackShelf
            title="Recently played"
            tracks={history.slice(0, 15)}
            currentTrackId={currentTrack?.id}
            onPlay={(track, queue) => void play(track, queue)}
          />
        )}

        {!activeCatalogPluginId ? (
          <div className="rounded-xl border border-dashed border-line-strong p-8 text-center">
            <p className="text-base font-medium text-fg">No catalog source enabled</p>
            <p className="mx-auto mt-1 max-w-sm text-sm text-muted">
              Enable a catalog plugin such as YouTube Music to load recommendations.
            </p>
            <button type="button" onClick={() => setActiveTab('settings')} className={`${btnPrimary} mt-5`}>
              <Settings className="h-4 w-4" strokeWidth={1.5} />
              <span>Open settings</span>
            </button>
          </div>
        ) : (
          <>
            {(userPlaylistsQuery.data ?? []).length > 0 && (
              <Shelf title="Your playlists">
                {(userPlaylistsQuery.data ?? []).map((playlist) => (
                  <MediaCard
                    key={`${playlist.pluginId}:${playlist.id}`}
                    title={playlist.title}
                    subtitle={`${playlist.trackCount} tracks`}
                    artworkUrl={playlist.artworkUrl}
                    Fallback={ListMusic}
                    onOpen={() => setSelectedPlaylist(playlist)}
                  />
                ))}
              </Shelf>
            )}

            {feedQuery.isLoading ? (
              <div className="space-y-4">
                <div className="h-6 w-40 animate-pulse rounded-md bg-raised" />
                <div className="flex gap-4 overflow-hidden">
                  {Array.from({ length: 5 }).map((_, idx) => (
                    <div key={idx} className="aspect-square w-40 shrink-0 animate-pulse rounded-lg bg-panel" />
                  ))}
                </div>
              </div>
            ) : feedQuery.isError ? (
              <p className="rounded-xl border border-red-500/30 px-4 py-3 text-sm text-red-300">
                {(feedQuery.error as Error).message}
              </p>
            ) : (feedQuery.data ?? []).length === 0 ? (
              <p className="text-sm text-muted">No recommendations yet. Search for something to get started.</p>
            ) : (
              (feedQuery.data ?? []).map((section) => (
                <div key={section.id} className="space-y-12">
                  {section.tracks.length > 0 && (
                    <TrackShelf
                      title={section.title}
                      tracks={section.tracks}
                      currentTrackId={currentTrack?.id}
                      onPlay={(track, queue) => void play(track, queue)}
                    />
                  )}
                  {section.albums.length > 0 && (
                    <Shelf title={section.tracks.length > 0 ? `${section.title}: albums` : section.title}>
                      {section.albums.map((album) => (
                        <MediaCard
                          key={`${album.pluginId}:${album.id}`}
                          title={album.title}
                          subtitle={album.artists.join(', ')}
                          artworkUrl={album.artworkUrl}
                          Fallback={Disc}
                          onOpen={() => openAlbum(album.pluginId, album.id, album)}
                        />
                      ))}
                    </Shelf>
                  )}
                  {section.playlists.length > 0 && (
                    <Shelf title={section.tracks.length + section.albums.length > 0 ? `${section.title}: playlists` : section.title}>
                      {section.playlists.map((playlist) => (
                        <MediaCard
                          key={`${playlist.pluginId}:${playlist.id}`}
                          title={playlist.title}
                          subtitle={`${playlist.trackCount} tracks${playlist.owner ? ` · ${playlist.owner}` : ''}`}
                          artworkUrl={playlist.artworkUrl}
                          Fallback={ListMusic}
                          onOpen={() => setSelectedPlaylist(playlist)}
                        />
                      ))}
                    </Shelf>
                  )}
                </div>
              ))
            )}
          </>
        )}
      </div>
    </PullToRefresh>
  );
}
