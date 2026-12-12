import { ChevronLeft, Clock, Heart, ListEnd, ListPlus, ListStart, Play, Plus, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import type { RemoteBrowseKind, RemoteLibrarySource, Track } from '../../types';
import { formatDurationMs } from '../shared/format';
import { RemoteArt } from './RemoteArt';
import { RemotePlaylistPicker } from './RemotePlaylistPicker';
import { remoteHaptic } from './remoteHaptics';
import { RemoteSheet, sheetAction } from './RemoteSheet';
import { RemoteSnackbar } from './RemoteSnackbar';
import {
  addRecentSearch,
  clearRecentSearches,
  loadRecentSearches,
  removeRecentSearch,
} from './recentSearches';
import { useLongPress } from './useLongPress';

export const SEARCH_DEBOUNCE_MS = 350;
const PAGE = 25;
const MAX_CLIENT_FILTER_ITEMS = 300;

export type LibraryFilter = 'songs' | 'albums' | 'artists' | 'playlists' | 'liked' | 'saved';
const FILTERS: Array<{ id: LibraryFilter; label: string }> = [
  { id: 'songs', label: 'Songs' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'liked', label: 'Liked' },
  { id: 'saved', label: 'Saved' },
];

const BROWSE_OF: Partial<Record<LibraryFilter, RemoteBrowseKind>> = {
  albums: 'albums',
  artists: 'artists',
  playlists: 'playlists',
  saved: 'offline_playlists',
};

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

type SheetTarget = { kind: 'track'; track: Track } | { kind: 'collection'; item: BrowseItem };

type Notify = (message: string) => void;
type OpenSheet = (target: SheetTarget) => void;

/** True when every word of `query` appears in `haystack` (case-insensitive). */
export function matchesQuery(query: string, ...haystack: string[]): boolean {
  const text = haystack.join(' ').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => text.includes(w));
}

