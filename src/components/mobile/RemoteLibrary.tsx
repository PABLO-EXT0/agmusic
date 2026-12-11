import { ChevronLeft, ListEnd, ListStart, Search } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import type { RemoteBrowseKind, RemoteLibrarySource, RemoteQueuePosition, Track } from '../../types';
import { formatDurationMs } from '../shared/format';
import { RemoteArt } from './RemoteArt';

export const SEARCH_DEBOUNCE_MS = 350;
const PAGE = 25;

type Section = 'search' | RemoteBrowseKind;
const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'search', label: 'Search' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'offline_playlists', label: 'Saved' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
];

/** One browsable item (playlist, album or artist) normalized for display. */
interface BrowseItem {
  key: string;
  title: string;
  subtitle: string;
  artKind: 'playlist' | 'album' | 'artist';
  pluginId?: string;
  id: string;
  source: RemoteLibrarySource;
}

interface Page<T> {
  items: T[];
  total: number;
}

/** Adds a source to the desktop queue at the end or right after the current track. */
function AddButtons({ label, source }: { label: string; source: RemoteLibrarySource }) {
  const enqueue = useRemoteControlStore((s) => s.enqueue);
  const [done, setDone] = useState<RemoteQueuePosition | null>(null);
  const add = (position: RemoteQueuePosition) => {
    void enqueue(source, position).then(() => setDone(position));
  };
  return (
    <div className="flex shrink-0 items-center">
      <button
        type="button"
        aria-label={`Play ${label} next`}
        title="Play next"
        onClick={() => add('next')}
        className={`flex h-11 w-11 items-center justify-center active:text-[#D4AF6A] ${
          done === 'next' ? 'text-[#D4AF6A]' : 'text-[#A09A8E]'
        }`}
      >
        <ListStart className="h-4 w-4" strokeWidth={1.5} />
      </button>
      <button
        type="button"
        aria-label={`Add ${label} to queue`}
        title="Add to queue"
        onClick={() => add('end')}
        className={`flex h-11 w-11 items-center justify-center active:text-[#D4AF6A] ${
          done === 'end' ? 'text-[#D4AF6A]' : 'text-[#A09A8E]'
        }`}
      >
        <ListEnd className="h-4 w-4" strokeWidth={1.5} />
      </button>
    </div>
  );
}

function TrackRow({ track }: { track: Track }) {
  return (
    <li className="flex items-center gap-2 rounded-[8px] p-1">
      <RemoteArt kind="track" pluginId={track.pluginId} id={track.id} className="h-10 w-10 shrink-0 rounded-[6px]" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-[#F4F1EA]">{track.title}</span>
        <span className="block truncate text-xs text-[#A09A8E]">
          {track.artists.join(', ')} · {formatDurationMs(track.durationMs)}
        </span>
      </span>
      <AddButtons label={track.title} source={{ kind: 'track', plugin_id: track.pluginId, id: track.id }} />
    </li>
  );
}

function LoadMore({ shown, total, loading, onMore }: { shown: number; total: number; loading: boolean; onMore: () => void }) {
  if (shown >= total) {
    return null;
  }
  return (
    <button
      type="button"
      disabled={loading}
      onClick={onMore}
      className="mt-2 min-h-11 w-full rounded-[8px] border border-[rgba(244,241,234,0.08)] text-sm text-[#A09A8E] active:bg-[#1C1B18] disabled:opacity-50"
    >
      {loading ? 'Loading...' : `Load more (${total - shown} left)`}
    </button>
  );
}

/** Generic paged loader: `fetchPage(offset)` returns a page or null on error. */
function usePaged<T>(fetchPage: (offset: number) => Promise<Page<T> | null>, deps: unknown[]) {
  const [items, setItems] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const gen = useRef(0);

  const load = useCallback(
    (offset: number) => {
      const my = ++gen.current;
      setLoading(true);
      void fetchPage(offset).then((p) => {
        if (my !== gen.current) {
          return;
        }
        setLoading(false);
        if (!p) {
          setFailed(true);
          return;
        }
        setFailed(false);
        setTotal(p.total);
        setItems((prev) => (offset === 0 ? p.items : [...prev, ...p.items]));
      });
    },
    deps,
  );
  const reset = useCallback(() => {
    gen.current++;
    setItems([]);
    setTotal(0);
    setLoading(false);
    setFailed(false);
  }, []);
  return { items, total, loading, failed, load, reset };
}

function SearchSection() {
  const search = useRemoteControlStore((s) => s.search);
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const paged = usePaged<Track>(
    async (offset) => {
      const r = await search(query, offset, PAGE);
      return r ? { items: r.items, total: r.total } : null;
    },
    [query, search],
  );
  const { load, reset } = paged;

  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);

  useEffect(() => {
    if (query) {
      load(0);
    } else {
      reset();
    }
  }, [query, load, reset]);

  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3">
        <Search className="h-4 w-4 text-[#6D685E]" strokeWidth={1.5} />
        <input
          type="search"
          aria-label="Search the desktop library"
          placeholder="Search the desktop library"
          maxLength={200}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="min-h-11 w-full bg-transparent text-sm text-[#F4F1EA] outline-none placeholder:text-[#6D685E]"
        />
      </label>
      {paged.failed && <p className="text-xs text-[#D96B6B]">Search failed. Try again.</p>}
      {query && !paged.loading && !paged.failed && paged.items.length === 0 && (
        <p className="p-6 text-center text-sm text-[#6D685E]">No results.</p>
      )}
      <ul>
        {paged.items.map((t, i) => (
          <TrackRow key={`${t.pluginId}:${t.id}:${i}`} track={t} />
        ))}
      </ul>
      <LoadMore
        shown={paged.items.length}
        total={paged.total}
        loading={paged.loading}
        onMore={() => paged.load(paged.items.length)}
      />
    </div>
  );
}

