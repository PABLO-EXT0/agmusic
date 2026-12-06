import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Disc,
  Download,
  ListMusic,
  MoreVertical,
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
import { TrackRow } from './TrackRow';

function HorizontalTrackStrip({
  tracks,
  currentTrackId,
  onPlay,
}: {
  tracks: Track[];
  currentTrackId?: string;
  onPlay: (track: Track, queue: Track[]) => void;
}) {
  const openContextMenu = useNavigationStore((s) => s.openContextMenu);

  return (
    <div className="flex gap-3 overflow-x-auto pb-2">
      {tracks.map((track, idx) => {
        const isActive = currentTrackId === track.id;
        return (
          <div
            key={`${track.pluginId}:${track.id}:${idx}`}
            className={`group flex w-36 shrink-0 flex-col rounded-2xl border p-2.5 transition sm:w-40 ${
              isActive
                ? 'border-emerald-500/40 bg-emerald-500/10'
                : 'border-white/10 bg-zinc-900/60 hover:border-white/20 hover:bg-zinc-900'
            }`}
          >
            <button
              type="button"
              onClick={() => onPlay(track, tracks)}
              className="relative mb-2.5 flex aspect-square w-full items-center justify-center overflow-hidden rounded-xl bg-zinc-800"
            >
              {track.artworkUrl ? (
                <img
                  src={track.artworkUrl}
                  alt={track.title}
                  loading="lazy"
                  className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                />
              ) : (
                <Music2 className="h-8 w-8 text-zinc-500" />
              )}
              <span className="absolute bottom-2 right-2 flex h-9 w-9 items-center justify-center rounded-full bg-emerald-500 text-zinc-950 shadow-lg opacity-95 transition group-hover:scale-105">
                <Play className="h-4 w-4 translate-x-0.5 fill-current" />
              </span>
            </button>

            <div className="flex items-start justify-between gap-1">
              <button
                type="button"
                onClick={() => onPlay(track, tracks)}
                className="min-w-0 flex-1 text-left"
              >
                <p
                  className={`truncate text-sm font-medium ${
                    isActive ? 'text-emerald-300' : 'text-zinc-100'
                  }`}
                >
                  {track.title}
                </p>
                <p className="truncate text-xs text-zinc-400">
                  {track.artists.join(', ')}
                </p>
              </button>
              <button
                type="button"
                aria-label={`More options for ${track.title}`}
                onClick={() => openContextMenu(track)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <MoreVertical className="h-4 w-4" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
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
      <div className="mx-auto max-w-5xl space-y-5 p-4 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setSelectedPlaylist(null)}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/10 bg-zinc-900 px-3.5 py-2 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Home</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={() => void play(tracks[0], tracks)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
            >
              <Play className="h-4 w-4 fill-current" />
              <span>Play All</span>
            </button>
            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={() =>
                void downloadPlaylist(selectedPlaylist, tracks, downloadQuality)
              }
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/10 bg-zinc-900 px-4 py-2 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
            >
              <Download className="h-4 w-4" />
              <span>Download Playlist</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-4 rounded-2xl border border-white/10 bg-zinc-900/60 p-4">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-zinc-800">
            {selectedPlaylist.artworkUrl ? (
              <img
                src={selectedPlaylist.artworkUrl}
                alt={selectedPlaylist.title}
                className="h-full w-full object-cover"
              />
            ) : (
              <ListMusic className="h-7 w-7 text-emerald-400" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold text-zinc-100">
              {selectedPlaylist.title}
            </h2>
            <p className="truncate text-xs text-zinc-400">
              {tracks.length || selectedPlaylist.trackCount} tracks
              {selectedPlaylist.owner ? ` · ${selectedPlaylist.owner}` : ''}
            </p>
          </div>
        </div>

        {playlistTracksQuery.isLoading ? (
          <p className="text-sm text-zinc-400">Loading playlist tracks...</p>
        ) : playlistTracksQuery.isError ? (
          <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
            {(playlistTracksQuery.error as Error).message}
          </p>
        ) : (
          <div className="rounded-2xl border border-white/10 bg-zinc-900/40 p-1.5 sm:p-2">
            {tracks.map((track, idx) => (
              <TrackRow
                key={`${track.pluginId}:${track.id}:${idx}`}
                track={track}
                queue={tracks}
                index={idx}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <PullToRefresh onRefresh={handleRefreshHome}>
      <div className="mx-auto max-w-6xl space-y-8 p-4 md:p-6">
        {offlineMode && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                Offline-Only Mode is active. Network streaming is disabled; open Downloads in Library or disable Offline Mode to stream.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveTab('library')}
                className="rounded-lg bg-zinc-900 px-3 py-1.5 font-medium text-zinc-100 hover:bg-zinc-800"
              >
                Open Library
              </button>
              <button
                type="button"
                onClick={() => void setOfflineMode(false)}
                className="rounded-lg bg-amber-500/25 px-3 py-1.5 font-semibold text-amber-100 hover:bg-amber-500/35"
              >
                Disable Offline Mode
              </button>
            </div>
          </div>
        )}
        {/* Continue Listening hero */}
      {currentTrack && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-zinc-100">
            Continue Listening
          </h2>
          <div className="flex items-center justify-between gap-4 rounded-3xl border border-emerald-500/25 bg-gradient-to-r from-emerald-500/15 via-zinc-900/90 to-zinc-900/80 p-4">
            <button
              type="button"
              onClick={openNowPlaying}
              className="flex min-w-0 flex-1 items-center gap-4 text-left"
            >
              <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-zinc-800 shadow-md sm:h-20 sm:w-20">
                {currentTrack.artworkUrl ? (
                  <img
                    src={currentTrack.artworkUrl}
                    alt={currentTrack.title}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <Music2 className="h-7 w-7 text-zinc-500" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                  {isPlaying ? 'Now Playing' : 'Paused'}
                </p>
                <p className="truncate text-base font-semibold text-zinc-100 sm:text-lg">
                  {currentTrack.title}
                </p>
                <p className="truncate text-xs text-zinc-400 sm:text-sm">
                  {currentTrack.artists.join(', ')}
                  {currentTrack.album ? ` · ${currentTrack.album}` : ''}
                </p>
              </div>
            </button>

            <button
              type="button"
              aria-label={isPlaying ? 'Pause playback' : 'Resume playback'}
              onClick={() => void togglePlayPause()}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-zinc-950 shadow-lg transition hover:bg-emerald-400"
            >
              {isPlaying ? (
                <Pause className="h-5 w-5 fill-current" />
              ) : (
                <Play className="h-5 w-5 translate-x-0.5 fill-current" />
              )}
            </button>
          </div>
        </section>
      )}

      {/* Quick Picks */}
      {quickPicks.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-zinc-100">Quick Picks</h2>
            <button
              type="button"
              onClick={() => void play(quickPicks[0], quickPicks)}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-white/10 bg-zinc-900 px-3 py-1 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
            >
              <Play className="h-3 w-3 fill-current text-emerald-400" />
              <span>Play All</span>
            </button>
          </div>
          <div className="grid grid-cols-1 gap-1 rounded-2xl border border-white/10 bg-zinc-900/40 p-1.5 lg:grid-cols-2">
            {quickPicks.map((track, idx) => (
              <TrackRow
                key={`${track.pluginId}:${track.id}:${idx}`}
                track={track}
                queue={quickPicks}
                compact
              />
            ))}
          </div>
        </section>
      )}

      {/* Recently Played */}
      {history.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-zinc-100">
            Recently Played
          </h2>
          <HorizontalTrackStrip
            tracks={history.slice(0, 15)}
            currentTrackId={currentTrack?.id}
            onPlay={(track, queue) => void play(track, queue)}
          />
        </section>
      )}

      {/* Catalog Feed & Playlists */}
      {!activeCatalogPluginId ? (
        <div className="rounded-2xl border border-dashed border-white/15 bg-zinc-900/40 p-8 text-center">
          <Music2 className="mx-auto mb-2 h-8 w-8 text-zinc-500" />
          <p className="text-sm font-medium text-zinc-200">
            No catalog plugin enabled
          </p>
          <p className="mt-1 text-xs text-zinc-400">
            Enable a catalog plugin such as YouTube Music in Settings to load
            personalized recommendations.
          </p>
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400"
          >
            <Settings className="h-4 w-4" />
            <span>Open Settings & Plugins</span>
          </button>
        </div>
      ) : (
        <div className="space-y-8">
          {(userPlaylistsQuery.data ?? []).length > 0 && (
            <section className="space-y-3">
              <h2 className="text-base font-semibold text-zinc-100">
                Catalog Playlists
              </h2>
              <div className="flex gap-3 overflow-x-auto pb-2">
                {(userPlaylistsQuery.data ?? []).map((playlist) => (
                  <button
                    key={`${playlist.pluginId}:${playlist.id}`}
                    type="button"
                    onClick={() => setSelectedPlaylist(playlist)}
                    className="group flex w-40 shrink-0 flex-col rounded-2xl border border-white/10 bg-zinc-900/60 p-2.5 text-left transition hover:border-emerald-500/40 hover:bg-zinc-900"
                  >
                    <div className="mb-2.5 flex aspect-square w-full items-center justify-center overflow-hidden rounded-xl bg-zinc-800">
                      {playlist.artworkUrl ? (
                        <img
                          src={playlist.artworkUrl}
                          alt={playlist.title}
                          loading="lazy"
                          className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <ListMusic className="h-8 w-8 text-emerald-400" />
                      )}
                    </div>
                    <p className="truncate text-sm font-medium text-zinc-100">
                      {playlist.title}
                    </p>
                    <p className="truncate text-xs text-zinc-400">
                      {playlist.trackCount} tracks
                    </p>
                  </button>
                ))}
              </div>
            </section>
          )}

          {feedQuery.isLoading ? (
            <div className="space-y-4">
              <div className="h-5 w-40 animate-pulse rounded bg-zinc-800" />
              <div className="flex gap-3 overflow-hidden">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-48 w-36 shrink-0 animate-pulse rounded-2xl bg-zinc-900"
                  />
                ))}
              </div>
            </div>
          ) : feedQuery.isError ? (
            <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
              {(feedQuery.error as Error).message}
            </p>
          ) : (feedQuery.data ?? []).length === 0 ? (
            <p className="text-sm text-zinc-400">
              No feed recommendations available yet. Try searching for tracks!
            </p>
          ) : (
            (feedQuery.data ?? []).map((section) => (
              <section key={section.id} className="space-y-3">
                <h2 className="text-base font-semibold text-zinc-100">
                  {section.title}
                </h2>

                {section.tracks.length > 0 && (
                  <HorizontalTrackStrip
                    tracks={section.tracks}
                    currentTrackId={currentTrack?.id}
                    onPlay={(track, queue) => void play(track, queue)}
                  />
                )}

                {section.albums.length > 0 && (
                  <div className="flex gap-3 overflow-x-auto pb-2">
                    {section.albums.map((album) => (
                      <button
                        key={`${album.pluginId}:${album.id}`}
                        type="button"
                        onClick={() => openAlbum(album.pluginId, album.id, album)}
                        className="group flex w-36 shrink-0 flex-col rounded-2xl border border-white/10 bg-zinc-900/60 p-2.5 text-left transition hover:border-emerald-500/40 hover:bg-zinc-900 sm:w-40"
                      >
                        <div className="mb-2.5 flex aspect-square w-full items-center justify-center overflow-hidden rounded-xl bg-zinc-800">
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
                          {album.artists.join(', ')}
                        </p>
                      </button>
                    ))}
                  </div>
                )}

                {section.playlists.length > 0 && (
                  <div className="flex gap-3 overflow-x-auto pb-2">
                    {section.playlists.map((playlist) => (
                      <button
                        key={`${playlist.pluginId}:${playlist.id}`}
                        type="button"
                        onClick={() => setSelectedPlaylist(playlist)}
                        className="group flex w-36 shrink-0 flex-col rounded-2xl border border-white/10 bg-zinc-900/60 p-2.5 text-left transition hover:border-emerald-500/40 hover:bg-zinc-900 sm:w-40"
                      >
                        <div className="mb-2.5 flex aspect-square w-full items-center justify-center overflow-hidden rounded-xl bg-zinc-800">
                          {playlist.artworkUrl ? (
                            <img
                              src={playlist.artworkUrl}
                              alt={playlist.title}
                              loading="lazy"
                              className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                            />
                          ) : (
                            <ListMusic className="h-8 w-8 text-emerald-400" />
                          )}
                        </div>
                        <p className="truncate text-sm font-medium text-zinc-100">
                          {playlist.title}
                        </p>
                        <p className="truncate text-xs text-zinc-400">
                          {playlist.trackCount} tracks
                          {playlist.owner ? ` · ${playlist.owner}` : ''}
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            ))
          )}
        </div>
      )}
      </div>
    </PullToRefresh>
  );
}
