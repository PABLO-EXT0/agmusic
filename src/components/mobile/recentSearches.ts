const KEY = 'vesper.remote.recentSearches';
export const MAX_RECENT_SEARCHES = 8;

function read(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function write(list: string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Storage unavailable (private mode / tests): recents are simply not persisted.
  }
}

/** Pure: `query` first, de-duplicated case-insensitively, capped. Blank queries are ignored. */
export function withRecentSearch(list: string[], query: string): string[] {
  const q = query.trim().replace(/\s+/g, ' ');
  if (q.length < 2) {
    return list;
  }
  const rest = list.filter((x) => x.toLowerCase() !== q.toLowerCase());
  return [q, ...rest].slice(0, MAX_RECENT_SEARCHES);
}

export function loadRecentSearches(): string[] {
  return read().slice(0, MAX_RECENT_SEARCHES);
}

export function addRecentSearch(query: string): string[] {
  const next = withRecentSearch(read(), query);
  write(next);
  return next;
}

export function removeRecentSearch(query: string): string[] {
  const next = read().filter((x) => x !== query);
  write(next);
  return next;
}

export function clearRecentSearches(): string[] {
  write([]);
  return [];
}