function TrackRow({ track, onOpenSheet, onPlay }: { track: Track; onOpenSheet: OpenSheet; onPlay: (t: Track) => void }) {
  const lp = useLongPress(() => {
    remoteHaptic('sheet');
    onOpenSheet({ kind: 'track', track });
  });
  return (
    <li className="flex items-center gap-1 rounded-[14px]" {...lp.handlers}>
      <button
        type="button"
        aria-label={`Play ${track.title}`}
        onClick={() => {
          if (!lp.consumeClick()) onPlay(track);
        }}
        className="press flex min-w-0 flex-1 items-center gap-3 rounded-[14px] p-1.5 text-left"
        style={{ minHeight: 'var(--row-h)' }}
      >
        <RemoteArt kind="track" pluginId={track.pluginId} id={track.id} className="h-11 w-11 shrink-0 rounded-[10px]" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold text-[#F4F1EA]">{track.title}</span>
          <span className="block truncate text-[13px] text-[#A09A8E]">
            {track.artists.join(', ')} · {formatDurationMs(track.durationMs)}
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-label={`Actions for ${track.title}`}
        onClick={() => {
          remoteHaptic('sheet');
          onOpenSheet({ kind: 'track', track });
        }}
        className="press mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[rgba(244,241,234,0.14)] bg-[#131210] text-[#D4AF6A] active:bg-[#24221E]"
      >
        <Plus className="h-5 w-5" strokeWidth={1.8} />
      </button>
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
      className="press mt-2 min-h-11 w-full rounded-[14px] border border-[rgba(244,241,234,0.08)] text-sm text-[#A09A8E] active:bg-[#1C1B18] disabled:opacity-50"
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
  const [loaded, setLoaded] = useState(false);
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
        setLoaded(true);
        if (!p) {
          setFailed(true);
          return;
        }
        setFailed(false);
        setTotal(p.total);
        setItems((prev) => (offset === 0 ? p.items : [...prev, ...p.items]));
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    deps,
  );
  const reset = useCallback(() => {
    gen.current++;
    setItems([]);
    setTotal(0);
    setLoading(false);
    setFailed(false);
    setLoaded(false);
  }, []);
  return { items, total, loading, failed, loaded, load, reset };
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

function AlbumTile({ item, onOpen, onOpenSheet }: { item: BrowseItem; onOpen: () => void; onOpenSheet: OpenSheet }) {
  const lp = useLongPress(() => {
    remoteHaptic('sheet');
    onOpenSheet({ kind: 'collection', item });
  });
  return (
    <li {...lp.handlers} className="min-w-0">
      <button
        type="button"
        aria-label={`Open ${item.title}`}
        onClick={() => {
          if (!lp.consumeClick()) onOpen();
        }}
        className="press block w-full min-w-0 text-left"
      >
        <RemoteArt
          kind={item.artKind}
          pluginId={item.pluginId}
          id={item.id}
          className={`aspect-square w-full ${item.artKind === 'artist' ? 'rounded-full' : 'rounded-[18px]'}`}
        />
        <span className="mt-1.5 block truncate text-[13px] font-semibold text-[#F4F1EA]">{item.title}</span>
        <span className="block truncate text-[12px] text-[#6D685E]">{item.subtitle}</span>
      </button>
    </li>
  );
}

function BrowseSection({
  what,
  query,
  grid,
  onOpenSheet,
  onOpen,
}: {
  what: RemoteBrowseKind;
  query: string;
  grid: boolean;
  onOpenSheet: OpenSheet;
  onOpen: (item: BrowseItem) => void;
}) {
  const browse = useRemoteControlStore((s) => s.browse);
  const paged = usePaged<BrowseItem>(
    async (offset) => {
      const r = await browse(what, offset, 50);
      return r && r.kind === what ? { items: toBrowseItems(what, r.items), total: r.total } : null;
    },
    [what, browse],
  );
  const { load, reset } = paged;
  useEffect(() => {
    reset();
    load(0);
  }, [what, load, reset]);

  // Searching filters on the phone, so pull in the remaining pages (bounded) while a query is set.
  useEffect(() => {
    if (query && !paged.loading && !paged.failed && paged.items.length < paged.total && paged.items.length < MAX_CLIENT_FILTER_ITEMS) {
      load(paged.items.length);
    }
  }, [query, paged.loading, paged.failed, paged.items.length, paged.total, load]);

  const shown = query ? paged.items.filter((i) => matchesQuery(query, i.title, i.subtitle)) : paged.items;

  return (
    <div>
      {paged.failed && <p className="text-xs text-[#D96B6B]">Could not load. Try again.</p>}
      {paged.loaded && !paged.loading && !paged.failed && shown.length === 0 && (
        <p className="p-6 text-center text-sm text-[#6D685E]">{query ? 'No results.' : 'Nothing here yet.'}</p>
      )}
      {grid ? (
        <ul className="grid grid-cols-3 gap-3">
          {shown.map((item) => (
            <AlbumTile key={item.key} item={item} onOpen={() => onOpen(item)} onOpenSheet={onOpenSheet} />
          ))}
        </ul>
      ) : (
        <ul>
          {shown.map((item) => (
            <ItemRow key={item.key} item={item} onOpen={() => onOpen(item)} onOpenSheet={onOpenSheet} />
          ))}
        </ul>
      )}
      {!query && (
        <LoadMore
          shown={paged.items.length}
          total={paged.total}
          loading={paged.loading}
          onMore={() => paged.load(paged.items.length)}
        />
      )}
    </div>
  );
}

function ItemRow({ item, onOpen, onOpenSheet }: { item: BrowseItem; onOpen: () => void; onOpenSheet: OpenSheet }) {
  const lp = useLongPress(() => {
    remoteHaptic('sheet');
    onOpenSheet({ kind: 'collection', item });
  });
  return (
    <li className="flex items-center gap-1" {...lp.handlers}>
      <button
        type="button"
        aria-label={`Open ${item.title}`}
        onClick={() => {
          if (!lp.consumeClick()) onOpen();
        }}
        className="press flex min-w-0 flex-1 items-center gap-3 rounded-[14px] p-1.5 text-left"
        style={{ minHeight: 'var(--row-h)' }}
      >
        <RemoteArt
          kind={item.artKind}
          pluginId={item.pluginId}
          id={item.id}
          className={`h-11 w-11 shrink-0 ${item.artKind === 'artist' ? 'rounded-full' : 'rounded-[10px]'}`}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold text-[#F4F1EA]">{item.title}</span>
          <span className="block truncate text-[13px] text-[#A09A8E]">{item.subtitle}</span>
        </span>
      </button>
      <button
        type="button"
        aria-label={`Actions for ${item.title}`}
        onClick={() => {
          remoteHaptic('sheet');
          onOpenSheet({ kind: 'collection', item });
        }}
        className="press mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[rgba(244,241,234,0.14)] bg-[#131210] text-[#D4AF6A] active:bg-[#24221E]"
      >
        <Plus className="h-5 w-5" strokeWidth={1.8} />
      </button>
    </li>
  );
}

function TrackList({
  paged,
  query,
  onOpenSheet,
  onPlay,
}: {
  paged: ReturnType<typeof usePaged<Track>>;
  query?: string;
  onOpenSheet: OpenSheet;
  onPlay: (t: Track) => void;
}) {
  const shown = query ? paged.items.filter((t) => matchesQuery(query, t.title, t.artists.join(' '), t.album ?? '')) : paged.items;
  return (
    <>
      {paged.failed && <p className="text-xs text-[#D96B6B]">Could not load tracks.</p>}
      {paged.loaded && !paged.loading && !paged.failed && shown.length === 0 && (
        <p className="p-6 text-center text-sm text-[#6D685E]">No results.</p>
      )}
      <ul>
        {shown.map((t, i) => (
          <TrackRow key={`${t.pluginId}:${t.id}:${i}`} track={t} onOpenSheet={onOpenSheet} onPlay={onPlay} />
        ))}
      </ul>
      {!query && (
        <LoadMore
          shown={paged.items.length}
          total={paged.total}
          loading={paged.loading}
          onMore={() => paged.load(paged.items.length)}
        />
      )}
    </>
  );
}

function SongsSearch({ query, onOpenSheet, onPlay }: { query: string; onOpenSheet: OpenSheet; onPlay: (t: Track) => void }) {
  const search = useRemoteControlStore((s) => s.search);
  const paged = usePaged<Track>(
    async (offset) => {
      const r = await search(query, offset, PAGE);
      return r ? { items: r.items, total: r.total } : null;
    },
    [query, search],
  );
  const { load, reset } = paged;
  useEffect(() => {
    reset();
    load(0);
  }, [query, load, reset]);
  return (
    <>
      {paged.failed && <p className="text-xs text-[#D96B6B]">Search failed. Try again.</p>}
      <TrackList paged={paged} onOpenSheet={onOpenSheet} onPlay={onPlay} />
    </>
  );
}

function LikedSection({ query, onOpenSheet, onPlay }: { query: string; onOpenSheet: OpenSheet; onPlay: (t: Track) => void }) {
  const getTracks = useRemoteControlStore((s) => s.getTracks);
  const paged = usePaged<Track>(
    async (offset) => {
      const r = await getTracks({ kind: 'liked' }, offset, 50);
      return r ? { items: r.items, total: r.total } : null;
    },
    [getTracks],
  );
  const { load, reset } = paged;
  useEffect(() => {
    reset();
    load(0);
  }, [load, reset]);
  useEffect(() => {
    if (query && !paged.loading && !paged.failed && paged.items.length < paged.total && paged.items.length < MAX_CLIENT_FILTER_ITEMS) {
      load(paged.items.length);
    }
  }, [query, paged.loading, paged.failed, paged.items.length, paged.total, load]);
  return <TrackList paged={paged} query={query} onOpenSheet={onOpenSheet} onPlay={onPlay} />;
}

function CollectionTracks({
  item,
  onBack,
  onOpenSheet,
  onPlay,
}: {
  item: BrowseItem;
  onBack: () => void;
  onOpenSheet: OpenSheet;
  onPlay: (t: Track) => void;
}) {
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
          className="press flex h-11 w-11 items-center justify-center text-[#A09A8E]"
        >
          <ChevronLeft className="h-5 w-5" strokeWidth={1.6} />
        </button>
        <h3 className="min-w-0 flex-1 truncate text-base font-semibold text-[#F4F1EA]">{item.title}</h3>
        <button
          type="button"
          aria-label={`Actions for all of ${item.title}`}
          onClick={() => {
            remoteHaptic('sheet');
            onOpenSheet({ kind: 'collection', item });
          }}
          className="press mr-1 flex h-11 w-11 items-center justify-center rounded-full border border-[rgba(244,241,234,0.14)] bg-[#131210] text-[#D4AF6A]"
        >
          <Plus className="h-5 w-5" strokeWidth={1.8} />
        </button>
      </div>
      <TrackList paged={paged} onOpenSheet={onOpenSheet} onPlay={onPlay} />
    </div>
  );
}

/** Bottom sheet with the actions for a track or a whole album/playlist/artist. */
function ActionSheet({ target, onClose, notify }: { target: SheetTarget; onClose: () => void; notify: Notify }) {
  const enqueue = useRemoteControlStore((s) => s.enqueue);
  const playNow = useRemoteControlStore((s) => s.playNow);
  const setLike = useRemoteControlStore((s) => s.setLike);
  const [picking, setPicking] = useState(false);

  const isTrack = target.kind === 'track';
  const source: RemoteLibrarySource = isTrack
    ? { kind: 'track', plugin_id: target.track.pluginId, id: target.track.id }
    : target.item.source;
  const ref = isTrack ? { plugin_id: target.track.pluginId, id: target.track.id } : undefined;
  const title = isTrack ? target.track.title : target.item.title;
  const subtitle = isTrack ? [target.track.artists.join(', '), target.track.album].filter(Boolean).join(' · ') : target.item.subtitle;

  if (picking && ref) {
    return <RemotePlaylistPicker track={ref} onClose={onClose} onDone={(p) => notify(`Added to ${p.title}`)} />;
  }

  const run = (fn: () => Promise<unknown> | void, message: string) => {
    remoteHaptic('tap');
    void fn();
    notify(message);
    onClose();
  };

  return (
    <RemoteSheet label={`Actions for ${title}`} onClose={onClose}>
      <div className="flex items-center gap-4 border-b border-[rgba(244,241,234,0.08)] px-2 pb-3">
        {isTrack ? (
          <RemoteArt kind="track" pluginId={target.track.pluginId} id={target.track.id} className="h-12 w-12 shrink-0 rounded-[12px]" />
        ) : (
          <RemoteArt
            kind={target.item.artKind}
            pluginId={target.item.pluginId}
            id={target.item.id}
            className="h-12 w-12 shrink-0 rounded-[12px]"
          />
        )}
        <div className="min-w-0">
          <p className="truncate text-base font-semibold text-[#F4F1EA]">{title}</p>
          <p className="truncate text-sm text-[#A09A8E]">{subtitle}</p>
        </div>
      </div>
      <div className="pt-2">
        <button
          type="button"
          className={`${sheetAction} bg-[rgba(212,175,106,0.14)] text-[#D4AF6A]`}
          onClick={() => run(() => playNow(source), `Playing ${title}`)}
        >
          <Play className="h-5 w-5" strokeWidth={1.6} fill="currentColor" />
          Play now
        </button>
        <button type="button" className={sheetAction} onClick={() => run(() => enqueue(source, 'next'), 'Playing next')}>
          <ListStart className="h-5 w-5 text-[#A09A8E]" strokeWidth={1.6} />
          Play next
        </button>
        <button type="button" className={sheetAction} onClick={() => run(() => enqueue(source, 'end'), 'Added to queue')}>
          <ListEnd className="h-5 w-5 text-[#A09A8E]" strokeWidth={1.6} />
          Add to queue
        </button>
        {isTrack && ref && (
          <>
            <button type="button" className={sheetAction} onClick={() => run(() => setLike(true, ref), 'Liked')}>
              <Heart className="h-5 w-5 text-[#A09A8E]" strokeWidth={1.6} />
              Like
            </button>
            <button type="button" className={sheetAction} onClick={() => setPicking(true)}>
              <ListPlus className="h-5 w-5 text-[#A09A8E]" strokeWidth={1.6} />
              Add to playlist
            </button>
          </>
        )}
      </div>
    </RemoteSheet>
  );
}

/** Library tab: search the desktop catalog and browse albums, artists and playlists with a long-press action sheet. */
export function RemoteLibrary() {
  const playNow = useRemoteControlStore((s) => s.playNow);
  const [filter, setFilter] = useState<LibraryFilter>('songs');
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [recents, setRecents] = useState<string[]>(() => loadRecentSearches());
  const [open, setOpen] = useState<BrowseItem | null>(null);
  const [sheet, setSheet] = useState<SheetTarget | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);

  const remember = useCallback(() => {
    if (text.trim()) setRecents(addRecentSearch(text));
  }, [text]);

  const openSheet: OpenSheet = useCallback(
    (t) => {
      remember();
      setSheet(t);
    },
    [remember],
  );
  const onPlay = useCallback(
    (t: Track) => {
      remember();
      remoteHaptic('play');
      setNote(`Playing ${t.title}`);
      void playNow({ kind: 'track', plugin_id: t.pluginId, id: t.id });
    },
    [playNow, remember],
  );

  const browseKind = BROWSE_OF[filter];
  const showRecents = !text && recents.length > 0 && !open;

  return (
    <div className="px-3 pb-3 pt-2">
      <header className="px-2 pt-1">
        <h2 className="text-[26px] font-bold leading-tight tracking-tight text-[#F4F1EA]">Library</h2>
      </header>

      <form
        role="search"
        className="mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(text.trim());
          remember();
        }}
      >
        <label className="flex items-center gap-3 rounded-full border border-[rgba(244,241,234,0.14)] bg-[#131210] px-4 focus-within:border-[rgba(212,175,106,0.5)]">
          <Search className="h-5 w-5 shrink-0 text-[#6D685E]" strokeWidth={1.6} />
          <input
            type="search"
            aria-label="Search the desktop library"
            placeholder="Search your library"
            maxLength={200}
            value={text}
            enterKeyHint="search"
            onChange={(e) => {
              setText(e.target.value);
              setOpen(null);
            }}
            className="min-h-12 w-full bg-transparent text-base text-[#F4F1EA] outline-none placeholder:text-[#6D685E] [&::-webkit-search-cancel-button]:hidden"
          />
          {text && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setText('');
                setQuery('');
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center text-[#A09A8E]"
            >
              <X className="h-5 w-5" strokeWidth={1.6} />
            </button>
          )}
        </label>
      </form>

      <div role="tablist" aria-label="Library filters" className="-mx-3 mt-3 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none]">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            onClick={() => {
              setFilter(f.id);
              setOpen(null);
            }}
            className={`press h-[38px] shrink-0 rounded-full border px-4 text-sm ${
              filter === f.id
                ? 'border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] font-semibold text-[#D4AF6A]'
                : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E]'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {showRecents && (
        <section aria-label="Recent searches" className="mt-3">
          <div className="flex items-center justify-between px-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#6D685E]">Recent</h3>
            <button
              type="button"
              onClick={() => setRecents(clearRecentSearches())}
              className="py-1 text-[13px] text-[#D4AF6A] active:opacity-60"
            >
              Clear
            </button>
          </div>
          <div className="-mx-3 mt-1.5 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none]">
            {recents.map((r) => (
              <span
                key={r}
                className="flex h-9 shrink-0 items-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] text-sm text-[#A09A8E]"
              >
                <button
                  type="button"
                  onClick={() => {
                    setText(r);
                    setQuery(r);
                  }}
                  className="press flex h-full items-center gap-1.5 pl-3 pr-1.5"
                >
                  <Clock className="h-3.5 w-3.5" strokeWidth={1.6} />
                  {r}
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${r} from recent searches`}
                  onClick={() => setRecents(removeRecentSearch(r))}
                  className="flex h-full w-7 items-center justify-center text-[#6D685E]"
                >
                  <X className="h-3 w-3" strokeWidth={1.8} />
                </button>
              </span>
            ))}
          </div>
        </section>
      )}

      <div className="mt-3">
        {open ? (
          <CollectionTracks item={open} onBack={() => setOpen(null)} onOpenSheet={openSheet} onPlay={onPlay} />
        ) : filter === 'songs' ? (
          query ? (
            <>
              <h3 className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#6D685E]">Songs</h3>
              <SongsSearch query={query} onOpenSheet={openSheet} onPlay={onPlay} />
            </>
          ) : (
            <>
              <h3 className="px-2 pb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#6D685E]">Browse albums</h3>
              <BrowseSection what="albums" query="" grid onOpenSheet={openSheet} onOpen={setOpen} />
            </>
          )
        ) : filter === 'liked' ? (
          <LikedSection query={query} onOpenSheet={openSheet} onPlay={onPlay} />
        ) : browseKind ? (
          <BrowseSection
            what={browseKind}
            query={query}
            grid={filter === 'albums'}
            onOpenSheet={openSheet}
            onOpen={setOpen}
          />
        ) : null}
      </div>

      {sheet && <ActionSheet target={sheet} onClose={() => setSheet(null)} notify={setNote} />}

      {note && (
        <div className="pointer-events-none sticky bottom-2 z-20 mt-2">
          <RemoteSnackbar message={note} onDismiss={() => setNote(null)} durationMs={2500} />
        </div>
      )}
    </div>
  );
}
