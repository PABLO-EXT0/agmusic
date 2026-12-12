import { Home, Search } from 'lucide-react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Track } from '../../../types';
import { ActionSheet, ActionSheetHeader, ActionSheetItem } from '../ActionSheet';
import { FilterChips } from '../FilterChips';
import { MiniPlayer } from '../MiniPlayer';
import { QueueList } from '../QueueList';
import { Snackbar } from '../Snackbar';
import { TabBar } from '../TabBar';
import { Waveform } from '../Waveform';

const t = (id: string, secs = 100): Track => ({ id, pluginId: 'p', title: `Title ${id}`, artists: ['Artist'], durationMs: secs * 1000 });

describe('FilterChips', () => {
  it('marks the selected chip and exposes a tablist', () => {
    const html = renderToStaticMarkup(
      <FilterChips
        label="Filters"
        options={[
          { id: 'a', label: 'Alpha' },
          { id: 'b', label: 'Beta' },
        ]}
        value="b"
        onChange={() => {}}
      />,
    );
    expect(html).toContain('role="tablist"');
    expect(html).toMatch(/aria-selected="true"[^>]*>Beta/);
    expect(html).toMatch(/aria-selected="false"[^>]*>Alpha/);
  });
});

describe('TabBar', () => {
  it('marks the active tab and shows capped badges', () => {
    const html = renderToStaticMarkup(
      <TabBar
        label="Nav"
        active="q"
        onSelect={() => {}}
        items={[
          { id: 'h', label: 'Home', Icon: Home },
          { id: 'q', label: 'Queue', Icon: Search, badge: 250 },
        ]}
      />,
    );
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('99+');
    expect(html).toContain('grid-template-columns:repeat(2');
  });
});

describe('MiniPlayer', () => {
  it('clamps progress and labels the play button by state', () => {
    const base = { title: 'T', subtitle: 'S', art: <i />, onOpen: vi.fn(), onToggle: vi.fn(), onNext: vi.fn() };
    const playing = renderToStaticMarkup(<MiniPlayer {...base} playing progressPct={250} />);
    expect(playing).toContain('aria-label="Pause"');
    expect(playing).toContain('width:100%');
    const paused = renderToStaticMarkup(<MiniPlayer {...base} playing={false} progressPct={-5} />);
    expect(paused).toContain('aria-label="Play"');
    expect(paused).toContain('width:0%');
    expect(paused).toContain('aria-label="Open Now Playing"');
  });
});

describe('ActionSheet', () => {
  it('renders a labelled modal dialog with header and items', () => {
    const html = renderToStaticMarkup(
      <ActionSheet label="Actions" onClose={() => {}}>
        <ActionSheetHeader title="Song" subtitle="Artist" />
        <ActionSheetItem tone="danger" label="Remove" onClick={() => {}} />
      </ActionSheet>,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Actions"');
    expect(html).toContain('Remove');
    expect(html).toContain('text-[#D96B6B]');
  });
});

describe('Snackbar', () => {
  it('shows the action only when both label and handler are given', () => {
    expect(renderToStaticMarkup(<Snackbar message="Removed" actionLabel="Undo" onAction={() => {}} onDismiss={() => {}} />)).toContain('Undo');
    expect(renderToStaticMarkup(<Snackbar message="Removed" actionLabel="Undo" onDismiss={() => {}} />)).not.toContain('Undo');
  });
});

describe('Waveform', () => {
  it('exposes an accessible slider with the current position', () => {
    const html = renderToStaticMarkup(<Waveform trackId="x" positionMs={30000} durationMs={120000} onSeek={() => {}} />);
    expect(html).toContain('role="slider"');
    expect(html).toContain('aria-valuenow="30000"');
    expect(html).toContain('aria-valuemax="120000"');
  });

  it('is not focusable when disabled', () => {
    const html = renderToStaticMarkup(<Waveform positionMs={0} durationMs={0} disabled onSeek={() => {}} />);
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('tabindex="-1"');
  });
});

describe('QueueList', () => {
  const queue = [t('a', 60), t('b', 120), t('c', 180)];
  const props = {
    queue,
    currentIndex: 1,
    positionMs: 30_000,
    renderArt: (_t: Track, _k: string, cls: string) => <i className={cls} />,
    onPlayIndex: vi.fn(),
    onReorder: vi.fn(),
    onRemove: vi.fn(),
    onRestore: vi.fn(),
    onClearPlayed: vi.fn(),
    onClearQueue: vi.fn(),
  };

  it('summarizes time left, hides save without a handler and keeps the current track out of the draggable rows', () => {
    const html = renderToStaticMarkup(<QueueList {...props} />);
    expect(html).toContain('1 track left');
    expect(html).toContain('5 min remaining'); // 90 s rest of current + 180 s next = 4.5 min, rounded up
    expect(html).not.toContain('Save as playlist');
    expect(html).toContain('Reorder Title c');
    expect(html).not.toContain('Reorder Title b');
    expect(html).toContain('Played · 1');
  });

  it('keeps played rows opaque, hides swipe panels at rest and gives played rows a drag handle', () => {
    const html = renderToStaticMarkup(<QueueList {...props} />);
    expect(html).not.toContain('opacity-55"><');
    expect(html).not.toMatch(/queue-row[^>]*opacity-55/);
    expect(html).not.toContain('Remove <svg');
    expect(html).not.toContain('Play next</div>');
  });

  it('shows save when a handler is provided and hides the header when compact', () => {
    const html = renderToStaticMarkup(<QueueList {...props} compact onSave={async () => true} />);
    expect(html).toContain('Save as playlist');
    expect(html).not.toContain('tracks left');
  });

  it('renders the empty state', () => {
    const html = renderToStaticMarkup(<QueueList {...props} queue={[]} currentIndex={null} emptyText="Nothing queued." />);
    expect(html).toContain('Nothing queued.');
  });
});
