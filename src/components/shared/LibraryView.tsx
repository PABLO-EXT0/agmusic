import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bookmark,
  BookmarkPlus,
  Check,
  Clock,
  Disc,
  Download,
  FileSpreadsheet,
  FolderPlus,
  GitMerge,
  HardDrive,
  Heart,
  Link2,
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
  Upload,
  User,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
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
  LibrarySortOption,
  OfflinePlaylist,
  Playlist,
  Track,
  UserPlaylist,
} from '../../types';
import { triggerHaptic } from '../../utils/haptics';
import { isLosslessOrHighQuality } from './format';
import { SelectTracksButton } from './BulkSelectionBar';
import { ListeningStatsView } from './ListeningStatsView';
import { PullToRefresh } from './PullToRefresh';
import { TrackRow } from './TrackRow';

type LibraryTab =
  | 'liked'
  | 'playlists'
  | 'downloads'
  | 'history'
  | 'saved'
  | 'stats';
type TrackQualityFilter = 'all' | 'downloaded' | 'lossless' | 'local';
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
  { id: 'stats', label: 'Stats & Wrapped' },
];

const TRACK_FILTER_CHIPS: { id: TrackQualityFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'downloaded', label: 'Downloaded' },
  { id: 'lossless', label: 'Lossless / High' },
  { id: 'local', label: 'Local' },
];

