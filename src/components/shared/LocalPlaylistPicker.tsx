import { Check, Plus } from 'lucide-react';
import { useState } from 'react';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useToastStore } from '../../stores/useToastStore';
import type { Track } from '../../types';
import { pulse } from '../../utils/pulse';
import { ActionSheet } from './ActionSheet';

/** Action sheet listing local playlists; picking one adds `track`. Also creates a new playlist inline. */
export function LocalPlaylistPicker({ track, onClose }: { track: Track; onClose: () => void }) {
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const showToast = useToastStore((s) => s.showToast);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [addedId, setAddedId] = useState<string | null>(null);

  const done = (name: string, id: string) => {
    setAddedId(id);
    showToast(`Added to ${name}`);
    setTimeout(onClose, 300);
  };

  return (
    <ActionSheet label="Add to playlist" onClose={onClose}>
      <h3 className="px-2 pb-2 text-base font-semibold text-[#F4F1EA]">Add to playlist</h3>
      <form
        className="flex items-center gap-2 px-1 pb-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const name = title.trim();
          if (!name || busy) return;
          setBusy(true);
          const created = await createPlaylist(name);
          if (created) {
            await addTrackToPlaylist(created.id, track);
            done(created.title, created.id);
          }
          setBusy(false);
        }}
      >
        <input
          type="text"
          aria-label="New playlist name"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="New playlist name"
          className="v-input min-h-11 min-w-0 flex-1 px-4 text-sm placeholder:text-[#6D685E]"
        />
        <button type="submit" disabled={!title.trim() || busy} className="v-btn v-btn-primary min-h-11 px-4 text-sm">
          <Plus className="h-4 w-4" strokeWidth={1.8} />
          New
        </button>
      </form>
      {userPlaylists.length === 0 ? (
        <p className="p-3 text-sm text-[#6D685E]">No playlists yet. Create one above.</p>
      ) : (
        <ul>
          {userPlaylists.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={async () => {
                  pulse('tap');
                  await addTrackToPlaylist(p.id, track);
                  done(p.title, p.id);
                }}
                className="press flex min-h-[52px] w-full items-center justify-between rounded-[var(--r-row)] px-4 text-left text-base text-[#F4F1EA] hover:bg-[#24221E] active:bg-[#24221E] md:min-h-[44px] md:text-sm"
              >
                <span className="truncate">{p.title}</span>
                {addedId === p.id ? (
                  <Check className="h-4 w-4 shrink-0 text-[#D4AF6A]" strokeWidth={1.8} />
                ) : (
                  <span className="ml-3 shrink-0 text-xs tabular-nums text-[#6D685E]">{p.trackCount}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </ActionSheet>
  );
}
