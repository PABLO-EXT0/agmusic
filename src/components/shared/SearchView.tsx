import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  Clock,
  Disc,
  Download,
  ListMusic,
  MicVocal,
  Music2,
  Play,
  Search,
  Settings,
  User,
  Video,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getPlaylistTracks,
  getSearchSuggestions,
  isTauriRuntime,
  searchCatalog,
} from '../../services/tauri';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { usePluginStore } from '../../stores/usePluginStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import type { Album, Artist, Playlist, SearchType, Track } from '../../types';
import { formatDurationMs } from './format';
import { PullToRefresh } from './PullToRefresh';
import { TrackRow } from './TrackRow';

const SEARCH_TYPES: { id: SearchType; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'track', label: 'Songs' },
  { id: 'video', label: 'Videos' },
  { id: 'album', label: 'Albums' },
  { id: 'artist', label: 'Artists' },
  { id: 'playlist', label: 'Playlists' },
];

const PENDING_SEARCH_KEY = 'agmusic:pendingSearch';

function AlbumGrid({
  albums,
  onSelect,
}: {
  albums: Album[];
  onSelect: (album: Album) => void;
}) {
  if (albums.length === 0) {
    return <p className="text-sm text-zinc-400">No albums found.</p>;
  }
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {albums.map((album) => (
        <button
          key={`${album.pluginId}:${album.id}`}
          type="button"
          onClick={() => onSelect(album)}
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
            {album.artists.join(', ')}
          </p>
          {album.releaseYear && (
            <p className="mt-0.5 text-[11px] text-zinc-500">
              {album.releaseYear}
            </p>
          )}
        </button>
      ))}
    </div>
  );
}

function ArtistGrid({
  artists,
  onSelect,
}: {
  artists: Artist[];
  onSelect: (artist: Artist) => void;
}) {
  if (artists.length === 0) {
    return <p className="text-sm text-zinc-400">No artists found.</p>;
  }
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {artists.map((artist) => (
        <button
          key={`${artist.pluginId}:${artist.id}`}
          type="button"
          onClick={() => onSelect(artist)}
          className="group flex flex-col items-center rounded-2xl border border-white/10 bg-zinc-900/60 p-4 text-center transition hover:border-emerald-500/40 hover:bg-zinc-900"
        >
          <div className="mb-2.5 flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-zinc-800">
            {artist.artworkUrl ? (
              <img
                src={artist.artworkUrl}
                alt={artist.name}
                loading="lazy"
                className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
              />
            ) : (
              <User className="h-7 w-7 text-zinc-500" />
            )}
          </div>
          <p className="w-full truncate text-sm font-medium text-zinc-100">
            {artist.name}
          </p>
          {artist.followers !== undefined && (
            <p className="text-xs text-zinc-400">
              {artist.followers.toLocaleString()} followers
            </p>
          )}
        </button>
      ))}
    </div>
  );
}

function PlaylistGrid({
  playlists,
  onSelect,
}: {
  playlists: Playlist[];
  onSelect: (playlist: Playlist) => void;
}) {
  if (playlists.length === 0) {
    return <p className="text-sm text-zinc-400">No playlists available.</p>;
  }
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {playlists.map((playlist) => (
        <button
          key={`${playlist.pluginId}:${playlist.id}`}
          type="button"
          onClick={() => onSelect(playlist)}
          className="flex min-h-[68px] items-center gap-3 rounded-2xl border border-white/10 bg-zinc-900/60 p-3 text-left transition hover:border-emerald-500/40 hover:bg-zinc-900"
        >
          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-zinc-800">
            {playlist.artworkUrl ? (
              <img
                src={playlist.artworkUrl}
                alt={playlist.title}
                loading="lazy"
                className="h-full w-full object-cover"
              />
            ) : (
              <ListMusic className="h-5 w-5 text-emerald-400" />
            )}
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-zinc-100">
              {playlist.title}
            </p>
            <p className="truncate text-xs text-zinc-400">
              {playlist.trackCount} tracks
              {playlist.owner ? ` · ${playlist.owner}` : ''}
            </p>
          </div>
        </button>
      ))}
    </div>
  );
}

