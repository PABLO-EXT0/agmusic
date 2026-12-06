import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bookmark,
  BookmarkPlus,
  Check,
  Clock,
  Disc,
  Download,
  FolderPlus,
  GitMerge,
  HardDrive,
  Heart,
  ListChecks,
  ListMusic,
  Loader2,
  LogIn,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shuffle,
  Trash2,
  User,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { usePlatform } from '../../hooks/usePlatform';
import {
  getPlaylistTracks,
  getUserPlaylists,
  getUserPlaylistTracks,
  isTauriRuntime,
} from '../../services/tauri';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { useToastStore } from '../../stores/useToastStore';
import { mediaKey, toErrorMessage } from '../../stores/utils';
import type {
  DownloadItem,
  OfflinePlaylist,
  Playlist,
  Track,
  UserPlaylist,
} from '../../types';
import { triggerHaptic } from '../../utils/haptics';
import { PullToRefresh } from './PullToRefresh';
import { TrackRow } from './TrackRow';

type LibraryTab = 'liked' | 'playlists' | 'downloads' | 'history' | 'saved';
type TrackSortMode = 'default' | 'title' | 'artist' | 'duration';
type PlaylistSortMode = 'recent' | 'title' | 'tracks';
type DownloadSortMode = 'recent' | 'title' | 'size' | 'status';
type DownloadStatusFilter = 'all' | 'active' | 'paused' | 'completed' | 'failed';
type SavedSortMode = 'recent' | 'name';

const LIBRARY_TABS: { id: LibraryTab; label: string }[] = [
  { id: 'liked', label: 'Liked' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'history', label: 'History' },
  { id: 'saved', label: 'Saved' },
];

const TRACK_SORT_OPTIONS: { value: TrackSortMode; label: string }[] = [
  { value: 'default', label: 'Default Order' },
  { value: 'title', label: 'Title A–Z' },
  { value: 'artist', label: 'Artist A–Z' },
  { value: 'duration', label: 'Duration' },
];

const PLAYLIST_SORT_OPTIONS: { value: PlaylistSortMode; label: string }[] = [
  { value: 'recent', label: 'Recent' },
  { value: 'title', label: 'Title A–Z' },
  { value: 'tracks', label: 'Most Tracks' },
];

const DOWNLOAD_SORT_OPTIONS: { value: DownloadSortMode; label: string }[] = [
  { value: 'recent', label: 'Recent' },
  { value: 'title', label: 'Title A–Z' },
  { value: 'size', label: 'Largest' },
  { value: 'status', label: 'Status' },
];

const SAVED_SORT_OPTIONS: { value: SavedSortMode; label: string }[] = [
  { value: 'recent', label: 'Recent' },
  { value: 'name', label: 'Name A–Z' },
];

const DOWNLOAD_FILTER_CHIPS: { id: DownloadStatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'paused', label: 'Paused' },
  { id: 'completed', label: 'Completed' },
  { id: 'failed', label: 'Failed' },
];

function shuffleCopy<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function filterAndSortIndexedTracks(
  tracks: Track[],
  query: string,
  sort: TrackSortMode,
): { track: Track; originalIndex: number }[] {
  const q = query.trim().toLowerCase();
  const indexed = tracks.map((track, originalIndex) => ({
    track,
    originalIndex,
  }));
  const filtered = q
    ? indexed.filter(
        ({ track }) =>
          track.title.toLowerCase().includes(q) ||
          track.artists.some((a) => a.toLowerCase().includes(q)) ||
          (track.album?.toLowerCase().includes(q) ?? false),
      )
    : indexed;

  if (sort === 'default') {
    return filtered;
  }

  return [...filtered].sort((a, b) => {
    if (sort === 'title') {
      return a.track.title.localeCompare(b.track.title);
    }
    if (sort === 'artist') {
      return (a.track.artists[0] ?? '').localeCompare(b.track.artists[0] ?? '');
    }
    return b.track.durationMs - a.track.durationMs;
  });
}

