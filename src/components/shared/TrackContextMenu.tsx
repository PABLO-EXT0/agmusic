import {
  Ban,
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
  ThumbsDown,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { useToastStore } from '../../stores/useToastStore';
import { mediaKey } from '../../stores/utils';
import { formatDurationMs } from './format';
import { Art } from './Art';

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

  const dislikedTracks = useSettingsStore((s) => s.dislikedTracks);
  const toggleDislikeTrack = useSettingsStore((s) => s.toggleDislikeTrack);
  const blockArtist = useSettingsStore((s) => s.blockArtist);
  const showToast = useToastStore((s) => s.showToast);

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
  const isDisliked = dislikedTracks.includes(mediaKey(track.pluginId, track.id));
  const primaryArtist = track.artists[0]?.trim() || '';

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
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0A0A09]/75 md:items-center md:p-4"
      onClick={closeContextMenu}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pb-safe flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-[16px] border border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] md:max-w-md md:rounded-[12px]"
      >
        {/* Mobile grab handle */}
        <div className="flex justify-center pt-2.5 md:hidden">
          <div className="h-1 w-10 rounded-full bg-[#24221E]" />
        </div>

        {/* Track header */}
        <div className="flex items-center justify-between gap-3 border-b border-[rgba(244,241,234,0.08)] px-4 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210]">
              {track.artworkUrl ? (
                <Art
                  src={track.artworkUrl}
                  alt={track.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <Music2 className="h-5 w-5 text-[#6D685E]" strokeWidth={1.5} />
              )}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-[#F4F1EA]">
                {track.title}
              </p>
              <p className="truncate text-xs tabular-nums text-[#A09A8E]">
                {track.artists.join(', ')} · {formatDurationMs(track.durationMs)}
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close track options"
            onClick={closeContextMenu}
            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
          >
            <X className="h-5 w-5" strokeWidth={1.5} />
          </button>
        </div>

        {/* Action list */}
        <div className="overflow-y-auto p-2">
          <div className="space-y-0.5">
            <MenuActionButton
              icon={<Play className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />}
              label="Play now"
              onClick={() => {
                void player.play(track);
                closeContextMenu();
              }}
            />

            <MenuActionButton
              icon={<ListEnd className="h-4 w-4 text-[#A09A8E]" strokeWidth={1.5} />}
              label="Play next"
              onClick={() => {
                void player.playNext(track);
                closeContextMenu();
              }}
            />

            <MenuActionButton
              icon={<ListPlus className="h-4 w-4 text-[#A09A8E]" strokeWidth={1.5} />}
              label="Add to queue"
              onClick={() => {
                void player.enqueue(track);
                closeContextMenu();
              }}
            />

            <MenuActionButton
              icon={
                <Heart
                  className={`h-4 w-4 ${
                    isLiked ? 'fill-[#D4AF6A] text-[#D4AF6A]' : 'text-[#A09A8E]'
                  }`}
                  strokeWidth={1.5}
                />
              }
              label={isLiked ? 'Unlike track' : 'Like track'}
              onClick={() => {
                void toggleLike(track);
                closeContextMenu();
              }}
            />

            <MenuActionButton
              icon={
                isDownloaded ? (
                  <Trash2 className="h-4 w-4 text-[#D96B6B]" strokeWidth={1.5} />
                ) : (
                  <Download className="h-4 w-4 text-[#A09A8E]" strokeWidth={1.5} />
                )
              }
              label={
                isDownloaded
                  ? 'Delete download'
                  : isDownloading
                    ? 'Cancel download'
                    : 'Download track'
              }
              onClick={handleDownloadAction}
            />

            {/* Add to Playlist inline expandable submenu */}
            <div className="rounded-[8px]">
              <button
                type="button"
                aria-expanded={playlistMenuOpen}
                onClick={() => setPlaylistMenuOpen((prev) => !prev)}
                className="flex min-h-[42px] w-full items-center justify-between gap-3 rounded-[8px] px-3 py-2 text-left text-sm font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
              >
                <span className="flex items-center gap-3">
                  <ListMusic className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
                  <span>Add to playlist</span>
                </span>
                <ChevronRight
                  className={`h-4 w-4 text-[#A09A8E] transition-transform ${
                    playlistMenuOpen ? 'rotate-90' : ''
                  }`}
                  strokeWidth={1.5}
                />
              </button>

              {playlistMenuOpen && (
                <div className="mx-2 mb-2 mt-1 space-y-2 rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2.5">
                  <form
                    onSubmit={(e) => void handleCreateAndAdd(e)}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={newPlaylistTitle}
                      onChange={(e) => setNewPlaylistTitle(e.target.value)}
                      placeholder="New playlist name"
                      className="min-h-[38px] min-w-0 flex-1 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-1.5 text-xs text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
                    />
                    <button
                      type="submit"
                      disabled={!newPlaylistTitle.trim() || creatingPlaylist}
                      className="inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-[8px] bg-[#F4F1EA] px-3 py-1.5 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                      <span>New</span>
                    </button>
                  </form>

                  {userPlaylists.length === 0 ? (
                    <p className="px-1 py-1 text-xs text-[#6D685E]">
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
                            className="flex min-h-[38px] w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
                          >
                            <span className="truncate">{playlist.title}</span>
                            {isAdded ? (
                              <Check className="h-4 w-4 shrink-0 text-[#D4AF6A]" strokeWidth={1.5} />
                            ) : (
                              <span className="shrink-0 text-[11px] tabular-nums text-[#6D685E]">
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
                icon={<Disc className="h-4 w-4 text-[#A09A8E]" strokeWidth={1.5} />}
                label="Go to album"
                onClick={() => {
                  openAlbum(track.pluginId, track.albumId!);
                  closeContextMenu();
                }}
              />
            )}

            {track.artists[0] && (
              <MenuActionButton
                icon={<User className="h-4 w-4 text-[#A09A8E]" strokeWidth={1.5} />}
                label={`Go to artist (${track.artists[0]})`}
                onClick={handleGoToArtist}
              />
            )}

            <MenuActionButton
              icon={<MicVocal className="h-4 w-4 text-[#A09A8E]" strokeWidth={1.5} />}
              label="View lyrics"
              onClick={() => {
                void player.fetchLyrics(track);
                closeContextMenu();
              }}
            />

            <MenuActionButton
              icon={
                <ThumbsDown
                  className={`h-4 w-4 ${
                    isDisliked ? 'text-[#D4A359]' : 'text-[#A09A8E]'
                  }`}
                  strokeWidth={1.5}
                />
              }
              label={isDisliked ? 'Remove dislike' : 'Dislike track'}
              onClick={() => {
                void toggleDislikeTrack(track).then((disliked) => {
                  showToast(
                    disliked
                      ? `Disliked "${track.title}" (hidden from feeds)`
                      : `Removed dislike for "${track.title}"`,
                  );
                });
                closeContextMenu();
              }}
            />

            {primaryArtist && (
              <MenuActionButton
                icon={<Ban className="h-4 w-4 text-[#D96B6B]" strokeWidth={1.5} />}
                label={`Block artist (${primaryArtist})`}
                onClick={() => {
                  void blockArtist(primaryArtist);
                  showToast(`Blocked ${primaryArtist}`);
                  closeContextMenu();
                }}
              />
            )}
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
      className="flex min-h-[42px] w-full items-center gap-3 rounded-[8px] px-3 py-2 text-left text-sm font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}
