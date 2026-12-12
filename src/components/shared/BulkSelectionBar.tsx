import { Check, CheckSquare, ListPlus, Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useSelectionStore } from '../../stores/useSelectionStore';
import { useToastStore } from '../../stores/useToastStore';
import { mediaKey } from '../../stores/utils';
import type { Track } from '../../types';

interface SelectTracksButtonProps {
  tracks: Track[];
  className?: string;
}

/** Header button toggling multi-select mode (`Select`, or `Select all` + `Cancel` when active). */
export function SelectTracksButton({
  tracks,
  className = '',
}: SelectTracksButtonProps) {
  const selectionMode = useSelectionStore((s) => s.selectionMode);
  const selectedByKey = useSelectionStore((s) => s.selectedByKey);
  const enterSelectionMode = useSelectionStore((s) => s.enterSelectionMode);
  const exitSelectionMode = useSelectionStore((s) => s.exitSelectionMode);
  const selectAll = useSelectionStore((s) => s.selectAll);

  if (tracks.length === 0 && !selectionMode) {
    return null;
  }

  const allSelected =
    tracks.length > 0 &&
    tracks.every((t) => Boolean(selectedByKey[mediaKey(t.pluginId, t.id)]));

  if (!selectionMode) {
    return (
      <button
        type="button"
        onClick={() => enterSelectionMode()}
        className={`inline-flex h-8 items-center gap-1.5 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] ${className}`}
      >
        <CheckSquare className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
        <span>Select</span>
      </button>
    );
  }

  return (
    <div className={`inline-flex items-center gap-1.5 ${className}`}>
      {tracks.length > 0 && !allSelected && (
        <button
          type="button"
          onClick={() => selectAll(tracks)}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-3 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[#24221E]"
        >
          <CheckSquare className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>Select all</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => exitSelectionMode()}
        className="inline-flex h-8 items-center gap-1 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-2.5 text-xs font-medium text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
      >
        <X className="h-3.5 w-3.5" strokeWidth={1.5} />
        <span>Cancel</span>
      </button>
    </div>
  );
}

/** Floating action bar & playlist picker modal for adding multiple selected songs at once. */
export function BulkSelectionBar() {
  const selectionMode = useSelectionStore((s) => s.selectionMode);
  const selectedByKey = useSelectionStore((s) => s.selectedByKey);
  const exitSelectionMode = useSelectionStore((s) => s.exitSelectionMode);
  const clearSelection = useSelectionStore((s) => s.clearSelection);

  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const showToast = useToastStore((s) => s.showToast);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [newPlaylistTitle, setNewPlaylistTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [donePlaylistId, setDonePlaylistId] = useState<string | null>(null);

  const selectedTracks = Object.values(selectedByKey);
  const count = selectedTracks.length;

  useEffect(() => {
    if (!selectionMode) {
      setPickerOpen(false);
      setNewPlaylistTitle('');
      setDonePlaylistId(null);
      setSubmitting(false);
    }
  }, [selectionMode]);

  useEffect(() => {
    if (!selectionMode) {
      return;
    }

    const handleBack = (event: Event) => {
      if (event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      if (pickerOpen) {
        setPickerOpen(false);
      } else {
        exitSelectionMode();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (pickerOpen) {
          setPickerOpen(false);
        } else {
          exitSelectionMode();
        }
      }
    };

    window.addEventListener('agmusic:back', handleBack);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('agmusic:back', handleBack);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectionMode, pickerOpen, exitSelectionMode]);

  if (!selectionMode) {
    return null;
  }

  const handleAddAllToPlaylist = async (playlistId: string, playlistTitle: string) => {
    if (count === 0 || submitting) {
      return;
    }
    setSubmitting(true);
    try {
      for (const track of selectedTracks) {
        await addTrackToPlaylist(playlistId, track);
      }
      setDonePlaylistId(playlistId);
      showToast(
        `Added ${count} ${count === 1 ? 'song' : 'songs'} to ${playlistTitle}`,
      );
      setTimeout(() => {
        exitSelectionMode();
      }, 250);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateAndAddAll = async (event: React.FormEvent) => {
    event.preventDefault();
    const title = newPlaylistTitle.trim();
    if (!title || count === 0 || submitting) {
      return;
    }
    setSubmitting(true);
    try {
      const created = await createPlaylist(title);
      if (created) {
        for (const track of selectedTracks) {
          await addTrackToPlaylist(created.id, track);
        }
        showToast(
          `Created "${created.title}" with ${count} ${count === 1 ? 'song' : 'songs'}`,
        );
        setNewPlaylistTitle('');
        exitSelectionMode();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div
        role="region"
        aria-label="Bulk track selection"
        className="fixed bottom-[104px] left-1/2 z-40 flex w-[calc(100%-24px)] max-w-md -translate-x-1/2 items-center justify-between gap-3 rounded-[var(--r-card)] border border-[rgba(212,175,106,0.4)] bg-[#131210] px-4 py-2.5 shadow-lg md:bottom-[84px]"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-xs font-semibold tabular-nums text-[#F4F1EA]">
            {count} selected
          </span>
          {count > 0 && (
            <button
              type="button"
              onClick={clearSelection}
              className="text-[11px] font-medium text-[#A09A8E] hover:text-[#F4F1EA]"
            >
              Clear
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={count === 0 || submitting}
            onClick={() => setPickerOpen(true)}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-[#D4AF6A] px-3 py-1.5 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#E0BE7C] disabled:opacity-40"
          >
            <ListPlus className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>Add to playlist</span>
          </button>

          <button
            type="button"
            onClick={exitSelectionMode}
            className="inline-flex min-h-[34px] items-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3 py-1.5 text-xs font-medium text-[#A09A8E] transition-colors hover:text-[#F4F1EA]"
          >
            Cancel
          </button>
        </div>
      </div>

      {pickerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#0A0A09]/75 md:items-center md:p-4"
          onClick={() => setPickerOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Add selected songs to playlist"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-t-[16px] border border-[rgba(244,241,234,0.1)] bg-[#131210] p-4 md:rounded-[var(--r-card)]"
          >
            <div className="mb-3 flex items-center justify-between border-b border-[rgba(244,241,234,0.08)] pb-3">
              <div>
                <h2 className="text-sm font-semibold text-[#F4F1EA]">
                  Add {count} {count === 1 ? 'song' : 'songs'} to playlist
                </h2>
                <p className="text-xs text-[#A09A8E]">
                  Pick a playlist or create a new one
                </p>
              </div>
              <button
                type="button"
                aria-label="Close playlist picker"
                onClick={() => setPickerOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="max-h-60 space-y-1 overflow-y-auto">
              {userPlaylists.length === 0 ? (
                <p className="py-3 text-center text-xs text-[#6D685E]">
                  No local playlists yet. Create one below.
                </p>
              ) : (
                userPlaylists.map((playlist) => (
                  <button
                    key={playlist.id}
                    type="button"
                    disabled={submitting}
                    onClick={() =>
                      void handleAddAllToPlaylist(playlist.id, playlist.title)
                    }
                    className="flex w-full items-center justify-between rounded-full px-3 py-2.5 text-left text-sm text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-50"
                  >
                    <span className="truncate">{playlist.title}</span>
                    {donePlaylistId === playlist.id ? (
                      <Check className="h-4 w-4 shrink-0 text-[#7FB685]" strokeWidth={1.5} />
                    ) : (
                      <span className="shrink-0 text-xs tabular-nums text-[#6D685E]">
                        {playlist.trackCount}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => void handleCreateAndAddAll(e)}
              className="mt-3 flex gap-2 border-t border-[rgba(244,241,234,0.08)] pt-3"
            >
              <input
                type="text"
                value={newPlaylistTitle}
                onChange={(e) => setNewPlaylistTitle(e.target.value)}
                placeholder="New playlist name"
                className="min-w-0 flex-1 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-2 text-xs text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
              />
              <button
                type="submit"
                disabled={!newPlaylistTitle.trim() || submitting}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#D4AF6A] px-3 py-2 text-xs font-semibold text-[#0A0A09] transition-colors hover:bg-[#E0BE7C] disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Create</span>
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
