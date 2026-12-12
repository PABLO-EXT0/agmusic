import { Shuffle } from 'lucide-react';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { QueuePanel } from './QueuePanel';

/** Queue screen reachable from the sidebar, the player bar and the phone navigation. */
export function QueueView() {
  const shuffle = usePlayerStore((s) => s.playback.shuffle);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  return (
    <div className="mx-auto max-w-3xl p-0 md:p-6 md:pt-8">
      <QueuePanel
        headerActions={
          <button
            type="button"
            aria-pressed={shuffle}
            onClick={() => void toggleShuffle()}
            className={`v-btn ${shuffle ? 'v-btn-gold' : ''}`}
          >
            <Shuffle className="h-3.5 w-3.5" strokeWidth={1.6} />
            Shuffle
          </button>
        }
      />
    </div>
  );
}