function FilterSortBar<S extends string>({
  query,
  onQueryChange,
  placeholder,
  sort,
  onSortChange,
  sortOptions,
}: {
  query: string;
  onQueryChange: (next: string) => void;
  placeholder: string;
  sort: S;
  onSortChange: (next: S) => void;
  sortOptions: { value: S; label: string }[];
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[180px] flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
        <input
          type="search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={placeholder}
          className="min-h-[40px] w-full rounded-xl border border-white/10 bg-zinc-950/90 py-1.5 pl-9 pr-9 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-emerald-500/60"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear filter"
            onClick={() => onQueryChange('')}
            className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <select
        aria-label="Sort items"
        value={sort}
        onChange={(e) => onSortChange(e.target.value as S)}
        className="min-h-[40px] rounded-xl border border-white/10 bg-zinc-950/90 px-3 py-1.5 text-xs font-medium text-zinc-200 outline-none focus:border-emerald-500/60"
      >
        {sortOptions.map((opt) => (
          <option key={opt.value} value={opt.value}>
            Sort: {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Formats a byte count into a human-readable storage size string. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const value = bytes / 1024 ** idx;
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

/** Personal music library view covering Liked, Playlists, Downloads, History, and Saved items. */
export function LibraryView() {
  const queryClient = useQueryClient();

  const likedTracks = useLibraryStore((s) => s.likedTracks);
  const history = useLibraryStore((s) => s.history);
  const savedAlbums = useLibraryStore((s) => s.savedAlbums);
  const savedArtists = useLibraryStore((s) => s.savedArtists);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const renamePlaylist = useLibraryStore((s) => s.renamePlaylist);
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const removeTrackFromPlaylist = useLibraryStore(
    (s) => s.removeTrackFromPlaylist,
  );
  const importPlaylist = useLibraryStore((s) => s.importPlaylist);
  const mergePlaylistIntoLocal = useLibraryStore(
    (s) => s.mergePlaylistIntoLocal,
  );
  const deduplicatePlaylist = useLibraryStore((s) => s.deduplicatePlaylist);
  const importLocalFolder = useLibraryStore((s) => s.importLocalFolder);
  const loadLibrary = useLibraryStore((s) => s.loadLibrary);

  const downloads = useDownloadStore((s) => s.downloads);
  const activeDownloadCount = useDownloadStore((s) => s.activeCount);
  const pausedDownloadCount = useDownloadStore((s) => s.pausedCount);
  const pendingDeleteKeys = useDownloadStore((s) => s.pendingDeleteKeys);
  const offlinePlaylists = useDownloadStore((s) => s.offlinePlaylists);
  const storageStats = useDownloadStore((s) => s.storageStats);
  const loadDownloads = useDownloadStore((s) => s.loadDownloads);
  const downloadTrack = useDownloadStore((s) => s.downloadTrack);
  const downloadPlaylist = useDownloadStore((s) => s.downloadPlaylist);
  const cancelDownload = useDownloadStore((s) => s.cancelDownload);
  const deleteDownloadWithUndo = useDownloadStore(
    (s) => s.deleteDownloadWithUndo,
  );
  const pauseAllDownloads = useDownloadStore((s) => s.pauseAll);
  const resumeAllDownloads = useDownloadStore((s) => s.resumeAll);
  const clearAllDownloads = useDownloadStore((s) => s.clearAll);

  const { isAndroid } = usePlatform();
  const inTauri = isTauriRuntime();
  const hasYtmusicCookie = useSettingsStore((s) => s.hasYtmusicCookie);
  const settingsBusy = useSettingsStore((s) => s.busy);
  const offlineMode = useSettingsStore((s) => s.offlineMode);
  const setOfflineMode = useSettingsStore((s) => s.setOfflineMode);
  const signInYtmusic = useSettingsStore((s) => s.signInYtmusic);
  const showToast = useToastStore((s) => s.showToast);

  const play = usePlayerStore((s) => s.play);
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const openArtist = useNavigationStore((s) => s.openArtist);
  const setAppTab = useNavigationStore((s) => s.setActiveTab);

  const [activeTab, setActiveTab] = useState<LibraryTab>('liked');
  const [newPlaylistTitle, setNewPlaylistTitle] = useState('');
  const [newPlaylistDesc, setNewPlaylistDesc] = useState('');
  const [selectedUserPlaylist, setSelectedUserPlaylist] =
    useState<UserPlaylist | null>(null);
  const [selectedOfflinePlaylist, setSelectedOfflinePlaylist] =
    useState<OfflinePlaylist | null>(null);
  const [selectedRemotePlaylist, setSelectedRemotePlaylist] =
    useState<Playlist | null>(null);
  const [selectedRemoteIds, setSelectedRemoteIds] = useState<
    Record<string, boolean>
  >({});
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [savingRemote, setSavingRemote] = useState(false);
  const [importingFolder, setImportingFolder] = useState(false);
  const [playlistNotice, setPlaylistNotice] = useState<string | null>(null);
  const [mergeSources, setMergeSources] = useState<
    { playlist: Playlist; tracks?: Track[] }[] | null
  >(null);
  const [mergeNewTitle, setMergeNewTitle] = useState('');
  const [mergeInFlight, setMergeInFlight] = useState(false);
  const [renamingPlaylistId, setRenamingPlaylistId] = useState<string | null>(
    null,
  );
  const [renameValue, setRenameValue] = useState('');
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const [likedFilter, setLikedFilter] = useState('');
  const [likedSort, setLikedSort] = useState<TrackSortMode>('default');
  const [playlistFilter, setPlaylistFilter] = useState('');
  const [playlistSort, setPlaylistSort] = useState<PlaylistSortMode>('recent');
  const [detailTrackFilter, setDetailTrackFilter] = useState('');
  const [detailTrackSort, setDetailTrackSort] =
    useState<TrackSortMode>('default');
  const [downloadFilter, setDownloadFilter] = useState('');
  const [downloadSort, setDownloadSort] = useState<DownloadSortMode>('recent');
  const [downloadStatusFilter, setDownloadStatusFilter] =
    useState<DownloadStatusFilter>('all');
  const [historyFilter, setHistoryFilter] = useState('');
  const [historySort, setHistorySort] = useState<TrackSortMode>('default');
  const [savedFilter, setSavedFilter] = useState('');
  const [savedSort, setSavedSort] = useState<SavedSortMode>('recent');

  useEffect(() => {
    if (
      !selectedUserPlaylist &&
      !selectedOfflinePlaylist &&
      !selectedRemotePlaylist &&
      !mergeSources
    ) {
      return;
    }
    const handleBack = (event: Event) => {
      if (event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      if (mergeSources) {
        setMergeSources(null);
        return;
      }
      setSelectedUserPlaylist(null);
      setSelectedOfflinePlaylist(null);
      setSelectedRemotePlaylist(null);
    };
    window.addEventListener('agmusic:back', handleBack);
    return () => window.removeEventListener('agmusic:back', handleBack);
  }, [
    selectedUserPlaylist,
    selectedOfflinePlaylist,
    selectedRemotePlaylist,
    mergeSources,
  ]);

  const userPlaylistTracksQuery = useQuery({
    queryKey: ['userPlaylistTracks', selectedUserPlaylist?.id],
    queryFn: () => getUserPlaylistTracks(selectedUserPlaylist!.id),
    enabled: inTauri && Boolean(selectedUserPlaylist),
  });

  const remotePlaylistsQuery = useQuery({
    queryKey: ['ytmusicUserPlaylists', hasYtmusicCookie],
    queryFn: () => getUserPlaylists('ytmusic'),
    enabled: inTauri && hasYtmusicCookie,
  });

  const remotePlaylistTracksQuery = useQuery({
    queryKey: [
      'remotePlaylistTracks',
      selectedRemotePlaylist?.pluginId,
      selectedRemotePlaylist?.id,
    ],
    queryFn: () =>
      getPlaylistTracks(
        selectedRemotePlaylist!.pluginId,
        selectedRemotePlaylist!.id,
      ),
    enabled: inTauri && Boolean(selectedRemotePlaylist),
  });

  const handleCreatePlaylist = async (event: React.FormEvent) => {
    event.preventDefault();
    const title = newPlaylistTitle.trim();
    if (!title) {
      return;
    }
    const created = await createPlaylist(
      title,
      newPlaylistDesc.trim() || undefined,
    );
    if (created) {
      setNewPlaylistTitle('');
      setNewPlaylistDesc('');
    }
  };

  const handleRenameSubmit = async (playlistId: string) => {
    const trimmed = renameValue.trim();
    if (!trimmed) {
      return;
    }
    await renamePlaylist(playlistId, trimmed);
    if (selectedUserPlaylist?.id === playlistId) {
      setSelectedUserPlaylist({ ...selectedUserPlaylist, title: trimmed });
    }
    setRenamingPlaylistId(null);
    setRenameValue('');
  };

  const handleRemovePlaylistTrack = async (
    playlistId: string,
    position: number,
    track: Track,
  ) => {
    await removeTrackFromPlaylist(playlistId, position);
    await queryClient.invalidateQueries({
      queryKey: ['userPlaylistTracks', playlistId],
    });
    showToast(`Removed "${track.title}"`, {
      actionLabel: 'Undo',
      onAction: () => {
        void (async () => {
          await addTrackToPlaylist(playlistId, track);
          await queryClient.invalidateQueries({
            queryKey: ['userPlaylistTracks', playlistId],
          });
        })();
      },
    });
  };

  const handleDeduplicatePlaylist = async (playlistId: string) => {
    const removed = await deduplicatePlaylist(playlistId);
    if (removed > 0) {
      await queryClient.invalidateQueries({
        queryKey: ['userPlaylistTracks', playlistId],
      });
      showToast(`Removed ${removed} duplicate track${removed === 1 ? '' : 's'}`);
    } else {
      showToast('No duplicate tracks found');
    }
  };

  const handleImportLocalFolder = async () => {
    if (importingFolder) {
      return;
    }
    setImportingFolder(true);
    setPlaylistNotice(null);
    try {
      const result = await importLocalFolder();
      if (result) {
        triggerHaptic('light');
        await Promise.all([
          loadDownloads(),
          queryClient.invalidateQueries({
            queryKey: ['userPlaylistTracks', result.playlist.id],
          }),
        ]);
        const msg =
          result.addedCount > 0
            ? `Imported ${result.addedCount} track${result.addedCount === 1 ? '' : 's'} into "${result.playlist.title}" (ready offline).`
            : `Updated "${result.playlist.title}" (${result.skippedCount} already in playlist).`;
        setPlaylistNotice(msg);
        showToast(msg);
      } else {
        const err = useLibraryStore.getState().error;
        if (err) {
          showToast(err);
        }
      }
    } finally {
      setImportingFolder(false);
    }
  };

  const handleShufflePlay = (tracks: Track[]) => {
    if (tracks.length === 0) {
      return;
    }
    const shuffled = shuffleCopy(tracks);
    triggerHaptic('light');
    void play(shuffled[0], shuffled);
  };

  const handlePullRefresh = async () => {
    await Promise.all([
      loadLibrary(),
      loadDownloads(),
      selectedUserPlaylist
        ? queryClient.invalidateQueries({
            queryKey: ['userPlaylistTracks', selectedUserPlaylist.id],
          })
        : Promise.resolve(),
      hasYtmusicCookie
        ? queryClient.invalidateQueries({ queryKey: ['ytmusicUserPlaylists'] })
        : Promise.resolve(),
    ]);
  };

  const resetDetailFilters = () => {
    setDetailTrackFilter('');
    setDetailTrackSort('default');
  };

  const activeUserPlaylistTracks = userPlaylistTracksQuery.data ?? [];
  const remotePlaylists = remotePlaylistsQuery.data ?? [];
  const activeRemoteTracks = remotePlaylistTracksQuery.data ?? [];
  const visibleDownloads = useMemo(
    () =>
      downloads.filter(
        (d) => !pendingDeleteKeys[mediaKey(d.track.pluginId, d.track.id)],
      ),
    [downloads, pendingDeleteKeys],
  );
  const failedDownloads = visibleDownloads.filter(
    (d) => d.status === 'failed' || d.status === 'cancelled',
  );
  const selectedRemoteList = remotePlaylists.filter(
    (pl) => selectedRemoteIds[`${pl.pluginId}:${pl.id}`],
  );
  const completedKeys = useMemo(
    () =>
      new Set(
        visibleDownloads
          .filter((d) => d.status === 'completed')
          .map((d) => `${d.track.pluginId}:${d.track.id}`),
      ),
    [visibleDownloads],
  );

  const filteredLikedEntries = useMemo(
    () => filterAndSortIndexedTracks(likedTracks, likedFilter, likedSort),
    [likedTracks, likedFilter, likedSort],
  );
  const filteredLikedTracks = useMemo(
    () => filteredLikedEntries.map((e) => e.track),
    [filteredLikedEntries],
  );

  const filteredUserPlaylistEntries = useMemo(
    () =>
      filterAndSortIndexedTracks(
        activeUserPlaylistTracks,
        detailTrackFilter,
        detailTrackSort,
      ),
    [activeUserPlaylistTracks, detailTrackFilter, detailTrackSort],
  );
  const filteredUserPlaylistTracks = useMemo(
    () => filteredUserPlaylistEntries.map((e) => e.track),
    [filteredUserPlaylistEntries],
  );

  const filteredOfflinePlaylistTracks = useMemo(
    () =>
      filterAndSortIndexedTracks(
        selectedOfflinePlaylist?.tracks ?? [],
        detailTrackFilter,
        detailTrackSort,
      ).map((e) => e.track),
    [selectedOfflinePlaylist, detailTrackFilter, detailTrackSort],
  );

  const filteredRemotePlaylistTracks = useMemo(
    () =>
      filterAndSortIndexedTracks(
        activeRemoteTracks,
        detailTrackFilter,
        detailTrackSort,
      ).map((e) => e.track),
    [activeRemoteTracks, detailTrackFilter, detailTrackSort],
  );

  const filteredRemotePlaylists = useMemo(() => {
    const q = playlistFilter.trim().toLowerCase();
    const list = q
      ? remotePlaylists.filter(
          (pl) =>
            pl.title.toLowerCase().includes(q) ||
            (pl.owner?.toLowerCase().includes(q) ?? false) ||
            (pl.description?.toLowerCase().includes(q) ?? false),
        )
      : remotePlaylists;
    if (playlistSort === 'title') {
      return [...list].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (playlistSort === 'tracks') {
      return [...list].sort((a, b) => b.trackCount - a.trackCount);
    }
    return list;
  }, [remotePlaylists, playlistFilter, playlistSort]);

  const filteredUserPlaylists = useMemo(() => {
    const q = playlistFilter.trim().toLowerCase();
    const list = q
      ? userPlaylists.filter(
          (pl) =>
            pl.title.toLowerCase().includes(q) ||
            (pl.description?.toLowerCase().includes(q) ?? false),
        )
      : userPlaylists;
    if (playlistSort === 'title') {
      return [...list].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (playlistSort === 'tracks') {
      return [...list].sort((a, b) => b.trackCount - a.trackCount);
    }
    return list;
  }, [userPlaylists, playlistFilter, playlistSort]);

  const filteredOfflinePlaylists = useMemo(() => {
    const q = playlistFilter.trim().toLowerCase();
    const list = q
      ? offlinePlaylists.filter((entry) =>
          entry.playlist.title.toLowerCase().includes(q),
        )
      : offlinePlaylists;
    if (playlistSort === 'title') {
      return [...list].sort((a, b) =>
        a.playlist.title.localeCompare(b.playlist.title),
      );
    }
    if (playlistSort === 'tracks') {
      return [...list].sort((a, b) => b.tracks.length - a.tracks.length);
    }
    return list;
  }, [offlinePlaylists, playlistFilter, playlistSort]);

  const filteredDownloads = useMemo(() => {
    const q = downloadFilter.trim().toLowerCase();
    const statusFiltered = visibleDownloads.filter((item) => {
      if (downloadStatusFilter === 'active') {
        return item.status === 'queued' || item.status === 'downloading';
      }
      if (downloadStatusFilter === 'paused') {
        return item.status === 'paused';
      }
      if (downloadStatusFilter === 'completed') {
        return item.status === 'completed';
      }
      if (downloadStatusFilter === 'failed') {
        return item.status === 'failed' || item.status === 'cancelled';
      }
      return true;
    });
    const list = q
      ? statusFiltered.filter(
          (item) =>
            item.track.title.toLowerCase().includes(q) ||
            item.track.artists.some((a) => a.toLowerCase().includes(q)),
        )
      : statusFiltered;
    if (downloadSort === 'title') {
      return [...list].sort((a, b) =>
        a.track.title.localeCompare(b.track.title),
      );
    }
    if (downloadSort === 'size') {
      return [...list].sort(
        (a, b) =>
          (b.bytesTotal || b.bytesDownloaded) -
          (a.bytesTotal || a.bytesDownloaded),
      );
    }
    if (downloadSort === 'status') {
      const rank = (s: DownloadItem['status']) => {
        if (s === 'downloading') return 0;
        if (s === 'queued') return 1;
        if (s === 'paused') return 2;
        if (s === 'failed' || s === 'cancelled') return 3;
        return 4;
      };
      return [...list].sort((a, b) => rank(a.status) - rank(b.status));
    }
    return list;
  }, [visibleDownloads, downloadFilter, downloadStatusFilter, downloadSort]);

  const filteredHistoryTracks = useMemo(
    () =>
      filterAndSortIndexedTracks(history, historyFilter, historySort).map(
        (e) => e.track,
      ),
    [history, historyFilter, historySort],
  );

  const filteredSavedAlbums = useMemo(() => {
    const q = savedFilter.trim().toLowerCase();
    const list = q
      ? savedAlbums.filter(
          (a) =>
            a.title.toLowerCase().includes(q) ||
            a.artists.some((artist) => artist.toLowerCase().includes(q)),
        )
      : savedAlbums;
    return savedSort === 'name'
      ? [...list].sort((a, b) => a.title.localeCompare(b.title))
      : list;
  }, [savedAlbums, savedFilter, savedSort]);

  const filteredSavedArtists = useMemo(() => {
    const q = savedFilter.trim().toLowerCase();
    const list = q
      ? savedArtists.filter((a) => a.name.toLowerCase().includes(q))
      : savedArtists;
    return savedSort === 'name'
      ? [...list].sort((a, b) => a.name.localeCompare(b.name))
      : list;
  }, [savedArtists, savedFilter, savedSort]);

  const handleYoutubeSignIn = async () => {
    if (isAndroid) {
      const ok = await signInYtmusic();
      if (ok) {
        void queryClient.invalidateQueries({
          queryKey: ['ytmusicUserPlaylists'],
        });
      }
    } else {
      setAppTab('settings');
    }
  };

  const toggleRemoteSelection = (playlist: Playlist) => {
    const key = `${playlist.pluginId}:${playlist.id}`;
    setSelectedRemoteIds((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleDownloadSelectedPlaylists = async () => {
    if (selectedRemoteList.length === 0 || batchDownloading) {
      return;
    }
    setBatchDownloading(true);
    try {
      for (const playlist of selectedRemoteList) {
        await downloadPlaylist(playlist);
      }
      setSelectedRemoteIds({});
      setActiveTab('downloads');
    } finally {
      setBatchDownloading(false);
    }
  };

  const handleSaveRemoteLocal = async (playlist: Playlist, tracks?: Track[]) => {
    if (savingRemote) {
      return;
    }
    setSavingRemote(true);
    setPlaylistNotice(null);
    try {
      const saved = await importPlaylist(playlist, tracks);
      if (saved) {
        setPlaylistNotice(
          `Saved "${saved.title}" (${saved.trackCount} tracks) to Your Playlists — keeps working even if you sign out.`,
        );
      }
    } finally {
      setSavingRemote(false);
    }
  };

  const handleSaveSelectedPlaylists = async () => {
    if (selectedRemoteList.length === 0 || savingRemote) {
      return;
    }
    setSavingRemote(true);
    setPlaylistNotice(null);
    try {
      let savedCount = 0;
      for (const playlist of selectedRemoteList) {
        const saved = await importPlaylist(playlist);
        if (saved) {
          savedCount += 1;
        }
      }
      if (savedCount > 0) {
        setSelectedRemoteIds({});
        setPlaylistNotice(
          `Saved ${savedCount} playlist${savedCount === 1 ? '' : 's'} to Your Playlists — persists even if you sign out.`,
        );
      }
    } finally {
      setSavingRemote(false);
    }
  };

  const handleMergeIntoTarget = async (target: UserPlaylist) => {
    if (!mergeSources || mergeSources.length === 0 || mergeInFlight) {
      return;
    }
    setMergeInFlight(true);
    setPlaylistNotice(null);
    try {
      let totalAdded = 0;
      let totalSkipped = 0;
      for (const src of mergeSources) {
        const res = await mergePlaylistIntoLocal(
          target.id,
          src.playlist,
          src.tracks,
        );
        if (res) {
          totalAdded += res.addedCount;
          totalSkipped += res.skippedCount;
        }
      }
      await queryClient.invalidateQueries({
        queryKey: ['userPlaylistTracks', target.id],
      });
      setSelectedRemoteIds({});
      setMergeSources(null);
      setPlaylistNotice(
        `Merged ${totalAdded} new track${totalAdded === 1 ? '' : 's'} into "${target.title}"${totalSkipped > 0 ? ` (${totalSkipped} duplicates skipped)` : ''}.`,
      );
    } finally {
      setMergeInFlight(false);
    }
  };

  const handleCreateAndMerge = async (event: React.FormEvent) => {
    event.preventDefault();
    const title = mergeNewTitle.trim();
    if (!title || !mergeSources || mergeSources.length === 0 || mergeInFlight) {
      return;
    }
    const created = await createPlaylist(title);
    if (created) {
      setMergeNewTitle('');
      await handleMergeIntoTarget(created);
    }
  };

  return (
    <PullToRefresh onRefresh={handlePullRefresh}>
      <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-xl font-bold tracking-tight text-zinc-100">
              Library
            </h1>
            <button
              type="button"
              role="switch"
              aria-checked={offlineMode}
              onClick={() => {
                const next = !offlineMode;
                triggerHaptic('light');
                void setOfflineMode(next);
                showToast(
                  next
                    ? 'Offline-Only Mode enabled'
                    : 'Offline-Only Mode disabled',
                );
              }}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
                offlineMode
                  ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                  : 'border-white/10 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              {offlineMode ? (
                <WifiOff className="h-3.5 w-3.5 text-amber-300" />
              ) : (
                <Wifi className="h-3.5 w-3.5 text-emerald-400" />
              )}
              <span>{offlineMode ? 'Offline Only: ON' : 'Offline Mode'}</span>
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {LIBRARY_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  setSelectedUserPlaylist(null);
                  setSelectedOfflinePlaylist(null);
                  setSelectedRemotePlaylist(null);
                  resetDetailFilters();
                  setConfirmClearAll(false);
                }}
                className={`min-h-[40px] rounded-full px-4 py-1.5 text-xs font-medium transition ${
                  activeTab === tab.id
                    ? 'bg-emerald-500 text-zinc-950'
                    : 'border border-white/10 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* LIKED */}
        {activeTab === 'liked' && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm text-zinc-300">
                <Heart className="h-4 w-4 fill-rose-400 text-rose-400" />
                <span>
                  {filteredLikedTracks.length === likedTracks.length
                    ? `${likedTracks.length} liked tracks`
                    : `${filteredLikedTracks.length} of ${likedTracks.length} liked`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={filteredLikedTracks.length === 0}
                  onClick={() => handleShufflePlay(filteredLikedTracks)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                >
                  <Shuffle className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Shuffle</span>
                </button>
                <button
                  type="button"
                  disabled={filteredLikedTracks.length === 0}
                  onClick={() =>
                    void play(filteredLikedTracks[0], filteredLikedTracks)
                  }
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>Play All</span>
                </button>
              </div>
            </div>

            {likedTracks.length > 0 && (
              <FilterSortBar
                query={likedFilter}
                onQueryChange={setLikedFilter}
                placeholder="Filter liked songs..."
                sort={likedSort}
                onSortChange={setLikedSort}
                sortOptions={TRACK_SORT_OPTIONS}
              />
            )}

            {likedTracks.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-12 text-center">
                <Heart className="mx-auto mb-2 h-7 w-7 text-zinc-600" />
                <p className="text-sm font-medium text-zinc-300">
                  No liked tracks yet
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  Tap the heart icon on any track to save it here.
                </p>
              </div>
            ) : filteredLikedTracks.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
                No liked songs match &ldquo;{likedFilter}&rdquo;.
              </p>
            ) : (
              <div className="rounded-2xl border border-white/10 bg-zinc-900/40 p-1.5 sm:p-2">
                {filteredLikedTracks.map((track, idx) => (
                  <TrackRow
                    key={`${track.pluginId}:${track.id}:${idx}`}
                    track={track}
                    queue={filteredLikedTracks}
                  />
                ))}
              </div>
            )}
          </section>
        )}

      {/* PLAYLISTS */}
      {activeTab === 'playlists' && (
        <section className="space-y-6">
          {selectedUserPlaylist ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedUserPlaylist(null);
                    resetDetailFilters();
                  }}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/10 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>All Playlists</span>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={activeUserPlaylistTracks.length < 2}
                    onClick={() =>
                      void handleDeduplicatePlaylist(selectedUserPlaylist.id)
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                  >
                    <ListChecks className="h-4 w-4 text-sky-400" />
                    <span>Clean Duplicates</span>
                  </button>
                  <button
                    type="button"
                    disabled={activeUserPlaylistTracks.length === 0}
                    onClick={() => {
                      void downloadPlaylist(
                        {
                          id: selectedUserPlaylist.id,
                          pluginId: 'local',
                          title: selectedUserPlaylist.title,
                          description: selectedUserPlaylist.description,
                          artworkUrl: selectedUserPlaylist.artworkUrl,
                          trackCount: activeUserPlaylistTracks.length,
                        },
                        activeUserPlaylistTracks,
                      );
                      setActiveTab('downloads');
                    }}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-40"
                  >
                    <Download className="h-4 w-4" />
                    <span>Download Playlist</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredUserPlaylistTracks.length === 0}
                    onClick={() =>
                      handleShufflePlay(filteredUserPlaylistTracks)
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                  >
                    <Shuffle className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Shuffle</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredUserPlaylistTracks.length === 0}
                    onClick={() =>
                      void play(
                        filteredUserPlaylistTracks[0],
                        filteredUserPlaylistTracks,
                      )
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Play All</span>
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-white/10 bg-zinc-900/60 p-4">
                <h2 className="text-lg font-semibold text-zinc-100">
                  {selectedUserPlaylist.title}
                </h2>
                {selectedUserPlaylist.description && (
                  <p className="mt-1 text-xs text-zinc-400">
                    {selectedUserPlaylist.description}
                  </p>
                )}
                <p className="mt-1 text-xs text-zinc-500">
                  {activeUserPlaylistTracks.length} tracks
                </p>
              </div>

              {activeUserPlaylistTracks.length > 0 && (
                <FilterSortBar
                  query={detailTrackFilter}
                  onQueryChange={setDetailTrackFilter}
                  placeholder="Search inside playlist..."
                  sort={detailTrackSort}
                  onSortChange={setDetailTrackSort}
                  sortOptions={TRACK_SORT_OPTIONS}
                />
              )}

              {userPlaylistTracksQuery.isLoading ? (
                <p className="text-sm text-zinc-400">Loading tracks...</p>
              ) : activeUserPlaylistTracks.length === 0 ? (
                <p className="rounded-2xl border border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
                  This playlist is empty. Use the track menu (&hellip;) to add
                  tracks.
                </p>
              ) : filteredUserPlaylistEntries.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
                  No tracks match &ldquo;{detailTrackFilter}&rdquo;.
                </p>
              ) : (
                <div className="rounded-2xl border border-white/10 bg-zinc-900/40 p-1.5 sm:p-2">
                  {filteredUserPlaylistEntries.map(
                    ({ track, originalIndex }, displayIdx) => (
                      <TrackRow
                        key={`${track.pluginId}:${track.id}:${originalIndex}`}
                        track={track}
                        queue={filteredUserPlaylistTracks}
                        index={displayIdx}
                        onRemove={() =>
                          void handleRemovePlaylistTrack(
                            selectedUserPlaylist.id,
                            originalIndex,
                            track,
                          )
                        }
                      />
                    ),
                  )}
                </div>
              )}
            </div>
          ) : selectedOfflinePlaylist ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedOfflinePlaylist(null);
                    resetDetailFilters();
                  }}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/10 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>All Playlists</span>
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={filteredOfflinePlaylistTracks.length === 0}
                    onClick={() =>
                      handleShufflePlay(filteredOfflinePlaylistTracks)
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                  >
                    <Shuffle className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Shuffle</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredOfflinePlaylistTracks.length === 0}
                    onClick={() =>
                      void play(
                        filteredOfflinePlaylistTracks[0],
                        filteredOfflinePlaylistTracks,
                      )
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Play Offline</span>
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-emerald-500/25 bg-zinc-900/60 p-4">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                    <WifiOff className="h-3 w-3" />
                    Offline Playlist
                  </span>
                </div>
                <h2 className="mt-2 text-lg font-semibold text-zinc-100">
                  {selectedOfflinePlaylist.playlist.title}
                </h2>
                <p className="text-xs text-zinc-400">
                  {selectedOfflinePlaylist.tracks.length} tracks
                </p>
              </div>

              {selectedOfflinePlaylist.tracks.length > 0 && (
                <FilterSortBar
                  query={detailTrackFilter}
                  onQueryChange={setDetailTrackFilter}
                  placeholder="Search inside playlist..."
                  sort={detailTrackSort}
                  onSortChange={setDetailTrackSort}
                  sortOptions={TRACK_SORT_OPTIONS}
                />
              )}

              {filteredOfflinePlaylistTracks.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
                  No tracks match &ldquo;{detailTrackFilter}&rdquo;.
                </p>
              ) : (
                <div className="rounded-2xl border border-white/10 bg-zinc-900/40 p-1.5 sm:p-2">
                  {filteredOfflinePlaylistTracks.map((track, idx) => (
                    <TrackRow
                      key={`${track.pluginId}:${track.id}:${idx}`}
                      track={track}
                      queue={filteredOfflinePlaylistTracks}
                      index={idx}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : selectedRemotePlaylist ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedRemotePlaylist(null);
                    resetDetailFilters();
                  }}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/10 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>All Playlists</span>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={savingRemote || activeRemoteTracks.length === 0}
                    onClick={() =>
                      void handleSaveRemoteLocal(
                        selectedRemotePlaylist,
                        activeRemoteTracks,
                      )
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                  >
                    <BookmarkPlus className="h-4 w-4 text-emerald-400" />
                    <span>Save Local</span>
                  </button>
                  <button
                    type="button"
                    disabled={activeRemoteTracks.length === 0}
                    onClick={() =>
                      setMergeSources([
                        {
                          playlist: selectedRemotePlaylist,
                          tracks: activeRemoteTracks,
                        },
                      ])
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                  >
                    <GitMerge className="h-4 w-4 text-sky-400" />
                    <span>Merge into Local</span>
                  </button>
                  <button
                    type="button"
                    disabled={activeRemoteTracks.length === 0}
                    onClick={() => {
                      void downloadPlaylist(
                        selectedRemotePlaylist,
                        activeRemoteTracks,
                      );
                      setActiveTab('downloads');
                    }}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-40"
                  >
                    <Download className="h-4 w-4" />
                    <span>Download Playlist</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredRemotePlaylistTracks.length === 0}
                    onClick={() =>
                      handleShufflePlay(filteredRemotePlaylistTracks)
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                  >
                    <Shuffle className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Shuffle</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredRemotePlaylistTracks.length === 0}
                    onClick={() =>
                      void play(
                        filteredRemotePlaylistTracks[0],
                        filteredRemotePlaylistTracks,
                      )
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Play All</span>
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-white/10 bg-zinc-900/60 p-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-zinc-800">
                    {selectedRemotePlaylist.artworkUrl ? (
                      <img
                        src={selectedRemotePlaylist.artworkUrl}
                        alt={selectedRemotePlaylist.title}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <ListMusic className="h-6 w-6 text-emerald-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h2 className="truncate text-lg font-semibold text-zinc-100">
                      {selectedRemotePlaylist.title}
                    </h2>
                    <p className="text-xs text-zinc-400">
                      {activeRemoteTracks.length} tracks ·{' '}
                      {
                        activeRemoteTracks.filter((t) =>
                          completedKeys.has(`${t.pluginId}:${t.id}`),
                        ).length
                      }{' '}
                      downloaded
                    </p>
                  </div>
                </div>
              </div>

              {activeRemoteTracks.length > 0 && (
                <FilterSortBar
                  query={detailTrackFilter}
                  onQueryChange={setDetailTrackFilter}
                  placeholder="Search inside playlist..."
                  sort={detailTrackSort}
                  onSortChange={setDetailTrackSort}
                  sortOptions={TRACK_SORT_OPTIONS}
                />
              )}

              {remotePlaylistTracksQuery.isLoading ? (
                <div className="flex items-center justify-center gap-2 rounded-2xl border border-white/10 bg-zinc-900/40 px-4 py-10 text-sm text-zinc-400">
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                  <span>Loading YouTube playlist tracks...</span>
                </div>
              ) : remotePlaylistTracksQuery.isError ? (
                <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-200">
                  {toErrorMessage(remotePlaylistTracksQuery.error)}
                </div>
              ) : activeRemoteTracks.length === 0 ? (
                <p className="rounded-2xl border border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
                  No tracks found in this YouTube playlist.
                </p>
              ) : filteredRemotePlaylistTracks.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
                  No tracks match &ldquo;{detailTrackFilter}&rdquo;.
                </p>
              ) : (
                <div className="rounded-2xl border border-white/10 bg-zinc-900/40 p-1.5 sm:p-2">
                  {filteredRemotePlaylistTracks.map((track, idx) => (
                    <TrackRow
                      key={`${track.pluginId}:${track.id}:${idx}`}
                      track={track}
                      queue={filteredRemotePlaylistTracks}
                      index={idx}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              <FilterSortBar
                query={playlistFilter}
                onQueryChange={setPlaylistFilter}
                placeholder="Filter playlists..."
                sort={playlistSort}
                onSortChange={setPlaylistSort}
                sortOptions={PLAYLIST_SORT_OPTIONS}
              />

              {playlistNotice && (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
                  <span>{playlistNotice}</span>
                  <button
                    type="button"
                    aria-label="Dismiss playlist notice"
                    onClick={() => setPlaylistNotice(null)}
                    className="rounded p-1 hover:bg-emerald-500/20"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* YouTube Music Playlists */}
              <div className="space-y-3 rounded-2xl border border-white/10 bg-zinc-900/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-zinc-100">
                      YouTube Music Playlists
                    </h2>
                    <p className="text-xs text-zinc-400">
                      Choose playlists from your YouTube account to download
                      for offline playback.
                    </p>
                  </div>

                  {hasYtmusicCookie && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={remotePlaylistsQuery.isFetching}
                        onClick={() => void remotePlaylistsQuery.refetch()}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${
                            remotePlaylistsQuery.isFetching ? 'animate-spin' : ''
                          }`}
                        />
                        <span>Refresh</span>
                      </button>

                      {remotePlaylists.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              if (
                                selectedRemoteList.length ===
                                remotePlaylists.length
                              ) {
                                setSelectedRemoteIds({});
                              } else {
                                const all: Record<string, boolean> = {};
                                for (const pl of remotePlaylists) {
                                  all[`${pl.pluginId}:${pl.id}`] = true;
                                }
                                setSelectedRemoteIds(all);
                              }
                            }}
                            className="min-h-[40px] rounded-xl border border-white/10 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
                          >
                            {selectedRemoteList.length ===
                            remotePlaylists.length
                              ? 'Clear Selection'
                              : 'Select All'}
                          </button>

                          <button
                            type="button"
                            disabled={
                              selectedRemoteList.length === 0 || savingRemote
                            }
                            onClick={() => void handleSaveSelectedPlaylists()}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                          >
                            {savingRemote ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <BookmarkPlus className="h-3.5 w-3.5 text-emerald-400" />
                            )}
                            <span>
                              Save Local ({selectedRemoteList.length})
                            </span>
                          </button>

                          <button
                            type="button"
                            disabled={selectedRemoteList.length === 0}
                            onClick={() =>
                              setMergeSources(
                                selectedRemoteList.map((playlist) => ({
                                  playlist,
                                })),
                              )
                            }
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                          >
                            <GitMerge className="h-3.5 w-3.5 text-sky-400" />
                            <span>Merge ({selectedRemoteList.length})</span>
                          </button>

                          <button
                            type="button"
                            disabled={
                              selectedRemoteList.length === 0 || batchDownloading
                            }
                            onClick={() =>
                              void handleDownloadSelectedPlaylists()
                            }
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
                          >
                            {batchDownloading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            <span>
                              Download ({selectedRemoteList.length})
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {!hasYtmusicCookie ? (
                  <div className="flex flex-col items-start justify-between gap-3 rounded-xl border border-dashed border-white/10 bg-zinc-950/50 p-4 sm:flex-row sm:items-center">
                    <p className="text-xs text-zinc-400">
                      Sign in with your YouTube / Google account to load your
                      personal playlists and choose which ones to download.
                    </p>
                    <button
                      type="button"
                      disabled={settingsBusy}
                      onClick={() => void handleYoutubeSignIn()}
                      className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-45"
                    >
                      <LogIn className="h-4 w-4" />
                      <span>
                        {isAndroid
                          ? 'Sign in to YouTube Music'
                          : 'Sign in in Settings'}
                      </span>
                    </button>
                  </div>
                ) : remotePlaylistsQuery.isLoading ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                    <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                    <span>Fetching your YouTube playlists...</span>
                  </div>
                ) : remotePlaylistsQuery.isError ? (
                  <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
                    {toErrorMessage(remotePlaylistsQuery.error)}
                  </div>
                ) : remotePlaylists.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-white/10 bg-zinc-950/40 px-4 py-6 text-center text-xs text-zinc-400">
                    No playlists returned for this account. Tap Refresh or sign
                    in again in Settings if your cookie expired.
                  </p>
                ) : filteredRemotePlaylists.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-white/10 bg-zinc-950/40 px-4 py-6 text-center text-xs text-zinc-400">
                    No YouTube playlists match &ldquo;{playlistFilter}&rdquo;.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {filteredRemotePlaylists.map((playlist) => {
                      const key = `${playlist.pluginId}:${playlist.id}`;
                      const checked = Boolean(selectedRemoteIds[key]);
                      return (
                        <div
                          key={key}
                          className={`flex items-center justify-between gap-2 rounded-2xl border p-2.5 transition ${
                            checked
                              ? 'border-emerald-500/50 bg-emerald-500/10'
                              : 'border-white/10 bg-zinc-950/60'
                          }`}
                        >
                          <button
                            type="button"
                            aria-label={`Select ${playlist.title}`}
                            aria-pressed={checked}
                            onClick={() => toggleRemoteSelection(playlist)}
                            className="flex min-h-[44px] min-w-[40px] shrink-0 items-center justify-center rounded-lg"
                          >
                            <span
                              className={`flex h-5 w-5 items-center justify-center rounded-md border transition ${
                                checked
                                  ? 'border-emerald-400 bg-emerald-500 text-zinc-950'
                                  : 'border-zinc-600 bg-zinc-900 text-transparent'
                              }`}
                            >
                              <Check className="h-3.5 w-3.5 stroke-[3]" />
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              resetDetailFilters();
                              setSelectedRemotePlaylist(playlist);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                          >
                            <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-zinc-800">
                              {playlist.artworkUrl ? (
                                <img
                                  src={playlist.artworkUrl}
                                  alt={playlist.title}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <ListMusic className="h-5 w-5 text-emerald-400" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-zinc-100">
                                {playlist.title}
                              </p>
                              <p className="truncate text-xs text-zinc-400">
                                {playlist.trackCount > 0
                                  ? `${playlist.trackCount} tracks`
                                  : playlist.owner || 'YouTube Music'}
                              </p>
                            </div>
                          </button>

                          <div className="flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              aria-label={`Save ${playlist.title} locally`}
                              disabled={savingRemote}
                              onClick={() => void handleSaveRemoteLocal(playlist)}
                              className="flex min-h-[44px] min-w-[38px] items-center justify-center rounded-xl text-zinc-300 transition hover:bg-zinc-800 hover:text-emerald-400 disabled:opacity-40"
                            >
                              <BookmarkPlus className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Merge ${playlist.title} into local playlist`}
                              onClick={() => setMergeSources([{ playlist }])}
                              className="flex min-h-[44px] min-w-[38px] items-center justify-center rounded-xl text-zinc-300 transition hover:bg-zinc-800 hover:text-sky-400"
                            >
                              <GitMerge className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Download ${playlist.title}`}
                              onClick={() => {
                                void downloadPlaylist(playlist);
                                setActiveTab('downloads');
                              }}
                              className="flex min-h-[44px] min-w-[38px] items-center justify-center rounded-xl text-zinc-300 transition hover:bg-zinc-800 hover:text-emerald-400"
                            >
                              <Download className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Create playlist form */}
              <form
                onSubmit={(e) => void handleCreatePlaylist(e)}
                className="rounded-2xl border border-white/10 bg-zinc-900/60 p-4 space-y-3"
              >
                <h2 className="text-sm font-semibold text-zinc-100">
                  Create Local Playlist
                </h2>
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <input
                    type="text"
                    value={newPlaylistTitle}
                    onChange={(e) => setNewPlaylistTitle(e.target.value)}
                    placeholder="Playlist title..."
                    className="min-h-[44px] flex-1 rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-emerald-500/60"
                  />
                  <input
                    type="text"
                    value={newPlaylistDesc}
                    onChange={(e) => setNewPlaylistDesc(e.target.value)}
                    placeholder="Description (optional)"
                    className="min-h-[44px] flex-1 rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-emerald-500/60"
                  />
                  <button
                    type="submit"
                    disabled={!newPlaylistTitle.trim()}
                    className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
                  >
                    <Plus className="h-4 w-4" />
                    <span>New Playlist</span>
                  </button>
                </div>
              </form>

              {/* Local user playlists */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-zinc-100">
                    Your Playlists
                  </h2>
                  {isAndroid && (
                    <button
                      type="button"
                      disabled={!inTauri || importingFolder}
                      onClick={() => void handleImportLocalFolder()}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-45"
                    >
                      {importingFolder ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <FolderPlus className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {importingFolder ? 'Importing...' : 'Import Folder'}
                      </span>
                    </button>
                  )}
                </div>
                {userPlaylists.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/30 px-4 py-8 text-center text-sm text-zinc-400">
                    No custom playlists created yet.
                  </p>
                ) : filteredUserPlaylists.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/30 px-4 py-8 text-center text-sm text-zinc-400">
                    No local playlists match &ldquo;{playlistFilter}&rdquo;.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {filteredUserPlaylists.map((playlist) => {
                      const isRenaming = renamingPlaylistId === playlist.id;
                      return (
                        <div
                          key={playlist.id}
                          className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-zinc-900/60 p-3"
                        >
                          {isRenaming ? (
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <input
                                type="text"
                                value={renameValue}
                                onChange={(e) => setRenameValue(e.target.value)}
                                className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-white/15 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-emerald-500"
                              />
                              <button
                                type="button"
                                aria-label="Save playlist name"
                                onClick={() => void handleRenameSubmit(playlist.id)}
                                className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-500 text-zinc-950"
                              >
                                <Check className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                aria-label="Cancel rename"
                                onClick={() => setRenamingPlaylistId(null)}
                                className="flex h-10 w-10 items-center justify-center rounded-lg bg-zinc-800 text-zinc-300"
                              >
                                <X className="h-4 w-4" />
                              </button>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  resetDetailFilters();
                                  setSelectedUserPlaylist(playlist);
                                }}
                                className="flex min-w-0 flex-1 items-center gap-3 text-left"
                              >
                                <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-zinc-800">
                                  {playlist.artworkUrl ? (
                                    <img
                                      src={playlist.artworkUrl}
                                      alt={playlist.title}
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <ListMusic className="h-5 w-5 text-emerald-400" />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <p className="truncate text-sm font-semibold text-zinc-100">
                                    {playlist.title}
                                  </p>
                                  <p className="truncate text-xs text-zinc-400">
                                    {playlist.trackCount} tracks
                                  </p>
                                </div>
                              </button>

                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  aria-label={`Rename ${playlist.title}`}
                                  onClick={() => {
                                    setRenamingPlaylistId(playlist.id);
                                    setRenameValue(playlist.title);
                                  }}
                                  className="flex min-h-[44px] min-w-[40px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                                >
                                  <Pencil className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Delete ${playlist.title}`}
                                  onClick={() => void deletePlaylist(playlist.id)}
                                  className="flex min-h-[44px] min-w-[40px] items-center justify-center rounded-lg text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Offline Playlists */}
              {filteredOfflinePlaylists.length > 0 && (
                <div className="space-y-3">
                  <h2 className="text-base font-semibold text-zinc-100">
                    Offline Playlists
                  </h2>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {filteredOfflinePlaylists.map((entry) => (
                      <button
                        key={`${entry.playlist.pluginId}:${entry.playlist.id}`}
                        type="button"
                        onClick={() => {
                          resetDetailFilters();
                          setSelectedOfflinePlaylist(entry);
                        }}
                        className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-500/20 bg-zinc-900/60 p-3 text-left transition hover:border-emerald-500/40"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-zinc-800">
                            {entry.playlist.artworkUrl ? (
                              <img
                                src={entry.playlist.artworkUrl}
                                alt={entry.playlist.title}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <ListMusic className="h-5 w-5 text-emerald-400" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-zinc-100">
                              {entry.playlist.title}
                            </p>
                            <p className="truncate text-xs text-zinc-400">
                              {entry.tracks.length} tracks
                            </p>
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
                          <WifiOff className="h-3 w-3" />
                          Offline
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* DOWNLOADS */}
      {activeTab === 'downloads' && (
        <section className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-zinc-900/70 p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                <HardDrive className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-semibold text-zinc-100">
                  {formatBytes(storageStats.totalBytes)} used
                </p>
                <p className="text-xs text-zinc-400">
                  {storageStats.downloadedTracks} downloaded ·{' '}
                  {storageStats.cachedTracks} cached
                </p>
              </div>
            </div>

            {visibleDownloads.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {activeDownloadCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      void pauseAllDownloads();
                      showToast('Paused all active downloads');
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/25"
                  >
                    <Pause className="h-3.5 w-3.5" />
                    <span>Pause All ({activeDownloadCount})</span>
                  </button>
                )}
                {(pausedDownloadCount > 0 || failedDownloads.length > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      void resumeAllDownloads();
                      showToast('Started all pending downloads');
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/20 px-3.5 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/30"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>
                      Start All ({pausedDownloadCount + failedDownloads.length})
                    </span>
                  </button>
                )}
                {confirmClearAll ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        void clearAllDownloads();
                        setConfirmClearAll(false);
                      }}
                      className="min-h-[40px] rounded-xl bg-red-500 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-red-400"
                    >
                      Confirm Clear All
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearAll(false)}
                      className="min-h-[40px] rounded-xl border border-white/10 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(true)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-1.5 text-xs font-medium text-red-300 transition hover:bg-red-500/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Clear All</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {visibleDownloads.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                {DOWNLOAD_FILTER_CHIPS.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setDownloadStatusFilter(chip.id)}
                    className={`min-h-[34px] rounded-full px-3 py-1 text-xs font-medium transition ${
                      downloadStatusFilter === chip.id
                        ? 'bg-emerald-500 text-zinc-950'
                        : 'border border-white/10 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
              <FilterSortBar
                query={downloadFilter}
                onQueryChange={setDownloadFilter}
                placeholder="Filter downloads..."
                sort={downloadSort}
                onSortChange={setDownloadSort}
                sortOptions={DOWNLOAD_SORT_OPTIONS}
              />
            </div>
          )}

          {visibleDownloads.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-12 text-center">
              <Download className="mx-auto mb-2 h-7 w-7 text-zinc-600" />
              <p className="text-sm font-medium text-zinc-300">
                No offline downloads
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                Download tracks or playlists to listen without an internet
                connection.
              </p>
            </div>
          ) : filteredDownloads.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
              No downloads match the current filter.
            </p>
          ) : (
            <div className="space-y-2.5">
              {filteredDownloads.map((item) => {
                const isActive =
                  item.status === 'queued' || item.status === 'downloading';
                const isPaused = item.status === 'paused';
                const isFailed =
                  item.status === 'failed' || item.status === 'cancelled';
                const isCompleted = item.status === 'completed';
                const percent =
                  item.bytesTotal > 0
                    ? Math.min(
                        100,
                        Math.round(
                          (item.bytesDownloaded / item.bytesTotal) * 100,
                        ),
                      )
                    : 0;

                return (
                  <div
                    key={`${item.track.pluginId}:${item.track.id}`}
                    className="space-y-2 rounded-2xl border border-white/10 bg-zinc-900/60 p-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => void play(item.track)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate text-sm font-medium text-zinc-100">
                          {item.track.title}
                        </p>
                        <p className="truncate text-xs text-zinc-400">
                          {item.track.artists.join(', ')} ·{' '}
                          {item.bytesTotal > 0
                            ? formatBytes(item.bytesTotal)
                            : item.status}
                        </p>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium capitalize ${
                            isCompleted
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : isPaused
                                ? 'bg-amber-500/15 text-amber-300'
                                : isFailed
                                  ? 'bg-red-500/15 text-red-300'
                                  : 'bg-sky-500/15 text-sky-300'
                          }`}
                        >
                          {item.status}
                        </span>

                        {isActive && (
                          <button
                            type="button"
                            aria-label={`Cancel ${item.track.title}`}
                            onClick={() =>
                              void cancelDownload(
                                item.track.pluginId,
                                item.track.id,
                              )
                            }
                            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        )}

                        {isPaused && (
                          <button
                            type="button"
                            aria-label={`Resume ${item.track.title}`}
                            onClick={() => void downloadTrack(item.track)}
                            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-amber-300 hover:bg-zinc-800 hover:text-emerald-300"
                          >
                            <Play className="h-4 w-4 fill-current" />
                          </button>
                        )}

                        {isFailed && (
                          <button
                            type="button"
                            aria-label={`Retry ${item.track.title}`}
                            onClick={() => void downloadTrack(item.track)}
                            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-emerald-300"
                          >
                            <RefreshCw className="h-4 w-4" />
                          </button>
                        )}

                        {!isActive && (
                          <button
                            type="button"
                            aria-label={`Delete ${item.track.title}`}
                            onClick={() => {
                              const cancelUndo = deleteDownloadWithUndo(
                                item.track.pluginId,
                                item.track.id,
                              );
                              showToast(`Deleted "${item.track.title}"`, {
                                actionLabel: 'Undo',
                                onAction: cancelUndo,
                              });
                            }}
                            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    {(isActive || (isPaused && item.bytesTotal > 0)) && (
                      <div className="space-y-1">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                          <div
                            className={`h-full rounded-full transition-all ${
                              isPaused ? 'bg-amber-400' : 'bg-emerald-500'
                            }`}
                            style={{ width: `${percent}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-zinc-400">
                          <span className="inline-flex items-center gap-1">
                            {isActive ? (
                              <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
                            ) : (
                              <Pause className="h-3 w-3 text-amber-400" />
                            )}
                            <span>{percent}%</span>
                          </span>
                          <span>
                            {formatBytes(item.bytesDownloaded)} /{' '}
                            {formatBytes(item.bytesTotal)}
                          </span>
                        </div>
                      </div>
                    )}

                    {item.error && (
                      <p className="text-xs text-red-300">{item.error}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {offlinePlaylists.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-base font-semibold text-zinc-100">
                Offline Playlists
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {offlinePlaylists.map((entry) => (
                  <button
                    key={`${entry.playlist.pluginId}:${entry.playlist.id}`}
                    type="button"
                    onClick={() => {
                      setActiveTab('playlists');
                      setSelectedOfflinePlaylist(entry);
                    }}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-zinc-900/60 p-3 text-left transition hover:border-emerald-500/40"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-zinc-100">
                        {entry.playlist.title}
                      </p>
                      <p className="text-xs text-zinc-400">
                        {entry.tracks.length} tracks
                      </p>
                    </div>
                    <WifiOff className="h-4 w-4 shrink-0 text-emerald-400" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* HISTORY */}
      {activeTab === 'history' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm text-zinc-300">
              <Clock className="h-4 w-4 text-zinc-400" />
              <span>
                {filteredHistoryTracks.length === history.length
                  ? `${history.length} recently played`
                  : `${filteredHistoryTracks.length} of ${history.length} played`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={filteredHistoryTracks.length === 0}
                onClick={() => handleShufflePlay(filteredHistoryTracks)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
              >
                <Shuffle className="h-3.5 w-3.5 text-emerald-400" />
                <span>Shuffle</span>
              </button>
              <button
                type="button"
                disabled={filteredHistoryTracks.length === 0}
                onClick={() =>
                  void play(filteredHistoryTracks[0], filteredHistoryTracks)
                }
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Play All</span>
              </button>
            </div>
          </div>

          {history.length > 0 && (
            <FilterSortBar
              query={historyFilter}
              onQueryChange={setHistoryFilter}
              placeholder="Filter history..."
              sort={historySort}
              onSortChange={setHistorySort}
              sortOptions={TRACK_SORT_OPTIONS}
            />
          )}

          {history.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-12 text-center">
              <Clock className="mx-auto mb-2 h-7 w-7 text-zinc-600" />
              <p className="text-sm font-medium text-zinc-300">
                Playback history is empty
              </p>
            </div>
          ) : filteredHistoryTracks.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
              No history entries match &ldquo;{historyFilter}&rdquo;.
            </p>
          ) : (
            <div className="rounded-2xl border border-white/10 bg-zinc-900/40 p-1.5 sm:p-2">
              {filteredHistoryTracks.map((track, idx) => (
                <TrackRow
                  key={`${track.pluginId}:${track.id}:${idx}`}
                  track={track}
                  queue={filteredHistoryTracks}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* SAVED */}
      {activeTab === 'saved' && (
        <section className="space-y-6">
          {(savedAlbums.length > 0 || savedArtists.length > 0) && (
            <FilterSortBar
              query={savedFilter}
              onQueryChange={setSavedFilter}
              placeholder="Filter saved albums & artists..."
              sort={savedSort}
              onSortChange={setSavedSort}
              sortOptions={SAVED_SORT_OPTIONS}
            />
          )}

          <div className="space-y-3">
            <h2 className="text-base font-semibold text-zinc-100">
              Saved Albums
            </h2>
            {savedAlbums.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
                No saved albums yet.
              </p>
            ) : filteredSavedAlbums.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-6 text-center text-xs text-zinc-400">
                No saved albums match &ldquo;{savedFilter}&rdquo;.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {filteredSavedAlbums.map((album) => (
                  <button
                    key={`${album.pluginId}:${album.id}`}
                    type="button"
                    onClick={() => openAlbum(album.pluginId, album.id, album)}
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
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3">
            <h2 className="text-base font-semibold text-zinc-100">
              Saved Artists
            </h2>
            {savedArtists.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
                No saved artists yet.
              </p>
            ) : filteredSavedArtists.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-4 py-6 text-center text-xs text-zinc-400">
                No saved artists match &ldquo;{savedFilter}&rdquo;.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {filteredSavedArtists.map((artist) => (
                  <button
                    key={`${artist.pluginId}:${artist.id}`}
                    type="button"
                    onClick={() => openArtist(artist.pluginId, artist.id, artist)}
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
                    <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-emerald-400">
                      <Bookmark className="h-3 w-3 fill-current" />
                      Saved
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Merge YouTube Playlists into Local Playlist Modal */}
      {mergeSources && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Merge into local playlist"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-xs md:items-center md:p-4"
          onClick={() => {
            if (!mergeInFlight) {
              setMergeSources(null);
            }
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="pb-safe flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-zinc-950 shadow-2xl md:max-w-md md:rounded-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3.5">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Merge into Local Playlist
                </h3>
                <p className="truncate text-xs text-zinc-400">
                  {mergeSources.length === 1
                    ? `Source: ${mergeSources[0].playlist.title}`
                    : `${mergeSources.length} YouTube playlists selected`}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close merge dialog"
                disabled={mergeInFlight}
                onClick={() => setMergeSources(null)}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto p-4">
              <form
                onSubmit={(e) => void handleCreateAndMerge(e)}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={mergeNewTitle}
                  onChange={(e) => setMergeNewTitle(e.target.value)}
                  placeholder="Create new local playlist & merge..."
                  disabled={mergeInFlight}
                  className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-white/10 bg-zinc-900 px-3.5 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-emerald-500/60"
                />
                <button
                  type="submit"
                  disabled={!mergeNewTitle.trim() || mergeInFlight}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
                >
                  {mergeInFlight ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  <span>Create &amp; Merge</span>
                </button>
              </form>

              <div className="space-y-2">
                <p className="text-xs font-medium text-zinc-400">
                  Or pick an existing local playlist (duplicates skipped):
                </p>
                {userPlaylists.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-white/10 bg-zinc-900/40 px-3 py-5 text-center text-xs text-zinc-500">
                    No local playlists yet — create one above.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {userPlaylists.map((target) => (
                      <button
                        key={target.id}
                        type="button"
                        disabled={mergeInFlight}
                        onClick={() => void handleMergeIntoTarget(target)}
                        className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-zinc-900/60 px-3.5 py-2 text-left transition hover:border-emerald-500/40 hover:bg-zinc-900 disabled:opacity-45"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-zinc-100">
                            {target.title}
                          </p>
                          <p className="text-xs text-zinc-400">
                            {target.trackCount} tracks
                          </p>
                        </div>
                        {mergeInFlight ? (
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-emerald-400" />
                        ) : (
                          <GitMerge className="h-4 w-4 shrink-0 text-sky-400" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      </div>
    </PullToRefresh>
  );
}
