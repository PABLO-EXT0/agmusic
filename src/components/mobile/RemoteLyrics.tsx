import { useEffect, useRef, useState } from 'react';
import type { Lyrics } from '../../types';
import { currentLyricIndex } from './remoteUi';

interface RemoteLyricsProps {
  trackId: string | undefined;
  positionMs: number;
  load: () => Promise<{ trackId: string; lyrics: Lyrics | null } | null>;
}

/** Lyrics of the desktop's current track; synced lyrics highlight and follow the current line. */
export function RemoteLyrics({ trackId, positionMs, load }: RemoteLyricsProps) {
  const [state, setState] = useState<{ trackId: string; lyrics: Lyrics | null } | 'loading' | 'error'>('loading');
  const activeRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    if (!trackId) {
      setState({ trackId: '', lyrics: null });
      return;
    }
    void load().then((r) => {
      if (!cancelled) {
        setState(r ?? 'error');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [trackId, load]);

  const lyrics = typeof state === 'object' ? state.lyrics : null;
  const active = lyrics?.synced ? currentLyricIndex(lyrics.lines, positionMs) : -1;

  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [active]);

  if (state === 'loading') {
    return <p className="p-4 text-center text-sm text-[#6D685E]">Loading lyrics...</p>;
  }
  if (state === 'error') {
    return <p className="p-4 text-center text-sm text-[#D96B6B]">Could not load lyrics.</p>;
  }
  if (!lyrics || (lyrics.lines.length === 0 && !lyrics.plainText)) {
    return <p className="p-4 text-center text-sm text-[#6D685E]">No lyrics for this track.</p>;
  }
  if (!lyrics.synced || lyrics.lines.length === 0) {
    return (
      <div data-testid="lyrics-plain" className="max-h-64 overflow-y-auto whitespace-pre-wrap p-4 text-sm text-[#A09A8E]">
        {lyrics.plainText ?? lyrics.lines.map((l) => l.text).join('\n')}
      </div>
    );
  }
  return (
    <div data-testid="lyrics-synced" className="max-h-64 space-y-2 overflow-y-auto p-4 text-center">
      {lyrics.lines.map((line, i) => (
        <p
          key={`${line.timeMs}-${i}`}
          ref={i === active ? activeRef : undefined}
          aria-current={i === active ? 'true' : undefined}
          className={`text-sm ${i === active ? 'font-semibold text-[#D4AF6A]' : 'text-[#6D685E]'}`}
        >
          {line.text || ' '}
        </p>
      ))}
    </div>
  );
}
