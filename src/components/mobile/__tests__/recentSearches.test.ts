import { beforeEach, describe, expect, it } from 'vitest';
import {
  addRecentSearch,
  clearRecentSearches,
  loadRecentSearches,
  MAX_RECENT_SEARCHES,
  removeRecentSearch,
  withRecentSearch,
} from '../recentSearches';

function installStorage() {
  const m = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe('recent searches', () => {
  beforeEach(installStorage);

  it('puts the newest first and de-duplicates case-insensitively', () => {
    expect(withRecentSearch(['ambient', 'Kiln'], 'kiln')).toEqual(['kiln', 'ambient']);
    expect(withRecentSearch([], '  glass   meridian ')).toEqual(['glass meridian']);
  });
  it('ignores blank or one-letter queries and caps the list', () => {
    expect(withRecentSearch(['a1'], ' ')).toEqual(['a1']);
    expect(withRecentSearch(['a1'], 'x')).toEqual(['a1']);
    let list: string[] = [];
    for (let i = 0; i < 12; i += 1) list = withRecentSearch(list, `query ${i}`);
    expect(list).toHaveLength(MAX_RECENT_SEARCHES);
    expect(list[0]).toBe('query 11');
  });
  it('persists to localStorage, removes and clears', () => {
    addRecentSearch('halden');
    addRecentSearch('ambient');
    expect(loadRecentSearches()).toEqual(['ambient', 'halden']);
    expect(removeRecentSearch('ambient')).toEqual(['halden']);
    expect(loadRecentSearches()).toEqual(['halden']);
    expect(clearRecentSearches()).toEqual([]);
    expect(loadRecentSearches()).toEqual([]);
  });
  it('survives corrupt stored data', () => {
    localStorage.setItem('vesper.remote.recentSearches', '{not json');
    expect(loadRecentSearches()).toEqual([]);
    localStorage.setItem('vesper.remote.recentSearches', '[1,"ok"]');
    expect(loadRecentSearches()).toEqual(['ok']);
  });
});