const LIBRARY_SORT_OPTIONS: { value: LibrarySortOption; label: string }[] = [
  { value: 'recent', label: 'Recently added' },
  { value: 'title', label: 'Title A–Z' },
  { value: 'artist', label: 'Artist A–Z' },
  { value: 'duration', label: 'Duration' },
  { value: 'custom', label: 'Custom order' },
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
  sort: LibrarySortOption,
  isTrackHidden: (track: Track) => boolean,
  qualityFilter: TrackQualityFilter,
  downloadsByKey: Record<string, DownloadItem>,
): { track: Track; originalIndex: number }[] {
  const q = query.trim().toLowerCase();
  const indexed = tracks
    .map((track, originalIndex) => ({
      track,
      originalIndex,
    }))
    .filter(({ track }) => !isTrackHidden(track));

  const byQuality = indexed.filter(({ track }) => {
    if (qualityFilter === 'all') {
      return true;
    }
    if (qualityFilter === 'local') {
      return track.pluginId === 'local';
    }
    const dl = downloadsByKey[mediaKey(track.pluginId, track.id)];
    const completed = dl?.status === 'completed';
    if (qualityFilter === 'downloaded') {
      return completed;
    }
    return completed && isLosslessOrHighQuality(dl?.mimeType, dl?.bitrate);
  });

  const filtered = q
    ? byQuality.filter(
        ({ track }) =>
          track.title.toLowerCase().includes(q) ||
          track.artists.some((a) => a.toLowerCase().includes(q)) ||
          (track.album?.toLowerCase().includes(q) ?? false),
      )
    : byQuality;

  if (sort === 'recent' || sort === 'custom') {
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

function TrackFilterChips({
  value,
  onChange,
}: {
  value: TrackQualityFilter;
  onChange: (next: TrackQualityFilter) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Track filters">
      {TRACK_FILTER_CHIPS.map((chip) => {
        const active = value === chip.id;
        return (
          <button
            key={chip.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(chip.id)}
            className={`min-h-[32px] rounded-[8px] border px-3 py-1 text-xs font-medium transition-colors ${
              active
                ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]'
            }`}
          >
            {chip.label}
          </button>
        );
      })}
    </div>
  );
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
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6D685E]"
          strokeWidth={1.5}
        />
        <input
          type="search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={placeholder}
          className="min-h-[40px] w-full rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] py-1.5 pl-9 pr-9 text-xs text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear filter"
            onClick={() => onQueryChange('')}
            className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-[6px] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.5} />
          </button>
        )}
      </div>

      <select
        aria-label="Sort items"
        value={sort}
        onChange={(e) => onSortChange(e.target.value as S)}
        className="min-h-[40px] rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-1.5 text-xs font-medium text-[#F4F1EA] outline-none focus:border-[rgba(212,175,106,0.5)]"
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
  const importPlaylistFromUrl = useLibraryStore((s) => s.importPlaylistFromUrl);
  const exportPlaylistCsv = useLibraryStore((s) => s.exportPlaylistCsv);
  const importPlaylistCsv = useLibraryStore((s) => s.importPlaylistCsv);
  const reorderPlaylistTracks = useLibraryStore((s) => s.reorderPlaylistTracks);
  const loadLibrary = useLibraryStore((s) => s.loadLibrary);

  const downloads = useDownloadStore((s) => s.downloads);
  const downloadsByKey = useDownloadStore((s) => s.downloadsByKey);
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

  const inTauri = isTauriRuntime();
  const hasYtmusicCookie = useSettingsStore((s) => s.hasYtmusicCookie);
  const settingsBusy = useSettingsStore((s) => s.busy);
  const offlineMode = useSettingsStore((s) => s.offlineMode);
  const setOfflineMode = useSettingsStore((s) => s.setOfflineMode);
  const signInYtmusic = useSettingsStore((s) => s.signInYtmusic);
  const librarySort = useSettingsStore((s) => s.librarySort);
  const setLibrarySort = useSettingsStore((s) => s.setLibrarySort);
  const isTrackHidden = useSettingsStore((s) => s.isTrackHidden);
  const showToast = useToastStore((s) => s.showToast);

  const play = usePlayerStore((s) => s.play);
  const enqueueMany = usePlayerStore((s) => s.enqueueMany);
  const playNextMany = usePlayerStore((s) => s.playNextMany);
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const openArtist = useNavigationStore((s) => s.openArtist);

  const [activeTab, setActiveTab] = useState<LibraryTab>('liked');
  const [newPlaylistTitle, setNewPlaylistTitle] = useState('');
  const [newPlaylistDesc, setNewPlaylistDesc] = useState('');
  const [ytPlaylistUrlInput, setYtPlaylistUrlInput] = useState('');
  const [importingUrl, setImportingUrl] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);
  const [csvTitleInput, setCsvTitleInput] = useState('');
  const [csvTextInput, setCsvTextInput] = useState('');
  const [importingCsv, setImportingCsv] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [reorderingTrack, setReorderingTrack] = useState(false);
  const csvFileInputRef = useRef<HTMLInputElement | null>(null);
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
  const [likedQualityFilter, setLikedQualityFilter] =
    useState<TrackQualityFilter>('all');
  const [playlistFilter, setPlaylistFilter] = useState('');
  const [playlistSort, setPlaylistSort] = useState<PlaylistSortMode>('recent');
  const [detailTrackFilter, setDetailTrackFilter] = useState('');
  const [detailQualityFilter, setDetailQualityFilter] =
    useState<TrackQualityFilter>('all');
  const [downloadFilter, setDownloadFilter] = useState('');
  const [downloadSort, setDownloadSort] = useState<DownloadSortMode>('recent');
  const [downloadStatusFilter, setDownloadStatusFilter] =
    useState<DownloadStatusFilter>('all');
  const [historyFilter, setHistoryFilter] = useState('');
  const [historyQualityFilter, setHistoryQualityFilter] =
    useState<TrackQualityFilter>('all');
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

  const handleImportFromUrl = async (event: React.FormEvent) => {
    event.preventDefault();
    const url = ytPlaylistUrlInput.trim();
    if (!url || importingUrl) {
      return;
    }
    setImportingUrl(true);
    setPlaylistNotice(null);
    try {
      const created = await importPlaylistFromUrl(url);
      if (created) {
        setYtPlaylistUrlInput('');
        const msg = `Imported "${created.title}" (${created.trackCount} tracks) from link`;
        setPlaylistNotice(msg);
        showToast(msg);
      }
    } finally {
      setImportingUrl(false);
    }
  };

  const handleExportCsv = async (playlist: UserPlaylist) => {
    if (exportingCsv) {
      return;
    }
    setExportingCsv(true);
    try {
      const csv = await exportPlaylistCsv(playlist.id);
      if (!csv) {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(csv).catch(() => {});
      }
      try {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        const safeName = playlist.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'playlist';
        anchor.download = `${safeName}.csv`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
      } catch {
        // Ignore blob download issues in restricted WebViews; clipboard copy already ran.
      }
      showToast(`Exported "${playlist.title}" as CSV`);
    } finally {
      setExportingCsv(false);
    }
  };

  const handleImportCsvSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const title = csvTitleInput.trim();
    const csv = csvTextInput.trim();
    if (!title || !csv || importingCsv) {
      return;
    }
    setImportingCsv(true);
    try {
      const result = await importPlaylistCsv(title, csv);
      if (result) {
        setCsvTitleInput('');
        setCsvTextInput('');
        setCsvImportOpen(false);
        const msg = `Imported ${result.addedCount} track${result.addedCount === 1 ? '' : 's'} into "${result.playlist.title}"`;
        setPlaylistNotice(msg);
        showToast(msg);
      }
    } finally {
      setImportingCsv(false);
    }
  };

  const handleCsvFileSelect = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    const text = await file.text();
    setCsvTextInput(text);
    if (!csvTitleInput.trim()) {
      setCsvTitleInput(file.name.replace(/\.csv$/i, ''));
    }
  };

  const handleReorderUserTrack = async (
    playlistId: string,
    fromIndex: number,
    toIndex: number,
  ) => {
    if (reorderingTrack) {
      return;
    }
    setReorderingTrack(true);
    try {
      const ok = await reorderPlaylistTracks(playlistId, fromIndex, toIndex);
      if (ok) {
        await queryClient.invalidateQueries({
          queryKey: ['userPlaylistTracks', playlistId],
        });
      }
    } finally {
      setReorderingTrack(false);
    }
  };

  const resetDetailFilters = () => {
    setDetailTrackFilter('');
    setDetailQualityFilter('all');
  };

  const activeUserPlaylistTracks = userPlaylistTracksQuery.data ?? [];
  const remotePlaylists = remotePlaylistsQuery.data ?? [];
  const activeRemoteTracks = remotePlaylistTracksQuery.data ?? [];
  const visibleDownloads = useMemo(
    () =>
      downloads.filter(
        (d) =>
          !pendingDeleteKeys[mediaKey(d.track.pluginId, d.track.id)] &&
          !isTrackHidden(d.track),
      ),
    [downloads, pendingDeleteKeys, isTrackHidden],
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
    () =>
      filterAndSortIndexedTracks(
        likedTracks,
        likedFilter,
        librarySort,
        isTrackHidden,
        likedQualityFilter,
        downloadsByKey,
      ),
    [
      likedTracks,
      likedFilter,
      librarySort,
      isTrackHidden,
      likedQualityFilter,
      downloadsByKey,
    ],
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
        librarySort,
        isTrackHidden,
        detailQualityFilter,
        downloadsByKey,
      ),
    [
      activeUserPlaylistTracks,
      detailTrackFilter,
      librarySort,
      isTrackHidden,
      detailQualityFilter,
      downloadsByKey,
    ],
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
        librarySort,
        isTrackHidden,
        detailQualityFilter,
        downloadsByKey,
      ).map((e) => e.track),
    [
      selectedOfflinePlaylist,
      detailTrackFilter,
      librarySort,
      isTrackHidden,
      detailQualityFilter,
      downloadsByKey,
    ],
  );

  const filteredRemotePlaylistTracks = useMemo(
    () =>
      filterAndSortIndexedTracks(
        activeRemoteTracks,
        detailTrackFilter,
        librarySort,
        isTrackHidden,
        detailQualityFilter,
        downloadsByKey,
      ).map((e) => e.track),
    [
      activeRemoteTracks,
      detailTrackFilter,
      librarySort,
      isTrackHidden,
      detailQualityFilter,
      downloadsByKey,
    ],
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
      filterAndSortIndexedTracks(
        history,
        historyFilter,
        librarySort,
        isTrackHidden,
        historyQualityFilter,
        downloadsByKey,
      ).map((e) => e.track),
    [
      history,
      historyFilter,
      librarySort,
      isTrackHidden,
      historyQualityFilter,
      downloadsByKey,
    ],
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
    const ok = await signInYtmusic();
    if (ok) {
      void queryClient.invalidateQueries({
        queryKey: ['ytmusicUserPlaylists'],
      });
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
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(244,241,234,0.08)] pb-4">
            <h1 className="text-2xl font-semibold tracking-tight text-[#F4F1EA]">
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
                    ? 'Offline-only mode enabled'
                    : 'Offline-only mode disabled',
                );
              }}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] border px-3 py-1 text-xs font-medium transition-colors ${
                offlineMode
                  ? 'border-[rgba(212,163,89,0.45)] bg-[rgba(212,163,89,0.14)] text-[#D4A359]'
                  : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]'
              }`}
            >
              {offlineMode ? (
                <WifiOff className="h-3.5 w-3.5 text-[#D4A359]" strokeWidth={1.5} />
              ) : (
                <Wifi className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
              )}
              <span>{offlineMode ? 'Offline only: On' : 'Offline mode'}</span>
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
                className={`min-h-[36px] rounded-[8px] border px-3.5 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === tab.id
                    ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                    : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]'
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
              <div className="flex items-center gap-2 text-sm tabular-nums text-[#A09A8E]">
                <Heart className="h-4 w-4 fill-[#D4AF6A] text-[#D4AF6A]" strokeWidth={1.5} />
                <span>
                  {filteredLikedTracks.length === likedTracks.length
                    ? `${likedTracks.length} liked tracks`
                    : `${filteredLikedTracks.length} of ${likedTracks.length} liked`}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <SelectTracksButton tracks={filteredLikedTracks} />
                <button
                  type="button"
                  disabled={filteredLikedTracks.length === 0}
                  onClick={() => handleShufflePlay(filteredLikedTracks)}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                >
                  <Shuffle className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
                  <span>Shuffle</span>
                </button>
                <button
                  type="button"
                  disabled={filteredLikedTracks.length === 0}
                  onClick={() =>
                    void play(filteredLikedTracks[0], filteredLikedTracks)
                  }
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] bg-[#F4F1EA] px-4 py-2 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
                >
                  <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                  <span>Play all</span>
                </button>
              </div>
            </div>

            {likedTracks.length > 0 && (
              <div className="space-y-2.5">
                <TrackFilterChips
                  value={likedQualityFilter}
                  onChange={setLikedQualityFilter}
                />
                <FilterSortBar
                  query={likedFilter}
                  onQueryChange={setLikedFilter}
                  placeholder="Filter liked songs"
                  sort={librarySort}
                  onSortChange={(next) => void setLibrarySort(next)}
                  sortOptions={LIBRARY_SORT_OPTIONS}
                />
              </div>
            )}

            {likedTracks.length === 0 ? (
              <div className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-12 text-center">
                <Heart className="mx-auto mb-2 h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
                <p className="text-sm font-medium text-[#F4F1EA]">
                  No liked tracks yet
                </p>
                <p className="mt-1 text-xs text-[#6D685E]">
                  Tap the heart icon on any track to save it here
                </p>
              </div>
            ) : filteredLikedTracks.length === 0 ? (
              <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                No liked songs match &ldquo;{likedFilter}&rdquo;
              </p>
            ) : (
              <div className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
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
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] hover:bg-[#1C1B18]"
                >
                  <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
                  <span>All playlists</span>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <SelectTracksButton tracks={filteredUserPlaylistTracks} />
                  <button
                    type="button"
                    disabled={activeUserPlaylistTracks.length === 0 || exportingCsv}
                    onClick={() => void handleExportCsv(selectedUserPlaylist)}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <FileSpreadsheet className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
                    <span>Export CSV</span>
                  </button>
                  <button
                    type="button"
                    disabled={activeUserPlaylistTracks.length < 2}
                    onClick={() =>
                      void handleDeduplicatePlaylist(selectedUserPlaylist.id)
                    }
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <ListChecks className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
                    <span>Clean duplicates</span>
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
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-4 py-2 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[#24221E] disabled:opacity-40"
                  >
                    <Download className="h-4 w-4" strokeWidth={1.5} />
                    <span>Download playlist</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredUserPlaylistTracks.length === 0}
                    onClick={async () => {
                      try {
                        await enqueueMany(filteredUserPlaylistTracks);
                        showToast(`Added to queue: ${filteredUserPlaylistTracks.length} track${filteredUserPlaylistTracks.length === 1 ? '' : 's'}`);
                      } catch (error) {
                        showToast(toErrorMessage(error));
                      }
                    }}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <span>Add to queue</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredUserPlaylistTracks.length === 0}
                    onClick={async () => {
                      try {
                        await playNextMany(filteredUserPlaylistTracks);
                        showToast(`Playing next: ${filteredUserPlaylistTracks.length} track${filteredUserPlaylistTracks.length === 1 ? '' : 's'}`);
                      } catch (error) {
                        showToast(toErrorMessage(error));
                      }
                    }}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <span>Play next</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredUserPlaylistTracks.length === 0}
                    onClick={() =>
                      handleShufflePlay(filteredUserPlaylistTracks)
                    }
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <Shuffle className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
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
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] bg-[#F4F1EA] px-4 py-2 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                    <span>Play all</span>
                  </button>
                </div>
              </div>

              <div className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
                <h2 className="text-lg font-semibold text-[#F4F1EA]">
                  {selectedUserPlaylist.title}
                </h2>
                {selectedUserPlaylist.description && (
                  <p className="mt-1 text-xs text-[#A09A8E]">
                    {selectedUserPlaylist.description}
                  </p>
                )}
                <p className="mt-1 text-xs tabular-nums text-[#6D685E]">
                  {activeUserPlaylistTracks.length} tracks
                </p>
              </div>

              {activeUserPlaylistTracks.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <TrackFilterChips
                      value={detailQualityFilter}
                      onChange={setDetailQualityFilter}
                    />
                    {activeUserPlaylistTracks.length > 1 && librarySort !== 'custom' && (
                      <button
                        type="button"
                        onClick={() => void setLibrarySort('custom')}
                        className="min-h-[32px] rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 py-1 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[#1C1B18]"
                      >
                        Custom reorder
                      </button>
                    )}
                  </div>
                  <FilterSortBar
                    query={detailTrackFilter}
                    onQueryChange={setDetailTrackFilter}
                    placeholder="Search inside playlist"
                    sort={librarySort}
                    onSortChange={(next) => void setLibrarySort(next)}
                    sortOptions={LIBRARY_SORT_OPTIONS}
                  />
                </div>
              )}

              {userPlaylistTracksQuery.isLoading ? (
                <p className="text-sm text-[#A09A8E]">Loading tracks</p>
              ) : activeUserPlaylistTracks.length === 0 ? (
                <p className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                  This playlist is empty. Use the track menu to add tracks.
                </p>
              ) : filteredUserPlaylistEntries.length === 0 ? (
                <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                  No tracks match the active filter
                </p>
              ) : (
                <div className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
                  {filteredUserPlaylistEntries.map(
                    ({ track, originalIndex }, displayIdx) => {
                      const canReorder =
                        librarySort === 'custom' &&
                        !detailTrackFilter.trim() &&
                        detailQualityFilter === 'all' &&
                        !reorderingTrack;
                      return (
                        <TrackRow
                          key={`${track.pluginId}:${track.id}:${originalIndex}`}
                          track={track}
                          queue={filteredUserPlaylistTracks}
                          index={displayIdx}
                          onMoveUp={
                            canReorder
                              ? () =>
                                  void handleReorderUserTrack(
                                    selectedUserPlaylist.id,
                                    originalIndex,
                                    originalIndex - 1,
                                  )
                              : undefined
                          }
                          onMoveDown={
                            canReorder
                              ? () =>
                                  void handleReorderUserTrack(
                                    selectedUserPlaylist.id,
                                    originalIndex,
                                    originalIndex + 1,
                                  )
                              : undefined
                          }
                          disableMoveUp={originalIndex === 0}
                          disableMoveDown={
                            originalIndex === activeUserPlaylistTracks.length - 1
                          }
                          onRemove={() =>
                            void handleRemovePlaylistTrack(
                              selectedUserPlaylist.id,
                              originalIndex,
                              track,
                            )
                          }
                        />
                      );
                    },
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
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] hover:bg-[#1C1B18]"
                >
                  <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
                  <span>All playlists</span>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <SelectTracksButton tracks={filteredOfflinePlaylistTracks} />
                  <button
                    type="button"
                    disabled={filteredOfflinePlaylistTracks.length === 0}
                    onClick={async () => {
                      try {
                        await enqueueMany(filteredOfflinePlaylistTracks);
                        showToast(`Added to queue: ${filteredOfflinePlaylistTracks.length} track${filteredOfflinePlaylistTracks.length === 1 ? '' : 's'}`);
                      } catch (error) {
                        showToast(toErrorMessage(error));
                      }
                    }}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <span>Add to queue</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredOfflinePlaylistTracks.length === 0}
                    onClick={async () => {
                      try {
                        await playNextMany(filteredOfflinePlaylistTracks);
                        showToast(`Playing next: ${filteredOfflinePlaylistTracks.length} track${filteredOfflinePlaylistTracks.length === 1 ? '' : 's'}`);
                      } catch (error) {
                        showToast(toErrorMessage(error));
                      }
                    }}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <span>Play next</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredOfflinePlaylistTracks.length === 0}
                    onClick={() =>
                      handleShufflePlay(filteredOfflinePlaylistTracks)
                    }
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <Shuffle className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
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
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] bg-[#F4F1EA] px-4 py-2 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                    <span>Play offline</span>
                  </button>
                </div>
              </div>

              <div className="rounded-[12px] border border-[rgba(212,175,106,0.28)] bg-[#131210] p-4">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-2 py-0.5 text-[11px] font-medium text-[#D4AF6A]">
                    <WifiOff className="h-3 w-3" strokeWidth={1.5} />
                    Offline playlist
                  </span>
                </div>
                <h2 className="mt-2 text-lg font-semibold text-[#F4F1EA]">
                  {selectedOfflinePlaylist.playlist.title}
                </h2>
                <p className="text-xs tabular-nums text-[#A09A8E]">
                  {selectedOfflinePlaylist.tracks.length} tracks
                </p>
              </div>

              {selectedOfflinePlaylist.tracks.length > 0 && (
                <div className="space-y-2.5">
                  <TrackFilterChips
                    value={detailQualityFilter}
                    onChange={setDetailQualityFilter}
                  />
                  <FilterSortBar
                    query={detailTrackFilter}
                    onQueryChange={setDetailTrackFilter}
                    placeholder="Search inside playlist"
                    sort={librarySort}
                    onSortChange={(next) => void setLibrarySort(next)}
                    sortOptions={LIBRARY_SORT_OPTIONS}
                  />
                </div>
              )}

              {filteredOfflinePlaylistTracks.length === 0 ? (
                <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                  No tracks match &ldquo;{detailTrackFilter}&rdquo;
                </p>
              ) : (
                <div className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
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
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] hover:bg-[#1C1B18]"
                >
                  <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
                  <span>All playlists</span>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <SelectTracksButton tracks={filteredRemotePlaylistTracks} />
                  <button
                    type="button"
                    disabled={savingRemote || activeRemoteTracks.length === 0}
                    onClick={() =>
                      void handleSaveRemoteLocal(
                        selectedRemotePlaylist,
                        activeRemoteTracks,
                      )
                    }
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <BookmarkPlus className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
                    <span>Save local</span>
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
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <GitMerge className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
                    <span>Merge into local</span>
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
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-4 py-2 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[#24221E] disabled:opacity-40"
                  >
                    <Download className="h-4 w-4" strokeWidth={1.5} />
                    <span>Download playlist</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredRemotePlaylistTracks.length === 0}
                    onClick={async () => {
                      try {
                        await enqueueMany(filteredRemotePlaylistTracks);
                        showToast(`Added to queue: ${filteredRemotePlaylistTracks.length} track${filteredRemotePlaylistTracks.length === 1 ? '' : 's'}`);
                      } catch (error) {
                        showToast(toErrorMessage(error));
                      }
                    }}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <span>Add to queue</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredRemotePlaylistTracks.length === 0}
                    onClick={async () => {
                      try {
                        await playNextMany(filteredRemotePlaylistTracks);
                        showToast(`Playing next: ${filteredRemotePlaylistTracks.length} track${filteredRemotePlaylistTracks.length === 1 ? '' : 's'}`);
                      } catch (error) {
                        showToast(toErrorMessage(error));
                      }
                    }}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <span>Play next</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredRemotePlaylistTracks.length === 0}
                    onClick={() =>
                      handleShufflePlay(filteredRemotePlaylistTracks)
                    }
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                  >
                    <Shuffle className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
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
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] bg-[#F4F1EA] px-4 py-2 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                    <span>Play all</span>
                  </button>
                </div>
              </div>

              <div className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
                    {selectedRemotePlaylist.artworkUrl ? (
                      <img
                        src={selectedRemotePlaylist.artworkUrl}
                        alt={selectedRemotePlaylist.title}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <ListMusic className="h-6 w-6 text-[#D4AF6A]" strokeWidth={1.5} />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h2 className="truncate text-lg font-semibold text-[#F4F1EA]">
                      {selectedRemotePlaylist.title}
                    </h2>
                    <p className="text-xs tabular-nums text-[#A09A8E]">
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
                <div className="space-y-2.5">
                  <TrackFilterChips
                    value={detailQualityFilter}
                    onChange={setDetailQualityFilter}
                  />
                  <FilterSortBar
                    query={detailTrackFilter}
                    onQueryChange={setDetailTrackFilter}
                    placeholder="Search inside playlist"
                    sort={librarySort}
                    onSortChange={(next) => void setLibrarySort(next)}
                    sortOptions={LIBRARY_SORT_OPTIONS}
                  />
                </div>
              )}

              {remotePlaylistTracksQuery.isLoading ? (
                <div className="flex items-center justify-center gap-2 rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-4 py-10 text-sm text-[#A09A8E]">
                  <Loader2 className="h-4 w-4 animate-spin text-[#D4AF6A]" strokeWidth={1.5} />
                  <span>Loading YouTube playlist tracks</span>
                </div>
              ) : remotePlaylistTracksQuery.isError ? (
                <div className="rounded-[10px] border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] p-4 text-xs text-[#D96B6B]">
                  {toErrorMessage(remotePlaylistTracksQuery.error)}
                </div>
              ) : activeRemoteTracks.length === 0 ? (
                <p className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                  No tracks found in this YouTube playlist
                </p>
              ) : filteredRemotePlaylistTracks.length === 0 ? (
                <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                  No tracks match &ldquo;{detailTrackFilter}&rdquo;
                </p>
              ) : (
                <div className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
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
                placeholder="Filter playlists"
                sort={playlistSort}
                onSortChange={setPlaylistSort}
                sortOptions={PLAYLIST_SORT_OPTIONS}
              />

              {playlistNotice && (
                <div className="flex items-center justify-between gap-3 rounded-[10px] border border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.1)] px-4 py-2.5 text-xs text-[#F4F1EA]">
                  <span>{playlistNotice}</span>
                  <button
                    type="button"
                    aria-label="Dismiss playlist notice"
                    onClick={() => setPlaylistNotice(null)}
                    className="rounded-[6px] p-1 text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                </div>
              )}

              {/* YouTube Music Playlists */}
              <div className="space-y-3 rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-[#F4F1EA]">
                      YouTube Music playlists
                    </h2>
                    <p className="text-xs text-[#A09A8E]">
                      Choose playlists from your YouTube account to download offline
                    </p>
                  </div>

                  {hasYtmusicCookie && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={remotePlaylistsQuery.isFetching}
                        onClick={() => void remotePlaylistsQuery.refetch()}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-1.5 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${
                            remotePlaylistsQuery.isFetching ? 'animate-spin' : ''
                          }`}
                          strokeWidth={1.5}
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
                            className="min-h-[38px] rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-1.5 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
                          >
                            {selectedRemoteList.length ===
                            remotePlaylists.length
                              ? 'Clear selection'
                              : 'Select all'}
                          </button>

                          <button
                            type="button"
                            disabled={
                              selectedRemoteList.length === 0 || savingRemote
                            }
                            onClick={() => void handleSaveSelectedPlaylists()}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-1.5 text-xs font-medium tabular-nums text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                          >
                            {savingRemote ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                            ) : (
                              <BookmarkPlus className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
                            )}
                            <span>
                              Save local ({selectedRemoteList.length})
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
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-1.5 text-xs font-medium tabular-nums text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
                          >
                            <GitMerge className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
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
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] bg-[#F4F1EA] px-3.5 py-1.5 text-xs font-semibold tabular-nums text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
                          >
                            {batchDownloading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                            ) : (
                              <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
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
                  <div className="flex flex-col items-start justify-between gap-3 rounded-[10px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] p-4 sm:flex-row sm:items-center">
                    <p className="text-xs text-[#A09A8E]">
                      Sign in with your YouTube / Google account to load personal playlists
                    </p>
                    <button
                      type="button"
                      disabled={settingsBusy}
                      onClick={() => void handleYoutubeSignIn()}
                      className="inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-[8px] bg-[#F4F1EA] px-4 py-2 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-45"
                    >
                      <LogIn className="h-4 w-4" strokeWidth={1.5} />
                      <span>Sign in to YouTube Music</span>
                    </button>
                  </div>
                ) : remotePlaylistsQuery.isLoading ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#A09A8E]">
                    <Loader2 className="h-4 w-4 animate-spin text-[#D4AF6A]" strokeWidth={1.5} />
                    <span>Fetching YouTube playlists</span>
                  </div>
                ) : remotePlaylistsQuery.isError ? (
                  <div className="rounded-[10px] border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] p-3 text-xs text-[#D96B6B]">
                    {toErrorMessage(remotePlaylistsQuery.error)}
                  </div>
                ) : remotePlaylists.length === 0 ? (
                  <p className="rounded-[10px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] px-4 py-6 text-center text-xs text-[#A09A8E]">
                    No playlists returned for this account
                  </p>
                ) : filteredRemotePlaylists.length === 0 ? (
                  <p className="rounded-[10px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] px-4 py-6 text-center text-xs text-[#A09A8E]">
                    No YouTube playlists match &ldquo;{playlistFilter}&rdquo;
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {filteredRemotePlaylists.map((playlist) => {
                      const key = `${playlist.pluginId}:${playlist.id}`;
                      const checked = Boolean(selectedRemoteIds[key]);
                      return (
                        <div
                          key={key}
                          className={`flex items-center justify-between gap-2 rounded-[10px] border p-2.5 transition-colors ${
                            checked
                              ? 'border-[rgba(212,175,106,0.45)] bg-[#1C1B18]'
                              : 'border-[rgba(244,241,234,0.08)] bg-[#0E0D0B]'
                          }`}
                        >
                          <button
                            type="button"
                            aria-label={`Select ${playlist.title}`}
                            aria-pressed={checked}
                            onClick={() => toggleRemoteSelection(playlist)}
                            className="flex min-h-[40px] min-w-[36px] shrink-0 items-center justify-center rounded-[6px]"
                          >
                            <span
                              className={`flex h-5 w-5 items-center justify-center rounded-[4px] border transition-colors ${
                                checked
                                  ? 'border-[#D4AF6A] bg-[#D4AF6A] text-[#0A0A09]'
                                  : 'border-[rgba(244,241,234,0.2)] bg-[#131210] text-transparent'
                              }`}
                            >
                              <Check className="h-3.5 w-3.5" strokeWidth={2.2} />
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
                            <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
                              {playlist.artworkUrl ? (
                                <img
                                  src={playlist.artworkUrl}
                                  alt={playlist.title}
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
                              className="flex min-h-[40px] min-w-[36px] items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#D4AF6A] disabled:opacity-40"
                            >
                              <BookmarkPlus className="h-4 w-4" strokeWidth={1.5} />
                            </button>
                            <button
                              type="button"
                              aria-label={`Merge ${playlist.title} into local playlist`}
                              onClick={() => setMergeSources([{ playlist }])}
                              className="flex min-h-[40px] min-w-[36px] items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                            >
                              <GitMerge className="h-4 w-4" strokeWidth={1.5} />
                            </button>
                            <button
                              type="button"
                              aria-label={`Download ${playlist.title}`}
                              onClick={() => {
                                void downloadPlaylist(playlist);
                                setActiveTab('downloads');
                              }}
                              className="flex min-h-[40px] min-w-[36px] items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#D4AF6A]"
                            >
                              <Download className="h-4 w-4" strokeWidth={1.5} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Import from YouTube Music link */}
              <form
                onSubmit={(e) => void handleImportFromUrl(e)}
                className="space-y-3 rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4"
              >
                <div>
                  <h2 className="text-sm font-semibold text-[#F4F1EA]">
                    Import from YouTube Music link
                  </h2>
                  <p className="text-xs text-[#A09A8E]">
                    Paste any public YouTube or YouTube Music playlist URL to save it locally
                  </p>
                </div>
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <input
                    type="url"
                    value={ytPlaylistUrlInput}
                    onChange={(e) => setYtPlaylistUrlInput(e.target.value)}
                    placeholder="https://music.youtube.com/playlist?list=..."
                    className="min-h-[42px] flex-1 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2 text-sm text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
                  />
                  <button
                    type="submit"
                    disabled={!inTauri || !ytPlaylistUrlInput.trim() || importingUrl}
                    className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-[8px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-4 py-2 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[#24221E] disabled:opacity-40"
                  >
                    {importingUrl ? (
                      <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                    ) : (
                      <Link2 className="h-4 w-4" strokeWidth={1.5} />
                    )}
                    <span>{importingUrl ? 'Importing' : 'Import link'}</span>
                  </button>
                </div>
              </form>

              {/* Create playlist form */}
              <form
                onSubmit={(e) => void handleCreatePlaylist(e)}
                className="space-y-3 rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4"
              >
                <h2 className="text-sm font-semibold text-[#F4F1EA]">
                  Create local playlist
                </h2>
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <input
                    type="text"
                    value={newPlaylistTitle}
                    onChange={(e) => setNewPlaylistTitle(e.target.value)}
                    placeholder="Playlist title"
                    className="min-h-[42px] flex-1 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2 text-sm text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
                  />
                  <input
                    type="text"
                    value={newPlaylistDesc}
                    onChange={(e) => setNewPlaylistDesc(e.target.value)}
                    placeholder="Description (optional)"
                    className="min-h-[42px] flex-1 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2 text-sm text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
                  />
                  <button
                    type="submit"
                    disabled={!newPlaylistTitle.trim()}
                    className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-[8px] bg-[#F4F1EA] px-4 py-2 text-sm font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
                  >
                    <Plus className="h-4 w-4" strokeWidth={1.5} />
                    <span>New playlist</span>
                  </button>
                </div>
              </form>

              {/* Local user playlists */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-[#F4F1EA]">
                    Your playlists
                  </h2>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCsvImportOpen((prev) => !prev)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-1.5 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
                      <span>{csvImportOpen ? 'Close CSV import' : 'Import CSV'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={!inTauri || importingFolder}
                      onClick={() => void handleImportLocalFolder()}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-3.5 py-1.5 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[#24221E] disabled:opacity-45"
                    >
                      {importingFolder ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                      ) : (
                        <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.5} />
                      )}
                      <span>
                        {importingFolder ? 'Importing' : 'Import folder'}
                      </span>
                    </button>
                  </div>
                </div>

                {csvImportOpen && (
                  <form
                    onSubmit={(e) => void handleImportCsvSubmit(e)}
                    className="space-y-3 rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-[#F4F1EA]">
                          Import playlist from CSV
                        </h3>
                        <p className="text-xs text-[#A09A8E]">
                          Columns: title, artist, album, durationMs (or exported Vesper CSV)
                        </p>
                      </div>
                      <div>
                        <input
                          ref={csvFileInputRef}
                          type="file"
                          accept=".csv,text/csv"
                          onChange={(e) => void handleCsvFileSelect(e)}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => csvFileInputRef.current?.click()}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-1 text-xs font-medium text-[#F4F1EA] hover:bg-[#1C1B18]"
                        >
                          <Upload className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
                          <span>Choose CSV file</span>
                        </button>
                      </div>
                    </div>
                    <input
                      type="text"
                      value={csvTitleInput}
                      onChange={(e) => setCsvTitleInput(e.target.value)}
                      placeholder="Target playlist title"
                      className="min-h-[40px] w-full rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2 text-xs text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
                    />
                    <textarea
                      value={csvTextInput}
                      onChange={(e) => setCsvTextInput(e.target.value)}
                      rows={4}
                      placeholder="title,artist,album,durationMs&#10;Midnight Signal,Signal Runner,Neon Horizon,215000"
                      className="w-full rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-3 font-mono text-xs text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setCsvImportOpen(false)}
                        className="min-h-[38px] rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-1.5 text-xs font-medium text-[#A09A8E] hover:text-[#F4F1EA]"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={
                          !inTauri ||
                          !csvTitleInput.trim() ||
                          !csvTextInput.trim() ||
                          importingCsv
                        }
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] bg-[#F4F1EA] px-4 py-1.5 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
                      >
                        {importingCsv && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                        )}
                        <span>{importingCsv ? 'Importing' : 'Import CSV'}</span>
                      </button>
                    </div>
                  </form>
                )}
                {userPlaylists.length === 0 ? (
                  <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                    No custom playlists created yet
                  </p>
                ) : filteredUserPlaylists.length === 0 ? (
                  <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                    No local playlists match &ldquo;{playlistFilter}&rdquo;
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {filteredUserPlaylists.map((playlist) => {
                      const isRenaming = renamingPlaylistId === playlist.id;
                      return (
                        <div
                          key={playlist.id}
                          className="flex items-center justify-between gap-3 rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-3"
                        >
                          {isRenaming ? (
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <input
                                type="text"
                                value={renameValue}
                                onChange={(e) => setRenameValue(e.target.value)}
                                className="min-h-[40px] min-w-0 flex-1 rounded-[8px] border border-[rgba(244,241,234,0.14)] bg-[#0E0D0B] px-2.5 text-sm text-[#F4F1EA] outline-none focus:border-[rgba(212,175,106,0.5)]"
                              />
                              <button
                                type="button"
                                aria-label="Save playlist name"
                                onClick={() => void handleRenameSubmit(playlist.id)}
                                className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-[#F4F1EA] text-[#0A0A09]"
                              >
                                <Check className="h-4 w-4" strokeWidth={1.5} />
                              </button>
                              <button
                                type="button"
                                aria-label="Cancel rename"
                                onClick={() => setRenamingPlaylistId(null)}
                                className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-[#1C1B18] text-[#A09A8E]"
                              >
                                <X className="h-4 w-4" strokeWidth={1.5} />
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
                                <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
                                  {playlist.artworkUrl ? (
                                    <img
                                      src={playlist.artworkUrl}
                                      alt={playlist.title}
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
                                  className="flex min-h-[40px] min-w-[36px] items-center justify-center rounded-[8px] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                                >
                                  <Pencil className="h-4 w-4" strokeWidth={1.5} />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Delete ${playlist.title}`}
                                  onClick={() => void deletePlaylist(playlist.id)}
                                  className="flex min-h-[40px] min-w-[36px] items-center justify-center rounded-[8px] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#D96B6B]"
                                >
                                  <Trash2 className="h-4 w-4" strokeWidth={1.5} />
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
                  <h2 className="text-base font-semibold text-[#F4F1EA]">
                    Offline playlists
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
                        className="flex items-center justify-between gap-3 rounded-[10px] border border-[rgba(212,175,106,0.24)] bg-[#131210] p-3 text-left transition-colors hover:border-[rgba(212,175,106,0.45)] hover:bg-[#1C1B18]"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
                            {entry.playlist.artworkUrl ? (
                              <img
                                src={entry.playlist.artworkUrl}
                                alt={entry.playlist.title}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <ListMusic className="h-5 w-5 text-[#D4AF6A]" strokeWidth={1.5} />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-[#F4F1EA]">
                              {entry.playlist.title}
                            </p>
                            <p className="truncate text-xs tabular-nums text-[#A09A8E]">
                              {entry.tracks.length} tracks
                            </p>
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-2 py-0.5 text-[11px] font-medium text-[#D4AF6A]">
                          <WifiOff className="h-3 w-3" strokeWidth={1.5} />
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
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] text-[#D4AF6A]">
                <HardDrive className="h-5 w-5" strokeWidth={1.5} />
              </div>
              <div>
                <p className="text-sm font-semibold tabular-nums text-[#F4F1EA]">
                  {formatBytes(storageStats.totalBytes)} used
                </p>
                <p className="text-xs tabular-nums text-[#A09A8E]">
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
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] border border-[rgba(212,163,89,0.4)] bg-[rgba(212,163,89,0.12)] px-3.5 py-1.5 text-xs font-medium tabular-nums text-[#D4A359] transition-colors hover:bg-[rgba(212,163,89,0.2)]"
                  >
                    <Pause className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>Pause all ({activeDownloadCount})</span>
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
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-3.5 py-1.5 text-xs font-medium tabular-nums text-[#D4AF6A] transition-colors hover:bg-[#24221E]"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                    <span>
                      Start all ({pausedDownloadCount + failedDownloads.length})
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
                      className="min-h-[38px] rounded-[8px] bg-[#D96B6B] px-3.5 py-1.5 text-xs font-semibold text-[#0A0A09] transition-colors hover:opacity-90"
                    >
                      Confirm clear all
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearAll(false)}
                      className="min-h-[38px] rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3 py-1.5 text-xs text-[#F4F1EA]"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(true)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-3.5 py-1.5 text-xs font-medium text-[#D96B6B] transition-colors hover:bg-[rgba(217,107,107,0.18)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>Clear all</span>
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
                    className={`min-h-[32px] rounded-[8px] border px-3 py-1 text-xs font-medium transition-colors ${
                      downloadStatusFilter === chip.id
                        ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                        : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]'
                    }`}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
              <FilterSortBar
                query={downloadFilter}
                onQueryChange={setDownloadFilter}
                placeholder="Filter downloads"
                sort={downloadSort}
                onSortChange={setDownloadSort}
                sortOptions={DOWNLOAD_SORT_OPTIONS}
              />
            </div>
          )}

          {visibleDownloads.length === 0 ? (
            <div className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-12 text-center">
              <Download className="mx-auto mb-2 h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
              <p className="text-sm font-medium text-[#F4F1EA]">
                No offline downloads
              </p>
              <p className="mt-1 text-xs text-[#A09A8E]">
                Download tracks or playlists to listen offline
              </p>
            </div>
          ) : filteredDownloads.length === 0 ? (
            <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
              No downloads match the current filter
            </p>
          ) : (
            <div className="space-y-2">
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
                    className="space-y-2 rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => void play(item.track)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate text-sm font-medium text-[#F4F1EA]">
                          {item.track.title}
                        </p>
                        <p className="truncate text-xs tabular-nums text-[#A09A8E]">
                          {item.track.artists.join(', ')} ·{' '}
                          {item.bytesTotal > 0
                            ? formatBytes(item.bytesTotal)
                            : item.status}
                          {item.bitrate ? ` · ${item.bitrate} kbps` : ''}
                        </p>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className={`rounded-[4px] border px-2 py-0.5 text-[11px] font-medium capitalize ${
                            isCompleted
                              ? 'border-[rgba(127,182,133,0.35)] bg-[rgba(127,182,133,0.1)] text-[#7FB685]'
                              : isPaused
                                ? 'border-[rgba(212,163,89,0.35)] bg-[rgba(212,163,89,0.1)] text-[#D4A359]'
                                : isFailed
                                  ? 'border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] text-[#D96B6B]'
                                  : 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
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
                            className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-[8px] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                          >
                            <X className="h-4 w-4" strokeWidth={1.5} />
                          </button>
                        )}

                        {isPaused && (
                          <button
                            type="button"
                            aria-label={`Resume ${item.track.title}`}
                            onClick={() => void downloadTrack(item.track)}
                            className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-[8px] text-[#D4A359] hover:bg-[#1C1B18] hover:text-[#D4AF6A]"
                          >
                            <Play className="h-4 w-4 fill-current" strokeWidth={1.5} />
                          </button>
                        )}

                        {isFailed && (
                          <button
                            type="button"
                            aria-label={`Retry ${item.track.title}`}
                            onClick={() => void downloadTrack(item.track)}
                            className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-[8px] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#D4AF6A]"
                          >
                            <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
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
                            className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-[8px] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#D96B6B]"
                          >
                            <Trash2 className="h-4 w-4" strokeWidth={1.5} />
                          </button>
                        )}
                      </div>
                    </div>

                    {(isActive || (isPaused && item.bytesTotal > 0)) && (
                      <div className="space-y-1">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1C1B18]">
                          <div
                            className={`h-full rounded-full transition-[width] ${
                              isPaused ? 'bg-[#D4A359]' : 'bg-[#D4AF6A]'
                            }`}
                            style={{ width: `${percent}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[11px] tabular-nums text-[#A09A8E]">
                          <span className="inline-flex items-center gap-1">
                            {isActive ? (
                              <Loader2 className="h-3 w-3 animate-spin text-[#D4AF6A]" strokeWidth={1.5} />
                            ) : (
                              <Pause className="h-3 w-3 text-[#D4A359]" strokeWidth={1.5} />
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
                      <p className="text-xs text-[#D96B6B]">{item.error}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {offlinePlaylists.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-base font-semibold text-[#F4F1EA]">
                Offline playlists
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
                    className="flex items-center justify-between gap-3 rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-3 text-left transition-colors hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18]"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[#F4F1EA]">
                        {entry.playlist.title}
                      </p>
                      <p className="text-xs tabular-nums text-[#A09A8E]">
                        {entry.tracks.length} tracks
                      </p>
                    </div>
                    <WifiOff className="h-4 w-4 shrink-0 text-[#D4AF6A]" strokeWidth={1.5} />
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
            <div className="flex items-center gap-2 text-sm tabular-nums text-[#A09A8E]">
              <Clock className="h-4 w-4 text-[#6D685E]" strokeWidth={1.5} />
              <span>
                {filteredHistoryTracks.length === history.length
                  ? `${history.length} recently played`
                  : `${filteredHistoryTracks.length} of ${history.length} played`}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SelectTracksButton tracks={filteredHistoryTracks} />
              <button
                type="button"
                disabled={filteredHistoryTracks.length === 0}
                onClick={() => handleShufflePlay(filteredHistoryTracks)}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
              >
                <Shuffle className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
                <span>Shuffle</span>
              </button>
              <button
                type="button"
                disabled={filteredHistoryTracks.length === 0}
                onClick={() =>
                  void play(filteredHistoryTracks[0], filteredHistoryTracks)
                }
                className="inline-flex min-h-[40px] items-center gap-2 rounded-[8px] bg-[#F4F1EA] px-4 py-2 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                <span>Play all</span>
              </button>
            </div>
          </div>

          {history.length > 0 && (
            <div className="space-y-2.5">
              <TrackFilterChips
                value={historyQualityFilter}
                onChange={setHistoryQualityFilter}
              />
              <FilterSortBar
                query={historyFilter}
                onQueryChange={setHistoryFilter}
                placeholder="Filter history"
                sort={librarySort}
                onSortChange={(next) => void setLibrarySort(next)}
                sortOptions={LIBRARY_SORT_OPTIONS}
              />
            </div>
          )}

          {history.length === 0 ? (
            <div className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-12 text-center">
              <Clock className="mx-auto mb-2 h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
              <p className="text-sm font-medium text-[#F4F1EA]">
                Playback history is empty
              </p>
            </div>
          ) : filteredHistoryTracks.length === 0 ? (
            <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
              No history entries match &ldquo;{historyFilter}&rdquo;
            </p>
          ) : (
            <div className="rounded-[12px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2">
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
              placeholder="Filter saved albums & artists"
              sort={savedSort}
              onSortChange={setSavedSort}
              sortOptions={SAVED_SORT_OPTIONS}
            />
          )}

          <div className="space-y-3">
            <h2 className="text-base font-semibold text-[#F4F1EA]">
              Saved albums
            </h2>
            {savedAlbums.length === 0 ? (
              <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                No saved albums yet
              </p>
            ) : filteredSavedAlbums.length === 0 ? (
              <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-6 text-center text-xs text-[#A09A8E]">
                No saved albums match &ldquo;{savedFilter}&rdquo;
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {filteredSavedAlbums.map((album) => (
                  <button
                    key={`${album.pluginId}:${album.id}`}
                    type="button"
                    onClick={() => openAlbum(album.pluginId, album.id, album)}
                    className="rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-3 text-left transition-colors hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18]"
                  >
                    <div className="mb-2.5 flex aspect-square items-center justify-center overflow-hidden rounded-[4px] bg-[#1C1B18]">
                      {album.artworkUrl ? (
                        <img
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
          </div>

          <div className="space-y-3">
            <h2 className="text-base font-semibold text-[#F4F1EA]">
              Saved artists
            </h2>
            {savedArtists.length === 0 ? (
              <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-8 text-center text-sm text-[#A09A8E]">
                No saved artists yet
              </p>
            ) : filteredSavedArtists.length === 0 ? (
              <p className="rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-6 text-center text-xs text-[#A09A8E]">
                No saved artists match &ldquo;{savedFilter}&rdquo;
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {filteredSavedArtists.map((artist) => (
                  <button
                    key={`${artist.pluginId}:${artist.id}`}
                    type="button"
                    onClick={() => openArtist(artist.pluginId, artist.id, artist)}
                    className="flex flex-col items-center rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 text-center transition-colors hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18]"
                  >
                    <div className="mb-2.5 flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
                      {artist.artworkUrl ? (
                        <img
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
                    <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-[#D4AF6A]">
                      <Bookmark className="h-3 w-3 fill-current" strokeWidth={1.5} />
                      Saved
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* STATS & WRAPPED */}
      {activeTab === 'stats' && <ListeningStatsView />}

      {/* Merge YouTube Playlists into Local Playlist Modal */}
      {mergeSources && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Merge into local playlist"
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#0A0A09]/75 md:items-center md:p-4"
          onClick={() => {
            if (!mergeInFlight) {
              setMergeSources(null);
            }
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="pb-safe flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-[16px] border border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] md:max-w-md md:rounded-[12px]"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[rgba(244,241,234,0.08)] px-4 py-3.5">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-[#F4F1EA]">
                  Merge into local playlist
                </h3>
                <p className="truncate text-xs text-[#A09A8E]">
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
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[8px] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA] disabled:opacity-40"
              >
                <X className="h-5 w-5" strokeWidth={1.5} />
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
                  placeholder="Create new local playlist & merge"
                  disabled={mergeInFlight}
                  className="min-h-[40px] min-w-0 flex-1 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-xs text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
                />
                <button
                  type="submit"
                  disabled={!mergeNewTitle.trim() || mergeInFlight}
                  className="inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-[8px] bg-[#F4F1EA] px-3.5 py-2 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
                >
                  {mergeInFlight ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                  ) : (
                    <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                  )}
                  <span>Create &amp; merge</span>
                </button>
              </form>

              <div className="space-y-2">
                <p className="text-xs font-medium text-[#A09A8E]">
                  Or pick an existing local playlist (duplicates skipped):
                </p>
                {userPlaylists.length === 0 ? (
                  <p className="rounded-[10px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-3 py-5 text-center text-xs text-[#6D685E]">
                    No local playlists yet — create one above
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {userPlaylists.map((target) => (
                      <button
                        key={target.id}
                        type="button"
                        disabled={mergeInFlight}
                        onClick={() => void handleMergeIntoTarget(target)}
                        className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3.5 py-2 text-left transition-colors hover:border-[rgba(212,175,106,0.36)] hover:bg-[#1C1B18] disabled:opacity-45"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-[#F4F1EA]">
                            {target.title}
                          </p>
                          <p className="text-xs tabular-nums text-[#A09A8E]">
                            {target.trackCount} tracks
                          </p>
                        </div>
                        {mergeInFlight ? (
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#D4AF6A]" strokeWidth={1.5} />
                        ) : (
                          <GitMerge className="h-4 w-4 shrink-0 text-[#D4AF6A]" strokeWidth={1.5} />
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