function toBrowseItems(what: RemoteBrowseKind, data: unknown[]): BrowseItem[] {
  if (what === 'playlists') {
    return (data as Array<{ id: string; title: string; trackCount: number }>).map((p) => ({
      key: p.id,
      title: p.title,
      subtitle: `${p.trackCount} tracks`,
      artKind: 'playlist',
      id: p.id,
      source: { kind: 'playlist', id: p.id },
    }));
  }
  if (what === 'offline_playlists') {
    return (data as Array<{ id: string; pluginId: string; title: string; trackCount: number }>).map((p) => ({
      key: `${p.pluginId}:${p.id}`,
      title: p.title,
      subtitle: `${p.trackCount} tracks, saved offline`,
      artKind: 'playlist',
      id: p.id,
      source: { kind: 'offline_playlist', plugin_id: p.pluginId, id: p.id },
    }));
  }
  if (what === 'albums') {
    return (data as Array<{ id: string; pluginId: string; title: string; artists: string[] }>).map((a) => ({
      key: `${a.pluginId}:${a.id}`,
      title: a.title,
      subtitle: a.artists.join(', '),
      artKind: 'album',
      pluginId: a.pluginId,
      id: a.id,
      source: { kind: 'album', plugin_id: a.pluginId, id: a.id },
    }));
  }
  return (data as Array<{ id: string; pluginId: string; name: string }>).map((a) => ({
    key: `${a.pluginId}:${a.id}`,
    title: a.name,
    subtitle: 'Top tracks',
    artKind: 'artist',
    pluginId: a.pluginId,
    id: a.id,
    source: { kind: 'artist', plugin_id: a.pluginId, id: a.id },
  }));
}

function BrowseSection({ what }: { what: RemoteBrowseKind }) {
  const browse = useRemoteControlStore((s) => s.browse);
  const [open, setOpen] = useState<BrowseItem | null>(null);
  const paged = usePaged<BrowseItem>(
    async (offset) => {
      const r = await browse(what, offset, PAGE);
      return r && r.kind === what ? { items: toBrowseItems(what, r.items), total: r.total } : null;
    },
    [what, browse],
  );
  const { load, reset } = paged;
  useEffect(() => {
    reset();
    setOpen(null);
    load(0);
  }, [what, load, reset]);

  if (open) {
    return <CollectionTracks item={open} onBack={() => setOpen(null)} />;
  }
  return (
    <div>
      {paged.failed && <p className="text-xs text-[#D96B6B]">Could not load. Try again.</p>}
      {!paged.loading && !paged.failed && paged.items.length === 0 && (
        <p className="p-6 text-center text-sm text-[#6D685E]">Nothing here yet.</p>
      )}
      <ul>
        {paged.items.map((item) => (
          <li key={item.key} className="flex items-center gap-1 rounded-[8px] p-1">
            <button
              type="button"
              aria-label={`Open ${item.title}`}
              onClick={() => setOpen(item)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left active:bg-[#1C1B18]"
            >
              <RemoteArt
                kind={item.artKind}
                pluginId={item.pluginId}
                id={item.id}
                className={`h-10 w-10 shrink-0 ${item.artKind === 'artist' ? 'rounded-full' : 'rounded-[6px]'}`}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-[#F4F1EA]">{item.title}</span>
                <span className="block truncate text-xs text-[#A09A8E]">{item.subtitle}</span>
              </span>
            </button>
            <AddButtons label={item.title} source={item.source} />
          </li>
        ))}
      </ul>
      <LoadMore
        shown={paged.items.length}
        total={paged.total}
        loading={paged.loading}
        onMore={() => paged.load(paged.items.length)}
      />
    </div>
  );
}

function CollectionTracks({ item, onBack }: { item: BrowseItem; onBack: () => void }) {
  const getTracks = useRemoteControlStore((s) => s.getTracks);
  const paged = usePaged<Track>(
    async (offset) => {
      const r = await getTracks(item.source, offset, PAGE);
      return r ? { items: r.items, total: r.total } : null;
    },
    [item, getTracks],
  );
  const { load } = paged;
  useEffect(() => {
    load(0);
  }, [load]);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label="Back"
          onClick={onBack}
          className="flex h-11 w-11 items-center justify-center text-[#A09A8E]"
        >
          <ChevronLeft className="h-5 w-5" strokeWidth={1.5} />
        </button>
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-[#F4F1EA]">{item.title}</h3>
        <AddButtons label={`all of ${item.title}`} source={item.source} />
      </div>
      {paged.failed && <p className="text-xs text-[#D96B6B]">Could not load tracks.</p>}
      <ul>
        {paged.items.map((t, i) => (
          <TrackRow key={`${t.pluginId}:${t.id}:${i}`} track={t} />
        ))}
      </ul>
      <LoadMore
        shown={paged.items.length}
        total={paged.total}
        loading={paged.loading}
        onMore={() => paged.load(paged.items.length)}
      />
    </div>
  );
}

/** Library tab: search the desktop catalog and browse playlists, albums and artists, adding to its queue. */
export function RemoteLibrary() {
  const [section, setSection] = useState<Section>('search');
  return (
    <div className="space-y-3 p-3">
      <div role="tablist" aria-label="Library sections" className="flex gap-2 overflow-x-auto">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={section === s.id}
            onClick={() => setSection(s.id)}
            className={`min-h-11 shrink-0 rounded-full px-4 text-sm ${
              section === s.id ? 'bg-[#1C1B18] text-[#D4AF6A]' : 'text-[#A09A8E]'
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>
      {section === 'search' ? <SearchSection /> : <BrowseSection what={section} />}
    </div>
  );
}
