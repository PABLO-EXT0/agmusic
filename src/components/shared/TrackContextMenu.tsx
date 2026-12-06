import {
  Check,
  ChevronRight,
  Disc,
  Download,
  Heart,
  ListEnd,
  ListMusic,
  ListPlus,
  MicVocal,
  Music2,
  Play,
  Plus,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { mediaKey } from '../../stores/utils';
import { formatDurationMs } from './format';

/** Mobile bottom-sheet / desktop modal context menu for track actions. */
export function TrackContextMenu() {
  const contextTrack = useNavigationStore((s) => s.contextTrack);
  const closeContextMenu = useNavigationStore((s) => s.closeContextMenu);
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const isLiked = useLibraryStore((s) =>
    contextTrack
      ? Boolean(s.likedIds[mediaKey(contextTrack.pluginId, contextTrack.id)])
      : false,
  );
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const toggleLike = useLibraryStore((s) => s.toggleLike);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);

  const downloadItem = useDownloadStore((s) =>
    contextTrack
      ? s.downloadsByKey[mediaKey(contextTrack.pluginId, contextTrack.id)]
      : undefined,
  );
  const downloadTrack = useDownloadStore((s) => s.downloadTrack);
  const cancelDownload = useDownloadStore((s) => s.cancelDownload);
  const deleteDownload = useDownloadStore((s) => s.deleteDownload);

  const [playlistMenuOpen, setPlaylistMenuOpen] = useState(false);
  const [newPlaylistTitle, setNewPlaylistTitle] = useState('');
  const [addedPlaylistId, setAddedPlaylistId] = useState<string | null>(null);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);

  useEffect(() => {
    setPlaylistMenuOpen(false);
    setNewPlaylistTitle('');
    setAddedPlaylistId(null);
    setCreatingPlaylist(false);
  }, [contextTrack]);

  useEffect(() => {
    if (!contextTrack) {
      return;
    }

    const handleBack = (event: Event) => {
      if (event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      if (playlistMenuOpen) {
        setPlaylistMenuOpen(false);
      } else {
        closeContextMenu();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeContextMenu();
      }
    };

    window.addEventListener('agmusic:back', handleBack);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('agmusic:back', handleBack);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [contextTrack, playlistMenuOpen, closeContextMenu]);

  if (!contextTrack) {
    return null;
  }

  const track = contextTrack;
  const player = usePlayerStore.getState();
  const isDownloading =
    downloadItem?.status === 'queued' || downloadItem?.status === 'downloading';
  const isDownloaded = downloadItem?.status === 'completed';

  const handleDownloadAction = () => {
    if (isDownloaded) {
      void deleteDownload(track.pluginId, track.id);
    } else if (isDownloading) {
      void cancelDownload(track.pluginId, track.id);
    } else {
      void downloadTrack(track);
    }
    closeContextMenu();
  };

  const handleGoToArtist = () => {
    const artistName = track.artists[0]?.trim();
    if (!artistName) {
      return;
    }
    try {
      sessionStorage.setItem(
        'agmusic:pendingSearch',
        JSON.stringify({ query: artistName, searchType: 'all' }),
      );
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    setActiveTab('search');
    window.dispatchEvent(
      new CustomEvent('agmusic:search', {
        detail: { query: artistName, searchType: 'all' },
      }),
    );
    closeContextMenu();
  };

  const handleAddToPlaylist = async (playlistId: string) => {
    await addTrackToPlaylist(playlistId, track);
    setAddedPlaylistId(playlistId);
    setTimeout(() => {
      closeContextMenu();
    }, 350);
  };

  const handleCreateAndAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    const title = newPlaylistTitle.trim();
    if (!title || creatingPlaylist) {
      return;
    }
    setCreatingPlaylist(true);
    const created = await createPlaylist(title);
    if (created) {
      await addTrackToPlaylist(created.id, track);
      setNewPlaylistTitle('');
      setAddedPlaylistId(created.id);
      setCreatingPlaylist(false);
      setTimeout(() => {
        closeContextMenu();
      }, 350);
      return;
    }
    setCreatingPlaylist(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Track options for ${track.title}`}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 md:items-center md:p-4"
      onClick={closeContextMenu}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pb-safe flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-lg border border-line bg-page md:max-w-md md:rounded-lg"
      >
        {/* Mobile grab handle */}
        <div className="flex justify-center pt-2.5 md:hidden">
          <div className="h-1 w-10 rounded-full bg-raised" />
        </div>

        {/* Track header */}
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-raised">
              {track.artworkUrl ? (
                <img
                  src={track.artworkUrl}
                  alt={track.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <Music2 className="h-5 w-5 text-muted" />
              )}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-fg">
                {track.title}
              </p>
              <p className="truncate text-xs text-muted">
                {track.artists.join(', ')} · {formatDurationMs(track.durationMs)}
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close track options"
            onClick={closeContextMenu}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-muted transition hover:bg-raised hover:text-fg"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Action list */}
        <div className="overflow-y-auto p-2">
          <div className="space-y-0.5">
            <MenuActionButton
              icon={<Play className="h-4 w-4 text-accent" />}
              label="Play Now"
              onClick={() => {
                void player.play(track);
                closeContextMenu();
              }}
            />

            <MenuActionButton
              icon={<ListEnd className="h-4 w-4 text-muted" />}
              label="Play Next"
              onClick={() => {
                void player.playNext(track);
                closeContextMenu();
              }}
            />

            <MenuActionButton
              icon={<ListPlus className="h-4 w-4 text-muted" />}
              label="Add to Queue"
              onClick={() => {
                void player.enqueue(track);
                closeContextMenu();
              }}
            />

            <MenuActionButton
              icon={
                <Heart
                  className={`h-4 w-4 ${
                    isLiked ? 'fill-rose-400 text-rose-400' : 'text-muted'
                  }`}
                />
              }
              label={isLiked ? 'Unlike Track' : 'Like Track'}
              onClick={() => {
                void toggleLike(track);
                closeContextMenu();
              }}
            />

            <MenuActionButton
              icon={
                isDownloaded ? (
                  <Trash2 className="h-4 w-4 text-red-400" />
                ) : (
                  <Download className="h-4 w-4 text-muted" />
                )
              }
              label={
                isDownloaded
                  ? 'Delete Download'
                  : isDownloading
                    ? 'Cancel Download'
                    : 'Download Track'
              }
              onClick={handleDownloadAction}
            />

            {/* Add to Playlist inline expandable submenu */}
            <div className="rounded-lg">
              <button
                type="button"
                aria-expanded={playlistMenuOpen}
                onClick={() => setPlaylistMenuOpen((prev) => !prev)}
                className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-fg transition hover:bg-panel active:bg-raised"
              >
                <span className="flex items-center gap-3">
                  <ListMusic className="h-4 w-4 text-accent" />
                  <span>Add to Playlist</span>
                </span>
                <ChevronRight
                  className={`h-4 w-4 text-muted transition-transform ${
                    playlistMenuOpen ? 'rotate-90' : ''
                  }`}
                />
              </button>

              {playlistMenuOpen && (
                <div className="mx-2 mb-2 mt-1 space-y-2 rounded-lg border border-line bg-panel p-2.5">
                  <form
                    onSubmit={(e) => void handleCreateAndAdd(e)}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={newPlaylistTitle}
                      onChange={(e) => setNewPlaylistTitle(e.target.value)}
                      placeholder="New playlist name..."
                      className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-line bg-page px-3 py-1.5 text-xs text-fg placeholder:text-muted outline-none focus:border-accent/60"
                    />
                    <button
                      type="submit"
                      disabled={!newPlaylistTitle.trim() || creatingPlaylist}
                      className="inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-page transition disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>New</span>
                    </button>
                  </form>

                  {userPlaylists.length === 0 ? (
                    <p className="px-1 py-1 text-xs text-muted">
                      No custom playlists yet. Create one above.
                    </p>
                  ) : (
                    <div className="max-h-40 space-y-1 overflow-y-auto">
                      {userPlaylists.map((playlist) => {
                        const isAdded = addedPlaylistId === playlist.id;
                        return (
                          <button
                            key={playlist.id}
                            type="button"
                            onClick={() => void handleAddToPlaylist(playlist.id)}
                            className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-fg transition hover:bg-raised"
                          >
                            <span className="truncate">{playlist.title}</span>
                            {isAdded ? (
                              <Check className="h-4 w-4 shrink-0 text-accent" />
                            ) : (
                              <span className="shrink-0 text-[11px] text-muted">
                                {playlist.trackCount} tracks
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {track.albumId && (
              <MenuActionButton
                icon={<Disc className="h-4 w-4 text-muted" />}
                label="Go to Album"
                onClick={() => {
                  openAlbum(track.pluginId, track.albumId!);
                  closeContextMenu();
                }}
              />
            )}

            {track.artists[0] && (
              <MenuActionButton
                icon={<User className="h-4 w-4 text-muted" />}
                label={`Go to Artist (${track.artists[0]})`}
                onClick={handleGoToArtist}
              />
            )}

            <MenuActionButton
              icon={<MicVocal className="h-4 w-4 text-muted" />}
              label="View Lyrics"
              onClick={() => {
                void player.fetchLyrics(track);
                closeContextMenu();
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function MenuActionButton({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-fg transition hover:bg-panel active:bg-raised"
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}