function TrackResultSection({
  title,
  tracks,
  isVideo = false,
  onPlayAll,
}: {
  title: string;
  tracks: Track[];
  isVideo?: boolean;
  onPlayAll: (tracks: Track[]) => void;
}) {
  if (tracks.length === 0) {
    return (
      <p className="rounded-xl border border-white/10 bg-zinc-900/40 px-4 py-6 text-center text-sm text-zinc-400">
        No matching tracks found.
      </p>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-zinc-200">{title}</h3>
          {isVideo && (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
              <Video className="h-3 w-3" />
              Video
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => onPlayAll(tracks)}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-white/10 bg-zinc-900 px-3 py-1 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
        >
          <Play className="h-3 w-3 fill-current text-emerald-400" />
          <span>Play All</span>
        </button>
      </div>

      <div className="rounded-2xl border border-white/10 bg-zinc-900/40 p-1.5 sm:p-2">
        {tracks.map((track, idx) => (
          <TrackRow
            key={`${track.pluginId}:${track.id}:${idx}`}
            track={track}
            queue={tracks}
            subtitle={isVideo ? `${track.artists.join(', ')} · Video` : undefined}
          />
        ))}
      </div>
    </div>
  );
}

/** Slide-over drawer displaying synced or plain-text lyrics for a selected track. */
export function LyricsDrawer() {
  const lyrics = usePlayerStore((s) => s.lyrics);
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const playback = usePlayerStore((s) => s.playback);
  const closeLyrics = usePlayerStore((s) => s.closeLyrics);
  const seek = usePlayerStore((s) => s.seek);

  const activeLineRef = useRef<HTMLButtonElement | null>(null);

  const activeLineIndex = useMemo(() => {
    if (!lyrics?.synced || lyrics.lines.length === 0) {
      return -1;
    }
    if (playback.currentTrack?.id !== lyrics.trackId) {
      return -1;
    }
    return lyrics.lines.findIndex((line, idx) => {
      const nextLine = lyrics.lines[idx + 1];
      return (
        playback.positionMs >= line.timeMs &&
        (!nextLine || playback.positionMs < nextLine.timeMs)
      );
    });
  }, [lyrics, playback.currentTrack?.id, playback.positionMs]);

  useEffect(() => {
    if (!lyricsOpen) {
      return;
    }
    const handleBack = (event: Event) => {
      if (event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      closeLyrics();
    };
    window.addEventListener('agmusic:back', handleBack);
    return () => window.removeEventListener('agmusic:back', handleBack);
  }, [lyricsOpen, closeLyrics]);

  useEffect(() => {
    if (lyricsOpen && activeLineIndex >= 0 && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [lyricsOpen, activeLineIndex]);

  if (!lyricsOpen) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-label="Track lyrics"
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
      onClick={closeLyrics}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pb-safe flex h-full w-full max-w-md flex-col border-l border-white/10 bg-zinc-950 p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div>
            <h3 className="text-base font-semibold text-zinc-100">Lyrics</h3>
            {lyrics && (
              <p className="text-xs text-zinc-400">
                Source: {lyrics.source} · {lyrics.synced ? 'Synced' : 'Plain text'}
              </p>
            )}
          </div>
          <button
            type="button"
            aria-label="Close lyrics"
            onClick={closeLyrics}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 flex-1 overflow-y-auto pr-1">
          {lyricsLoading ? (
            <p className="text-sm text-zinc-400">Loading lyrics...</p>
          ) : !lyrics ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <MicVocal className="mb-2 h-7 w-7 text-zinc-600" />
              <p className="text-sm text-zinc-400">
                No lyrics were returned by enabled lyrics plugins.
              </p>
            </div>
          ) : lyrics.synced && lyrics.lines.length > 0 ? (
            <ul className="space-y-2">
              {lyrics.lines.map((line, idx) => {
                const isActive = idx === activeLineIndex;
                return (
                  <li key={`${line.timeMs}-${idx}`}>
                    <button
                      ref={isActive ? activeLineRef : null}
                      type="button"
                      onClick={() => void seek(line.timeMs)}
                      className={`w-full rounded-xl px-3 py-2.5 text-left transition ${
                        isActive
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'text-zinc-300 hover:bg-zinc-900'
                      }`}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-medium">{line.text}</span>
                        <span className="shrink-0 font-mono text-[11px] text-zinc-500">
                          {formatDurationMs(line.timeMs)}
                        </span>
                      </div>
                      {line.translation && (
                        <p className="mt-0.5 text-xs text-zinc-400">
                          {line.translation}
                        </p>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-zinc-300">
              {lyrics.plainText || 'Lyrics content is empty.'}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}

/** Catalog search with autocomplete, search history, category filters, and detail navigation. */
export function SearchView() {
  const activeCatalogPluginId = usePluginStore((s) => s.activeCatalogPluginId);
  const play = usePlayerStore((s) => s.play);
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const openArtist = useNavigationStore((s) => s.openArtist);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const searchHistory = useLibraryStore((s) => s.searchHistory);
  const recordSearch = useLibraryStore((s) => s.recordSearch);
  const clearSearchHistory = useLibraryStore((s) => s.clearSearchHistory);

  const downloadPlaylist = useDownloadStore((s) => s.downloadPlaylist);
  const downloadQuality = useSettingsStore((s) => s.downloadQuality);

  const [rawQuery, setRawQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [suggestionQuery, setSuggestionQuery] = useState('');
  const [searchType, setSearchType] = useState<SearchType>('all');
  const [selectedPlaylist, setSelectedPlaylist] = useState<Playlist | null>(null);
  const [isFocused, setIsFocused] = useState(false);

  const lastRecordedRef = useRef('');

  // Pick up pending search triggered from TrackContextMenu ("Go to Artist").
  useEffect(() => {
    const applySearch = (query: string, type: SearchType = 'all') => {
      const trimmed = query.trim();
      if (!trimmed) {
        return;
      }
      setSelectedPlaylist(null);
      setSearchType(type);
      setRawQuery(trimmed);
      setDebouncedQuery(trimmed);
      setSuggestionQuery(trimmed);
      setIsFocused(false);
    };

    try {
      const pending = sessionStorage.getItem(PENDING_SEARCH_KEY);
      if (pending) {
        sessionStorage.removeItem(PENDING_SEARCH_KEY);
        const parsed = JSON.parse(pending) as {
          query?: string;
          searchType?: SearchType;
        };
        if (parsed.query) {
          applySearch(parsed.query, parsed.searchType ?? 'all');
        }
      }
    } catch {
      // Ignore storage parsing issues.
    }

    const handleSearchEvent = (event: Event) => {
      const custom = event as CustomEvent<{
        query?: string;
        searchType?: SearchType;
      }>;
      if (custom.detail?.query) {
        applySearch(custom.detail.query, custom.detail.searchType ?? 'all');
      }
    };

    window.addEventListener('agmusic:search', handleSearchEvent);
    return () => window.removeEventListener('agmusic:search', handleSearchEvent);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSuggestionQuery(rawQuery.trim());
    }, 200);
    return () => clearTimeout(timer);
  }, [rawQuery]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(rawQuery.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [rawQuery]);

  useEffect(() => {
    if (!selectedPlaylist && rawQuery.length === 0) {
      return;
    }
    const handleBack = (event: Event) => {
      if (event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      if (selectedPlaylist) {
        setSelectedPlaylist(null);
        return;
      }
      if (rawQuery.length > 0) {
        setRawQuery('');
        setDebouncedQuery('');
        setSuggestionQuery('');
      }
    };
    window.addEventListener('agmusic:back', handleBack);
    return () => window.removeEventListener('agmusic:back', handleBack);
  }, [selectedPlaylist, rawQuery]);

  const canQueryCatalog = isTauriRuntime() && Boolean(activeCatalogPluginId);

  const suggestionsQuery = useQuery({
    queryKey: ['searchSuggestions', activeCatalogPluginId, suggestionQuery],
    queryFn: () =>
      getSearchSuggestions(activeCatalogPluginId, suggestionQuery),
    enabled: canQueryCatalog && isFocused && suggestionQuery.length > 0,
  });

  const searchQuery = useQuery({
    queryKey: ['searchCatalog', activeCatalogPluginId, debouncedQuery, searchType],
    queryFn: () =>
      searchCatalog(
        activeCatalogPluginId ?? undefined,
        debouncedQuery,
        searchType,
      ),
    enabled: canQueryCatalog && debouncedQuery.length > 0,
  });

  const playlistTracksQuery = useQuery({
    queryKey: ['playlistTracks', selectedPlaylist?.pluginId, selectedPlaylist?.id],
    queryFn: () =>
      getPlaylistTracks(selectedPlaylist!.pluginId, selectedPlaylist!.id),
    enabled: isTauriRuntime() && Boolean(selectedPlaylist),
  });

  useEffect(() => {
    if (
      debouncedQuery.length > 0 &&
      searchQuery.isSuccess &&
      lastRecordedRef.current !== debouncedQuery
    ) {
      lastRecordedRef.current = debouncedQuery;
      void recordSearch(debouncedQuery);
    }
  }, [debouncedQuery, searchQuery.isSuccess, recordSearch]);

  const executeQuery = (query: string) => {
    const trimmed = query.trim();
    if (!trimmed) {
      return;
    }
    setSelectedPlaylist(null);
    setRawQuery(trimmed);
    setDebouncedQuery(trimmed);
    setSuggestionQuery(trimmed);
    setIsFocused(false);
    lastRecordedRef.current = trimmed;
    void recordSearch(trimmed);
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    executeQuery(rawQuery);
  };

  const suggestions = suggestionsQuery.data ?? [];
  const showSuggestions =
    isFocused && rawQuery.trim().length > 0 && suggestions.length > 0;
  const offlineMode = useSettingsStore((s) => s.offlineMode);
  const setOfflineMode = useSettingsStore((s) => s.setOfflineMode);

  const handleRefreshSearch = async () => {
    if (selectedPlaylist) {
      await playlistTracksQuery.refetch();
    } else if (debouncedQuery.length > 0) {
      await searchQuery.refetch();
    }
  };

  return (
    <PullToRefresh onRefresh={handleRefreshSearch}>
      <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6">
        {offlineMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            <span className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0 text-amber-400" />
              <span>Offline-Only Mode is active — use Library search to filter downloaded music.</span>
            </span>
            <button
              type="button"
              onClick={() => void setOfflineMode(false)}
              className="rounded-lg bg-amber-500/25 px-3 py-1 font-semibold text-amber-100 hover:bg-amber-500/35"
            >
              Disable Offline Mode
            </button>
          </div>
        )}
      <div className="space-y-3">
        <form onSubmit={handleSubmit} className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          <input
            type="search"
            value={rawQuery}
            onFocus={() => setIsFocused(true)}
            onBlur={() => {
              // Delay hiding so suggestion clicks register cleanly.
              setTimeout(() => setIsFocused(false), 150);
            }}
            onChange={(e) => {
              setRawQuery(e.target.value);
              if (e.target.value.trim().length > 0) {
                setSelectedPlaylist(null);
              }
            }}
            placeholder={
              activeCatalogPluginId
                ? `Search songs, videos, albums, artists (${activeCatalogPluginId})...`
                : 'Search songs, videos, albums, artists, playlists...'
            }
            className="min-h-[46px] w-full rounded-2xl border border-white/10 bg-zinc-900/90 py-3 pl-10 pr-10 text-sm text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-emerald-500/60"
          />
          {rawQuery && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setRawQuery('');
                setDebouncedQuery('');
                setSuggestionQuery('');
              }}
              className="absolute right-2.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          )}

          {showSuggestions && (
            <div className="absolute left-0 right-0 top-full z-30 mt-1.5 overflow-hidden rounded-2xl border border-white/10 bg-zinc-950/95 shadow-2xl backdrop-blur-md">
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => executeQuery(suggestion)}
                  className="flex min-h-[44px] w-full items-center gap-3 border-b border-white/5 px-4 py-2.5 text-left text-sm text-zinc-200 transition last:border-b-0 hover:bg-zinc-900"
                >
                  <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  <span className="truncate">{suggestion}</span>
                </button>
              ))}
            </div>
          )}
        </form>

        <div className="flex flex-wrap items-center gap-2">
          {SEARCH_TYPES.map((pill) => (
            <button
              key={pill.id}
              type="button"
              onClick={() => setSearchType(pill.id)}
              className={`min-h-[36px] rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                searchType === pill.id
                  ? 'bg-emerald-500 text-zinc-950'
                  : 'border border-white/10 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>
      </div>

      {!activeCatalogPluginId ? (
        <div className="rounded-2xl border border-dashed border-white/15 bg-zinc-900/40 p-8 text-center">
          <Music2 className="mx-auto mb-2 h-8 w-8 text-zinc-500" />
          <p className="text-sm font-medium text-zinc-300">
            No active catalog plugin
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            Enable a plugin with the Catalog capability in Settings to search
            music.
          </p>
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400"
          >
            <Settings className="h-4 w-4" />
            <span>Open Settings</span>
          </button>
        </div>
      ) : debouncedQuery.length > 0 ? (
        <section className="space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-zinc-100">
              Results for &ldquo;{debouncedQuery}&rdquo;
            </h2>
            {searchQuery.isFetching && (
              <span className="text-xs text-zinc-400">Searching...</span>
            )}
          </div>

          {searchQuery.isError ? (
            <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
              {(searchQuery.error as Error).message}
            </p>
          ) : searchQuery.data ? (
            <>
              {searchType === 'all' && (
                <div className="space-y-7">
                  {searchQuery.data.tracks.length === 0 &&
                  searchQuery.data.albums.length === 0 &&
                  searchQuery.data.artists.length === 0 &&
                  searchQuery.data.playlists.length === 0 ? (
                    <p className="rounded-xl border border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
                      No matching results found.
                    </p>
                  ) : (
                    <>
                      {searchQuery.data.tracks.length > 0 && (
                        <TrackResultSection
                          title="Songs & Videos"
                          tracks={searchQuery.data.tracks}
                          onPlayAll={(tracks) => void play(tracks[0], tracks)}
                        />
                      )}

                      {searchQuery.data.artists.length > 0 && (
                        <div className="space-y-3">
                          <h3 className="text-sm font-semibold text-zinc-200">
                            Artists
                          </h3>
                          <ArtistGrid
                            artists={searchQuery.data.artists}
                            onSelect={(artist) =>
                              openArtist(artist.pluginId, artist.id, artist)
                            }
                          />
                        </div>
                      )}

                      {searchQuery.data.albums.length > 0 && (
                        <div className="space-y-3">
                          <h3 className="text-sm font-semibold text-zinc-200">
                            Albums
                          </h3>
                          <AlbumGrid
                            albums={searchQuery.data.albums}
                            onSelect={(album) =>
                              openAlbum(album.pluginId, album.id, album)
                            }
                          />
                        </div>
                      )}

                      {searchQuery.data.playlists.length > 0 && (
                        <div className="space-y-3">
                          <h3 className="text-sm font-semibold text-zinc-200">
                            Playlists
                          </h3>
                          <PlaylistGrid
                            playlists={searchQuery.data.playlists}
                            onSelect={setSelectedPlaylist}
                          />
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {(searchType === 'track' || searchType === 'video') && (
                <TrackResultSection
                  title={searchType === 'video' ? 'Videos' : 'Songs'}
                  tracks={searchQuery.data.tracks}
                  isVideo={searchType === 'video'}
                  onPlayAll={(tracks) => void play(tracks[0], tracks)}
                />
              )}

              {searchType === 'album' && (
                <AlbumGrid
                  albums={searchQuery.data.albums}
                  onSelect={(album) => openAlbum(album.pluginId, album.id, album)}
                />
              )}

              {searchType === 'artist' && (
                <ArtistGrid
                  artists={searchQuery.data.artists}
                  onSelect={(artist) =>
                    openArtist(artist.pluginId, artist.id, artist)
                  }
                />
              )}

              {searchType === 'playlist' && (
                <PlaylistGrid
                  playlists={searchQuery.data.playlists}
                  onSelect={setSelectedPlaylist}
                />
              )}
            </>
          ) : null}
        </section>
      ) : selectedPlaylist ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setSelectedPlaylist(null)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Back</span>
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={(playlistTracksQuery.data ?? []).length === 0}
                onClick={() => {
                  const tracks = playlistTracksQuery.data ?? [];
                  if (tracks.length > 0) {
                    void play(tracks[0], tracks);
                  }
                }}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Play All</span>
              </button>

              <button
                type="button"
                disabled={(playlistTracksQuery.data ?? []).length === 0}
                onClick={() =>
                  void downloadPlaylist(
                    selectedPlaylist,
                    playlistTracksQuery.data ?? [],
                    downloadQuality,
                  )
                }
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" />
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
              {selectedPlaylist.description && (
                <p className="truncate text-xs text-zinc-400">
                  {selectedPlaylist.description}
                </p>
              )}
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
              {(playlistTracksQuery.data ?? []).map((track, idx) => (
                <TrackRow
                  key={`${track.pluginId}:${track.id}:${idx}`}
                  track={track}
                  queue={playlistTracksQuery.data ?? []}
                  index={idx}
                />
              ))}
            </div>
          )}
        </section>
      ) : (
        <div className="space-y-6">
          {searchHistory.length > 0 ? (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-zinc-100">
                  Recent Searches
                </h2>
                <button
                  type="button"
                  onClick={() => void clearSearchHistory()}
                  className="min-h-[36px] rounded-lg px-2.5 py-1 text-xs font-medium text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-200"
                >
                  Clear
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {searchHistory.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => executeQuery(item)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/10 bg-zinc-900/80 px-3.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-emerald-500/40 hover:bg-zinc-800"
                  >
                    <Clock className="h-3.5 w-3.5 text-zinc-400" />
                    <span>{item}</span>
                  </button>
                ))}
              </div>
            </section>
          ) : (
            <div className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/30 px-4 py-12 text-center">
              <Search className="mx-auto mb-2 h-7 w-7 text-zinc-600" />
              <p className="text-sm font-medium text-zinc-300">
                Search AGMusic
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                Find songs, music videos, albums, artists, and playlists.
              </p>
            </div>
          )}
        </div>
      )}
      </div>
    </PullToRefresh>
  );
}
