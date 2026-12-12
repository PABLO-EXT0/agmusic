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
import type { Album, Playlist, StreamQuality, Track } from '../../types';
import { formatStreamQualityBadge } from './format';
import { SelectTracksButton } from './BulkSelectionBar';
import { PullToRefresh } from './PullToRefresh';
import { TrackRow } from './TrackRow';
import { Art } from './Art';
import { SkeletonCard, SkeletonHero, SkeletonRow } from './Skeleton';

function qualityToBitrateLabel(
  quality: StreamQuality,
  preferExtension: boolean,
  preferLossless: boolean,
): string {
  if (preferExtension && preferLossless) {
    return 'FLAC';
  }
  if (preferExtension) {
    return '320 kbps';
  }
  if (quality === 'high') {
    return '256 kbps';
  }
  if (quality === 'medium') {
    return '160 kbps';
  }
  return '128 kbps';
}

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
            className={`group flex w-36 shrink-0 flex-col rounded-[var(--r-row)] border p-2.5 transition-colors sm:w-40 ${
              isActive
                ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18]'
                : 'border-[rgba(244,241,234,0.08)] bg-[#131210] hover:border-[rgba(244,241,234,0.16)] hover:bg-[#1C1B18]'
            }`}
          >
            <button
              type="button"
              onClick={() => onPlay(track, tracks)}
              className="relative mb-2.5 flex aspect-square w-full items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]"
            >
              {track.artworkUrl ? (
                <Art
                  src={track.artworkUrl}
                  alt={track.title}
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
              ) : (
                <Music2 className="h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
              )}
              <span className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-[#D4AF6A] text-[#14110A] opacity-95 transition-colors group-hover:bg-[#E0BD7C]">
                <Play className="h-3.5 w-3.5 translate-x-0.5 fill-current" strokeWidth={1.5} />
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
                    isActive ? 'text-[#D4AF6A]' : 'text-[#F4F1EA]'
                  }`}
                >
                  {track.title}
                </p>
                <p className="truncate text-xs text-[#A09A8E]">
                  {track.artists.join(', ')}
                </p>
              </button>
              <button
                type="button"
                aria-label={`More options for ${track.title}`}
                onClick={() => openContextMenu(track)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-[#6D685E] transition-colors hover:bg-[#24221E] hover:text-[#F4F1EA]"
              >
                <MoreVertical className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Home discovery view in Obsidian Warm Charcoal & Gold with Heavy Rotation, Recent Tracks, and catalog shelves. */
export function HomeView() {
  const activeCatalogPluginId = usePluginStore((s) => s.activeCatalogPluginId);
  const playback = usePlayerStore((s) => s.playback);
  const play = usePlayerStore((s) => s.play);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const openNowPlaying = usePlayerStore((s) => s.openNowPlaying);

  const likedTracks = useLibraryStore((s) => s.likedTracks);
  const history = useLibraryStore((s) => s.history);
  const savedAlbums = useLibraryStore((s) => s.savedAlbums);

  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const queryClient = useQueryClient();
  const downloadPlaylist = useDownloadStore((s) => s.downloadPlaylist);
  const downloadQuality = useSettingsStore((s) => s.downloadQuality);
  const wifiQuality = useSettingsStore((s) => s.wifiQuality);
  const extensionConfig = useSettingsStore((s) => s.extensionConfig);
  const offlineMode = useSettingsStore((s) => s.offlineMode);
  const setOfflineMode = useSettingsStore((s) => s.setOfflineMode);
  const isTrackHidden = useSettingsStore((s) => s.isTrackHidden);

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

  const recentTracks = useMemo(() => {
    const seen = new Set<string>();
    const collected: Track[] = [];
    const feedTracks = (feedQuery.data ?? []).flatMap((section) => section.tracks);

    for (const track of [...history, ...likedTracks, ...feedTracks]) {
      if (isTrackHidden(track)) {
        continue;
      }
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
  }, [likedTracks, history, feedQuery.data, isTrackHidden]);

  const heavyRotationAlbums = useMemo(() => {
    const seen = new Set<string>();
    const collected: Album[] = [];
    const feedAlbums = (feedQuery.data ?? []).flatMap((section) => section.albums);

    for (const album of [...savedAlbums, ...feedAlbums]) {
      const key = mediaKey(album.pluginId, album.id);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      collected.push(album);
      if (collected.length >= 12) {
        break;
      }
    }
    return collected;
  }, [savedAlbums, feedQuery.data]);

  const preferExtension =
    extensionConfig.preferFirst &&
    extensionConfig.servers.some((s) => s.enabled);
  const fallbackBitrateLabel = qualityToBitrateLabel(
    wifiQuality,
    preferExtension,
    extensionConfig.preferLossless,
  );

  const currentTrack = playback.currentTrack;
  const currentStream = playback.currentStream;
  const currentQualityBadge = formatStreamQualityBadge(currentStream);
  const isPlaying = playback.status === 'playing';

  const handleRefreshHome = async () => {
    await queryClient.invalidateQueries({ queryKey: ['homeFeed'] });
    await queryClient.invalidateQueries({ queryKey: ['userPlaylists'] });
    await feedQuery.refetch();
  };

  if (selectedPlaylist) {
    const tracks = (playlistTracksQuery.data ?? []).filter(
      (track) => !isTrackHidden(track),
    );
    return (
      <div className="mx-auto max-w-5xl space-y-5 p-4 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setSelectedPlaylist(null)}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-sm font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
          >
            <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
            <span>Back to Home</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <SelectTracksButton tracks={tracks} />
            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={() => void play(tracks[0], tracks)}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-full bg-[#D4AF6A] px-4 py-2 text-sm font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C] disabled:opacity-40"
            >
              <Play className="h-4 w-4 fill-current" strokeWidth={1.5} />
              <span>Play all</span>
            </button>
            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={() =>
                void downloadPlaylist(selectedPlaylist, tracks, downloadQuality)
              }
              className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-4 py-2 text-sm font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
            >
              <Download className="h-4 w-4" strokeWidth={1.5} />
              <span>Download playlist</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
            {selectedPlaylist.artworkUrl ? (
              <Art
                src={selectedPlaylist.artworkUrl}
                alt={selectedPlaylist.title}
                className="h-full w-full object-cover"
              />
            ) : (
              <ListMusic className="h-6 w-6 text-[#D4AF6A]" strokeWidth={1.5} />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold text-[#F4F1EA]">
              {selectedPlaylist.title}
            </h2>
            <p className="truncate text-xs tabular-nums text-[#A09A8E]">
              {tracks.length || selectedPlaylist.trackCount} tracks
              {selectedPlaylist.owner ? ` · ${selectedPlaylist.owner}` : ''}
            </p>
          </div>
        </div>

        {playlistTracksQuery.isLoading ? (
          <SkeletonRow count={6} />
        ) : playlistTracksQuery.isError ? (
          <p className="rounded-[var(--r-row)] border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-4 py-3 text-sm text-[#D96B6B]">
            {(playlistTracksQuery.error as Error).message}
          </p>
        ) : (
          <div className="rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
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
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--r-row)] border border-[rgba(212,163,89,0.35)] bg-[rgba(212,163,89,0.1)] px-4 py-3 text-xs text-[#F4F1EA]">
            <div className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0 text-[#D4A359]" strokeWidth={1.5} />
              <span>
                Offline-only mode is active. Network streaming is paused.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveTab('library')}
                className="rounded-full border border-[rgba(244,241,234,0.1)] bg-[#131210] px-3 py-1.5 font-medium text-[#F4F1EA] hover:bg-[#1C1B18]"
              >
                Open Library
              </button>
              <button
                type="button"
                onClick={() => void setOfflineMode(false)}
                className="rounded-full bg-[#D4AF6A] px-3 py-1.5 font-semibold text-[#14110A] hover:bg-[#E0BD7C]"
              >
                Go online
              </button>
            </div>
          </div>
        )}

        {/* Continue Listening */}
        {currentTrack && (
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-[#F4F1EA]">
              Continue listening
            </h2>
            <div
              className={`relative isolate flex items-center justify-between gap-4 overflow-hidden rounded-[var(--r-card)] border bg-[#131210] p-4 ${
                isPlaying
                  ? 'border-[rgba(212,175,106,0.36)]'
                  : 'border-[rgba(244,241,234,0.08)]'
              }`}
            >
              <div aria-hidden="true" className="art-glow" />
              <button
                type="button"
                onClick={openNowPlaying}
                className="flex min-w-0 flex-1 items-center gap-4 text-left"
              >
                <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] sm:h-20 sm:w-20">
                  {currentTrack.artworkUrl ? (
                    <Art
                      src={currentTrack.artworkUrl}
                      alt={currentTrack.title}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <Music2 className="h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
                  )}
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-[#D4AF6A]">
                      {isPlaying ? 'Now playing' : 'Paused'}
                    </span>
                    {currentQualityBadge && (
                      <span className="rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#D4AF6A]">
                        {currentQualityBadge}
                      </span>
                    )}
                  </div>
                  <p className="truncate text-base font-semibold text-[#F4F1EA] sm:text-lg">
                    {currentTrack.title}
                  </p>
                  <p className="truncate text-xs text-[#A09A8E] sm:text-sm">
                    {currentTrack.artists.join(', ')}
                    {currentTrack.album ? ` · ${currentTrack.album}` : ''}
                  </p>
                </div>
              </button>

              <button
                type="button"
                aria-label={isPlaying ? 'Pause playback' : 'Resume playback'}
                onClick={() => void togglePlayPause()}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#D4AF6A] text-[#14110A] transition-colors hover:bg-[#E0BD7C]"
              >
                {isPlaying ? (
                  <Pause className="h-5 w-5 fill-current" strokeWidth={1.5} />
                ) : (
                  <Play className="h-5 w-5 translate-x-0.5 fill-current" strokeWidth={1.5} />
                )}
              </button>
            </div>
          </section>
        )}

        {/* Heavy Rotation horizontal album shelf */}
        {heavyRotationAlbums.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-[#F4F1EA]">
              Heavy rotation
            </h2>
            <div className="flex gap-3 overflow-x-auto pb-2">
              {heavyRotationAlbums.map((album) => (
                <button
                  key={`${album.pluginId}:${album.id}`}
                  type="button"
                  onClick={() => openAlbum(album.pluginId, album.id, album)}
                  className="group flex w-36 shrink-0 flex-col card-lift rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2.5 text-left hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18] sm:w-44"
                >
                  <div className="mb-2.5 flex aspect-square w-full items-center justify-center overflow-hidden rounded-[4px] bg-[#1C1B18]">
                    {album.artworkUrl ? (
                      <Art
                        src={album.artworkUrl}
                        alt={album.title}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Disc className="h-7 w-7 text-[#6D685E]" strokeWidth={1.5} />
                    )}
                  </div>
                  <p className="truncate text-sm font-medium text-[#F4F1EA]">
                    {album.title}
                  </p>
                  <p className="truncate text-xs text-[#A09A8E]">
                    {album.artists.join(', ')}
                  </p>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Recent Tracks 2-column grid with square thumbnails, bitrate pills, and tabular durations */}
        {recentTracks.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[#F4F1EA]">
                Recent tracks
              </h2>
              <div className="flex items-center gap-2">
                <SelectTracksButton tracks={recentTracks} />
                <button
                  type="button"
                  onClick={() => void play(recentTracks[0], recentTracks)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
                >
                  <Play className="h-3.5 w-3.5 fill-current text-[#D4AF6A]" strokeWidth={1.5} />
                  <span>Play all</span>
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-1.5 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2 lg:grid-cols-2">
              {recentTracks.map((track, idx) => (
                <TrackRow
                  key={`${track.pluginId}:${track.id}:${idx}`}
                  track={track}
                  queue={recentTracks}
                  compact
                  bitrateLabel={fallbackBitrateLabel}
                />
              ))}
            </div>
          </section>
        )}

        {/* Catalog Feed & Playlists */}
        {!activeCatalogPluginId ? (
          <div className="rounded-[var(--r-card)] border border-dashed border-[rgba(244,241,234,0.12)] bg-[#131210] p-8 text-center">
            <Music2 className="mx-auto mb-2 h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
            <p className="text-sm font-medium text-[#F4F1EA]">
              No catalog plugin enabled
            </p>
            <p className="mt-1 text-xs text-[#A09A8E]">
              Enable a catalog plugin in Settings to load personalized albums and tracks
            </p>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-full bg-[#D4AF6A] px-4 py-2 text-sm font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C]"
            >
              <Settings className="h-4 w-4" strokeWidth={1.5} />
              <span>Open settings</span>
            </button>
          </div>
        ) : (
          <div className="space-y-8">
            {(userPlaylistsQuery.data ?? []).length > 0 && (
              <section className="space-y-3">
                <h2 className="text-base font-semibold text-[#F4F1EA]">
                  Catalog playlists
                </h2>
                <div className="flex gap-3 overflow-x-auto pb-2">
                  {(userPlaylistsQuery.data ?? []).map((playlist) => (
                    <button
                      key={`${playlist.pluginId}:${playlist.id}`}
                      type="button"
                      onClick={() => setSelectedPlaylist(playlist)}
                      className="flex w-40 shrink-0 flex-col card-lift rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2.5 text-left hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18]"
                    >
                      <div className="mb-2.5 flex aspect-square w-full items-center justify-center overflow-hidden rounded-[4px] bg-[#1C1B18]">
                        {playlist.artworkUrl ? (
                          <Art
                            src={playlist.artworkUrl}
                            alt={playlist.title}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <ListMusic className="h-6 w-6 text-[#D4AF6A]" strokeWidth={1.5} />
                        )}
                      </div>
                      <p className="truncate text-sm font-medium text-[#F4F1EA]">
                        {playlist.title}
                      </p>
                      <p className="truncate text-xs tabular-nums text-[#A09A8E]">
                        {playlist.trackCount} tracks
                      </p>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {feedQuery.isLoading ? (
              <div className="space-y-4">
                <SkeletonHero />
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  <SkeletonCard count={4} />
                </div>
              </div>
            ) : feedQuery.isError ? (
              <p className="rounded-[var(--r-row)] border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-4 py-3 text-sm text-[#D96B6B]">
                {(feedQuery.error as Error).message}
              </p>
            ) : (feedQuery.data ?? []).length === 0 ? (
              <p className="text-sm text-[#A09A8E]">
                No feed recommendations yet. Search to discover tracks and albums.
              </p>
            ) : (
              (feedQuery.data ?? []).map((section) => {
                const visibleSectionTracks = section.tracks.filter(
                  (track) => !isTrackHidden(track),
                );
                return (
                <section key={section.id} className="space-y-3">
                  <h2 className="text-base font-semibold text-[#F4F1EA]">
                    {section.title}
                  </h2>

                  {visibleSectionTracks.length > 0 && (
                    <HorizontalTrackStrip
                      tracks={visibleSectionTracks}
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
                          className="flex w-36 shrink-0 flex-col card-lift rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2.5 text-left hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18] sm:w-40"
                        >
                          <div className="mb-2.5 flex aspect-square w-full items-center justify-center overflow-hidden rounded-[4px] bg-[#1C1B18]">
                            {album.artworkUrl ? (
                              <Art
                                src={album.artworkUrl}
                                alt={album.title}
                                loading="lazy"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <Disc className="h-7 w-7 text-[#6D685E]" strokeWidth={1.5} />
                            )}
                          </div>
                          <p className="truncate text-sm font-medium text-[#F4F1EA]">
                            {album.title}
                          </p>
                          <p className="truncate text-xs text-[#A09A8E]">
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
                          className="flex w-36 shrink-0 flex-col card-lift rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2.5 text-left hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18] sm:w-40"
                        >
                          <div className="mb-2.5 flex aspect-square w-full items-center justify-center overflow-hidden rounded-[4px] bg-[#1C1B18]">
                            {playlist.artworkUrl ? (
                              <Art
                                src={playlist.artworkUrl}
                                alt={playlist.title}
                                loading="lazy"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <ListMusic className="h-7 w-7 text-[#D4AF6A]" strokeWidth={1.5} />
                            )}
                          </div>
                          <p className="truncate text-sm font-medium text-[#F4F1EA]">
                            {playlist.title}
                          </p>
                          <p className="truncate text-xs tabular-nums text-[#A09A8E]">
                            {playlist.trackCount} tracks
                            {playlist.owner ? ` · ${playlist.owner}` : ''}
                          </p>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
                );
              })
            )}
          </div>
        )}
      </div>
    </PullToRefresh>
  );
}
