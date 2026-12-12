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
import { SelectTracksButton } from './BulkSelectionBar';
import { PullToRefresh } from './PullToRefresh';
import { TrackRow } from './TrackRow';
import { Art } from './Art';
import { SkeletonRow } from './Skeleton';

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
    return <p className="text-sm text-[#A09A8E]">No albums found</p>;
  }
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {albums.map((album) => (
        <button
          key={`${album.pluginId}:${album.id}`}
          type="button"
          onClick={() => onSelect(album)}
          className="rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-3 text-left transition-colors hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18]"
        >
          <div className="mb-2.5 flex aspect-square items-center justify-center overflow-hidden rounded-[4px] bg-[#1C1B18]">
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
          {album.releaseYear && (
            <p className="mt-0.5 text-[11px] tabular-nums text-[#6D685E]">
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
    return <p className="text-sm text-[#A09A8E]">No artists found</p>;
  }
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {artists.map((artist) => (
        <button
          key={`${artist.pluginId}:${artist.id}`}
          type="button"
          onClick={() => onSelect(artist)}
          className="flex flex-col items-center rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 text-center transition-colors hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18]"
        >
          <div className="mb-2.5 flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
            {artist.artworkUrl ? (
              <Art
                src={artist.artworkUrl}
                alt={artist.name}
                loading="lazy"
                className="h-full w-full object-cover"
              />
            ) : (
              <User className="h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
            )}
          </div>
          <p className="w-full truncate text-sm font-medium text-[#F4F1EA]">
            {artist.name}
          </p>
          {artist.followers !== undefined && (
            <p className="text-xs tabular-nums text-[#A09A8E]">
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
    return <p className="text-sm text-[#A09A8E]">No playlists available</p>;
  }
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {playlists.map((playlist) => (
        <button
          key={`${playlist.pluginId}:${playlist.id}`}
          type="button"
          onClick={() => onSelect(playlist)}
          className="flex min-h-[68px] items-center gap-3 rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-3 text-left transition-colors hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18]"
        >
          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
            {playlist.artworkUrl ? (
              <Art
                src={playlist.artworkUrl}
                alt={playlist.title}
                loading="lazy"
                className="h-full w-full object-cover"
              />
            ) : (
              <ListMusic className="h-5 w-5 text-[#D4AF6A]" strokeWidth={1.5} />
            )}
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-[#F4F1EA]">
              {playlist.title}
            </p>
            <p className="truncate text-xs tabular-nums text-[#A09A8E]">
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
      <p className="rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-4 py-6 text-center text-sm text-[#A09A8E]">
        No matching tracks found
      </p>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-[#F4F1EA]">{title}</h3>
          {isVideo && (
            <span className="inline-flex items-center gap-1 rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#131210] px-2 py-0.5 text-[11px] font-medium text-[#D4AF6A]">
              <Video className="h-3 w-3" strokeWidth={1.5} />
              Video
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <SelectTracksButton tracks={tracks} />
          <button
            type="button"
            onClick={() => onPlayAll(tracks)}
            className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
          >
            <Play className="h-3 w-3 fill-current text-[#D4AF6A]" strokeWidth={1.5} />
            <span>Play all</span>
          </button>
        </div>
      </div>

      <div className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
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
      className="fixed inset-0 z-50 flex justify-end bg-[#0A0A09]/75"
      onClick={closeLyrics}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pb-safe flex h-full w-full max-w-md flex-col border-l border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-5"
      >
        <div className="flex items-center justify-between border-b border-[rgba(244,241,234,0.08)] pb-3">
          <div>
            <h3 className="text-base font-semibold text-[#F4F1EA]">Lyrics</h3>
            {lyrics && (
              <p className="text-xs text-[#A09A8E]">
                {lyrics.source} · {lyrics.synced ? 'Synced' : 'Plain text'}
              </p>
            )}
          </div>
          <button
            type="button"
            aria-label="Close lyrics"
            onClick={closeLyrics}
            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
          >
            <X className="h-5 w-5" strokeWidth={1.5} />
          </button>
        </div>

        <div className="mt-4 flex-1 overflow-y-auto pr-1">
          {lyricsLoading ? (
            <p className="text-sm text-[#A09A8E]">Loading lyrics</p>
          ) : !lyrics ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <MicVocal className="mb-2 h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
              <p className="text-sm text-[#A09A8E]">
                No lyrics returned by enabled lyrics plugins
              </p>
            </div>
          ) : lyrics.synced && lyrics.lines.length > 0 ? (
            <ul className="space-y-1.5">
              {lyrics.lines.map((line, idx) => {
                const isActive = idx === activeLineIndex;
                return (
                  <li key={`${line.timeMs}-${idx}`}>
                    <button
                      ref={isActive ? activeLineRef : null}
                      type="button"
                      onClick={() => void seek(line.timeMs)}
                      className={`w-full rounded-[8px] border px-3 py-2.5 text-left transition-colors ${
                        isActive
                          ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                          : 'border-transparent text-[#F4F1EA] hover:bg-[#131210]'
                      }`}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-medium">{line.text}</span>
                        <span className="shrink-0 text-[11px] tabular-nums text-[#6D685E]">
                          {formatDurationMs(line.timeMs)}
                        </span>
                      </div>
                      {line.translation && (
                        <p className="mt-0.5 text-xs text-[#A09A8E]">
                          {line.translation}
                        </p>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-[#F4F1EA]">
              {lyrics.plainText || 'Lyrics content is empty'}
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
  const isTrackHidden = useSettingsStore((s) => s.isTrackHidden);

  const [rawQuery, setRawQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [suggestionQuery, setSuggestionQuery] = useState('');
  const [searchType, setSearchType] = useState<SearchType>('all');
  const [selectedPlaylist, setSelectedPlaylist] = useState<Playlist | null>(null);
  const [isFocused, setIsFocused] = useState(false);

  const lastRecordedRef = useRef('');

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

  const visibleSearchTracks = useMemo(
    () => (searchQuery.data?.tracks ?? []).filter((track) => !isTrackHidden(track)),
    [searchQuery.data?.tracks, isTrackHidden],
  );
  const visibleSelectedPlaylistTracks = useMemo(
    () =>
      (playlistTracksQuery.data ?? []).filter(
        (track) => !isTrackHidden(track),
      ),
    [playlistTracksQuery.data, isTrackHidden],
  );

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
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[rgba(212,163,89,0.35)] bg-[rgba(212,163,89,0.1)] px-4 py-2.5 text-xs text-[#F4F1EA]">
            <span className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0 text-[#D4A359]" strokeWidth={1.5} />
              <span>Offline-only mode is active. Filter downloaded music in Library.</span>
            </span>
            <button
              type="button"
              onClick={() => void setOfflineMode(false)}
              className="rounded-[8px] bg-[#F4F1EA] px-3 py-1 font-semibold text-[#0A0A09] hover:bg-[#EAE5DA]"
            >
              Go online
            </button>
          </div>
        )}

        <div className="space-y-3">
          <form onSubmit={handleSubmit} className="relative">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6D685E]"
              strokeWidth={1.5}
            />
            <input
              type="search"
              value={rawQuery}
              onFocus={() => setIsFocused(true)}
              onBlur={() => {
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
                  ? `Search (${activeCatalogPluginId})`
                  : 'Search'
              }
              className="min-h-[44px] w-full rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] py-2.5 pl-10 pr-10 text-sm text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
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
                className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-[6px] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            )}

            {showSuggestions && (
              <div className="absolute left-0 right-0 top-full z-30 mt-1.5 overflow-hidden rounded-[10px] border border-[rgba(244,241,234,0.1)] bg-[#131210]">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => executeQuery(suggestion)}
                    className="flex min-h-[40px] w-full items-center gap-3 border-b border-[rgba(244,241,234,0.06)] px-4 py-2 text-left text-sm text-[#F4F1EA] transition-colors last:border-b-0 hover:bg-[#1C1B18]"
                  >
                    <Search className="h-3.5 w-3.5 shrink-0 text-[#6D685E]" strokeWidth={1.5} />
                    <span className="truncate">{suggestion}</span>
                  </button>
                ))}
              </div>
            )}
          </form>

          <div className="flex flex-wrap items-center gap-2">
            {SEARCH_TYPES.map((pill) => {
              const active = searchType === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setSearchType(pill.id)}
                  className={`min-h-[34px] rounded-[8px] border px-3 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                      : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>
        </div>

        {!activeCatalogPluginId ? (
          <div className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.12)] bg-[#131210] p-8 text-center">
            <Music2 className="mx-auto mb-2 h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
            <p className="text-sm font-medium text-[#F4F1EA]">
              No active catalog plugin
            </p>
            <p className="mt-1 text-xs text-[#A09A8E]">
              Enable a catalog plugin in Settings to search music
            </p>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-[8px] bg-[#F4F1EA] px-4 py-2 text-sm font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA]"
            >
              <Settings className="h-4 w-4" strokeWidth={1.5} />
              <span>Open settings</span>
            </button>
          </div>
        ) : debouncedQuery.length > 0 ? (
          <section className="space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#F4F1EA]">
                Results for &ldquo;{debouncedQuery}&rdquo;
              </h2>
              {searchQuery.isFetching && (
                <span className="text-xs text-[#A09A8E]">Searching</span>
              )}
            </div>

            {searchQuery.isError ? (
              <p className="rounded-[10px] border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-4 py-3 text-sm text-[#D96B6B]">
                {(searchQuery.error as Error).message}
              </p>
            ) : searchQuery.data ? (
              <>
                {searchType === 'all' && (
                  <div className="space-y-7">
                    {visibleSearchTracks.length === 0 &&
                    searchQuery.data.albums.length === 0 &&
                    searchQuery.data.artists.length === 0 &&
                    searchQuery.data.playlists.length === 0 ? (
                      <p className="rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                        No matching results found
                      </p>
                    ) : (
                      <>
                        {visibleSearchTracks.length > 0 && (
                          <TrackResultSection
                            title="Songs & Videos"
                            tracks={visibleSearchTracks}
                            onPlayAll={(tracks) => void play(tracks[0], tracks)}
                          />
                        )}

                        {searchQuery.data.artists.length > 0 && (
                          <div className="space-y-3">
                            <h3 className="text-sm font-semibold text-[#F4F1EA]">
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
                            <h3 className="text-sm font-semibold text-[#F4F1EA]">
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
                            <h3 className="text-sm font-semibold text-[#F4F1EA]">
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
                    tracks={visibleSearchTracks}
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
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] hover:bg-[#1C1B18]"
              >
                <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
                <span>Back</span>
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <SelectTracksButton tracks={visibleSelectedPlaylistTracks} />
                <button
                  type="button"
                  disabled={visibleSelectedPlaylistTracks.length === 0}
                  onClick={() => {
                    if (visibleSelectedPlaylistTracks.length > 0) {
                      void play(
                        visibleSelectedPlaylistTracks[0],
                        visibleSelectedPlaylistTracks,
                      );
                    }
                  }}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[8px] bg-[#F4F1EA] px-4 py-2 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
                >
                  <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                  <span>Play all</span>
                </button>

                <button
                  type="button"
                  disabled={visibleSelectedPlaylistTracks.length === 0}
                  onClick={() =>
                    void downloadPlaylist(
                      selectedPlaylist,
                      visibleSelectedPlaylistTracks,
                      downloadQuality,
                    )
                  }
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-4 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>Download playlist</span>
                </button>
              </div>
            </div>

            <div className="flex items-center gap-4 rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
              <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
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
                {selectedPlaylist.description && (
                  <p className="truncate text-xs text-[#A09A8E]">
                    {selectedPlaylist.description}
                  </p>
                )}
              </div>
            </div>

            {playlistTracksQuery.isLoading ? (
              <SkeletonRow count={6} />
            ) : playlistTracksQuery.isError ? (
              <p className="rounded-[10px] border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-4 py-3 text-sm text-[#D96B6B]">
                {(playlistTracksQuery.error as Error).message}
              </p>
            ) : (
              <div className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
                {visibleSelectedPlaylistTracks.map((track, idx) => (
                  <TrackRow
                    key={`${track.pluginId}:${track.id}:${idx}`}
                    track={track}
                    queue={visibleSelectedPlaylistTracks}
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
                  <h2 className="text-base font-semibold text-[#F4F1EA]">
                    Recent searches
                  </h2>
                  <button
                    type="button"
                    onClick={() => void clearSearchHistory()}
                    className="min-h-[32px] rounded-[6px] px-2.5 py-1 text-xs font-medium text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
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
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 py-1.5 text-xs font-medium text-[#F4F1EA] transition-colors hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18]"
                    >
                      <Clock className="h-3.5 w-3.5 text-[#6D685E]" strokeWidth={1.5} />
                      <span>{item}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : (
              <div className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-12 text-center">
                <Search className="mx-auto mb-2 h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
                <p className="text-sm font-medium text-[#F4F1EA]">
                  Search Vesper
                </p>
                <p className="mt-1 text-xs text-[#A09A8E]">
                  Find songs, music videos, albums, artists, and playlists
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </PullToRefresh>
  );
}
