import { Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { resolveVideoStream } from '../../services/tauri';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { useSettingsStore } from '../../stores/useSettingsStore';

const SYNC_INTERVAL_MS = 250;

/**
 * Keeps a muted video slaved to the native audio clock: hard seek when far off, gentle
 * playback-rate nudge when slightly off. Audio never pauses, so switching is gapless.
 */
export function driftCorrection(
  videoSec: number,
  expectedSec: number,
  speed: number,
): { seekTo?: number; rate: number } {
  const drift = videoSec - expectedSec;
  if (Math.abs(drift) > 0.4) {
    return { seekTo: expectedSec, rate: speed };
  }
  if (Math.abs(drift) > 0.08) {
    return { rate: speed * (drift > 0 ? 0.95 : 1.05) };
  }
  return { rate: speed };
}

export function SongVideoToggle({
  mode,
  onChange,
}: {
  mode: 'song' | 'video';
  onChange: (mode: 'song' | 'video') => void;
}) {
  return (
    <div
      role="group"
      aria-label="Playback view"
      className="mx-auto flex w-fit gap-0.5 rounded-xl border border-line bg-panel p-0.5"
    >
      {(['song', 'video'] as const).map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={mode === m}
          onClick={() => onChange(m)}
          className={`rounded-md px-4 py-1 text-xs font-medium capitalize transition-colors ${
            mode === m ? 'bg-raised text-fg' : 'text-muted hover:text-fg'
          }`}
        >
          {m}
        </button>
      ))}
    </div>
  );
}

/** Muted music video that follows the native player's position and play state. */
export function VideoSurface({ videoId }: { videoId: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  // Latest native clock sample, read by the sync loop without re-subscribing.
  const clock = useRef({ posMs: 0, at: 0, playing: false, speed: 1 });
  const positionMs = usePlayerStore((s) => s.playback.positionMs);
  const status = usePlayerStore((s) => s.playback.status);
  const speed = useSettingsStore((s) => s.playbackSpeed);
  useEffect(() => {
    clock.current = {
      posMs: positionMs,
      at: performance.now(),
      playing: status === 'playing',
      speed,
    };
  }, [positionMs, status, speed]);

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    setReady(false);
    setFailed(false);
    resolveVideoStream(videoId)
      .then((url) => !cancelled && setSrc(url))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [videoId]);

  useEffect(() => {
    const timer = setInterval(() => {
      const video = videoRef.current;
      if (!video || video.readyState < 2) {
        return;
      }
      const c = clock.current;
      const expected = (c.posMs + (c.playing ? (performance.now() - c.at) * c.speed : 0)) / 1000;
      if (!c.playing) {
        video.pause();
        if (Math.abs(video.currentTime - expected) > 0.1) {
          video.currentTime = expected;
        }
        return;
      }
      const fix = driftCorrection(video.currentTime, expected, c.speed);
      if (fix.seekTo !== undefined) {
        video.currentTime = fix.seekTo;
      }
      video.playbackRate = fix.rate;
      if (video.paused) {
        void video.play().catch(() => undefined);
      }
    }, SYNC_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="relative mx-auto aspect-video w-full overflow-hidden rounded-lg border border-line bg-black">
      {src && !failed && (
        <video
          ref={videoRef}
          src={src}
          muted
          playsInline
          onLoadedData={() => setReady(true)}
          onError={() => setFailed(true)}
          className="h-full w-full object-contain"
        />
      )}
      {!ready && !failed && (
        <div className="absolute inset-0 flex items-center justify-center text-muted">
          <Loader2 className="h-6 w-6 animate-spin" />
        </div>
      )}
      {failed && (
        <p className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-muted">
          No video available for this track. Audio keeps playing.
        </p>
      )}
    </div>
  );
}
