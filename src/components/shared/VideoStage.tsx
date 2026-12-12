import { Film, Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { useSettingsStore } from '../../stores/useSettingsStore';

interface VideoStageProps {
  className?: string;
}

/**
 * Renders the active track's live video feed:
 * - `mode === 'mjpeg'` (Linux WebKitGTK): continuous fetch-to-canvas MJPEG decoder with img fallback
 * - `mode === 'mp4'` (Windows & Android): `<video muted playsInline>` synced to playback position
 */
export function VideoStage({ className = '' }: VideoStageProps) {
  const playback = usePlayerStore((s) => s.playback);
  const videoInfo = usePlayerStore((s) => s.videoInfo);
  const videoLoading = usePlayerStore((s) => s.videoLoading);
  const videoError = usePlayerStore((s) => s.videoError);
  const setMediaMode = usePlayerStore((s) => s.setMediaMode);
  const playbackSpeed = useSettingsStore((s) => s.playbackSpeed);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastSyncSampleRef = useRef<{ posMs: number; atMs: number }>({
    posMs: 0,
    atMs: 0,
  });
  const [streamError, setStreamError] = useState<string | null>(null);

  const track = playback.currentTrack;
  const isPlaying = playback.status === 'playing';
  const canDecodeCanvas = typeof createImageBitmap === 'function';

  useEffect(() => {
    setStreamError(null);
  }, [videoInfo?.url]);

  useEffect(() => {
    lastSyncSampleRef.current = {
      posMs: playback.positionMs,
      atMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    };
  }, [playback.positionMs, playback.status]);

  // Linux WebKitGTK: decode MJPEG multipart stream via fetch() + ReadableStream onto <canvas>.
  useEffect(() => {
    if (videoInfo?.mode !== 'mjpeg' || !videoInfo.url || !canDecodeCanvas || !isPlaying) {
      return;
    }

    const controller = new AbortController();
    let streamUrl = videoInfo.url;
    try {
      const parsed = new URL(videoInfo.url);
      parsed.searchParams.set(
        'start_ms',
        String(Math.max(0, Math.round(lastSyncSampleRef.current.posMs))),
      );
      streamUrl = parsed.toString();
    } catch {
      // Keep original URL if relative or malformed.
    }

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(streamUrl, { signal: controller.signal });
        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}`);
        }
        const reader = res.body.getReader();
        let buffer = new Uint8Array(0);
        let drawing = false;

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done || cancelled) {
            break;
          }
          if (!value || value.length === 0) {
            continue;
          }

          const merged = new Uint8Array(buffer.length + value.length);
          merged.set(buffer, 0);
          merged.set(value, buffer.length);
          buffer = merged;

          // Extract complete JPEG frames marked by SOI (0xFF 0xD8) .. EOI (0xFF 0xD9).
          let latestFrame: Uint8Array | null = null;
          while (buffer.length >= 4) {
            let soi = -1;
            for (let i = 0; i < buffer.length - 1; i++) {
              if (buffer[i] === 0xff && buffer[i + 1] === 0xd8) {
                soi = i;
                break;
              }
            }
            if (soi < 0) {
              buffer = buffer.slice(-1);
              break;
            }
            if (soi > 0) {
              buffer = buffer.subarray(soi);
            }
            let eoi = -1;
            for (let i = 2; i < buffer.length - 1; i++) {
              if (buffer[i] === 0xff && buffer[i + 1] === 0xd9) {
                eoi = i + 2;
                break;
              }
            }
            if (eoi < 0) {
              break;
            }
            latestFrame = buffer.slice(0, eoi);
            buffer = buffer.subarray(eoi);
          }

          if (latestFrame && !drawing && !cancelled) {
            drawing = true;
            const frameCopy = new Uint8Array(latestFrame);
            const blob = new Blob([frameCopy.buffer], { type: 'image/jpeg' });
            void createImageBitmap(blob)
              .then((bitmap) => {
                const canvas = canvasRef.current;
                if (!cancelled && canvas) {
                  if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
                    canvas.width = bitmap.width;
                    canvas.height = bitmap.height;
                  }
                  const ctx = canvas.getContext('2d');
                  if (ctx) {
                    ctx.drawImage(bitmap, 0, 0);
                  }
                }
                bitmap.close();
              })
              .catch(() => {})
              .finally(() => {
                drawing = false;
              });
          }
        }
      } catch (err) {
        if (!cancelled && (err as { name?: string })?.name !== 'AbortError') {
          setStreamError('Video feed disconnected');
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [videoInfo?.mode, videoInfo?.url, canDecodeCanvas, isPlaying]);

  // Synchronize <video> play/pause, rate, and extrapolated timecode without 1s seek thrashing.
  useEffect(() => {
    const el = videoRef.current;
    if (!el || videoInfo?.mode !== 'mp4') {
      return;
    }

    el.playbackRate = playbackSpeed;

    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsedSinceSampleMs = isPlaying
      ? Math.max(0, nowMs - lastSyncSampleRef.current.atMs) * playbackSpeed
      : 0;
    const expectedSeconds = Math.max(
      0,
      (lastSyncSampleRef.current.posMs + elapsedSinceSampleMs) / 1000,
    );

    if (
      el.readyState >= 1 &&
      !el.seeking &&
      Math.abs(el.currentTime - expectedSeconds) > 2.0
    ) {
      try {
        el.currentTime = expectedSeconds;
      } catch {
        // Ignore seek errors before buffer is ready.
      }
    }

    if (isPlaying) {
      if (el.paused) {
        void el.play().catch(() => {});
      }
    } else if (!el.paused) {
      el.pause();
    }
  }, [
    videoInfo?.mode,
    videoInfo?.url,
    isPlaying,
    playback.positionMs,
    playbackSpeed,
  ]);

  if (!track) {
    return (
      <div
        className={`flex aspect-video w-full flex-col items-center justify-center rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0A0A09] px-4 text-center ${className}`}
      >
        <Film className="mb-2 h-5 w-5 text-[#6D685E]" strokeWidth={1.5} />
        <p className="text-xs text-[#A09A8E]">Start a track to watch its video feed</p>
      </div>
    );
  }

  if (videoLoading) {
    return (
      <div
        className={`flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0A0A09] px-4 text-center ${className}`}
      >
        <Loader2
          className="h-5 w-5 animate-spin text-[#D4AF6A]"
          strokeWidth={1.5}
        />
        <p className="text-xs font-medium text-[#A09A8E]">
          Resolving video stream
        </p>
      </div>
    );
  }

  const effectiveError = videoError ?? streamError;
  if (effectiveError || !videoInfo) {
    return (
      <div
        className={`flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0A0A09] px-4 text-center ${className}`}
      >
        <p className="max-w-xs text-xs text-[#A09A8E]">
          {effectiveError ?? 'Video stream unavailable for this track'}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void setMediaMode('video')}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[rgba(244,241,234,0.12)] bg-[#1C1B18] px-3 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E]"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>Retry</span>
          </button>
          <button
            type="button"
            onClick={() => void setMediaMode('song', false)}
            className="inline-flex h-8 items-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 text-xs font-medium text-[#A09A8E] transition-colors hover:text-[#F4F1EA]"
          >
            Back to Song
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative aspect-video w-full overflow-hidden rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0A0A09] ${className}`}
    >
      {videoInfo.mode === 'mjpeg' ? (
        canDecodeCanvas ? (
          <canvas
            ref={canvasRef}
            aria-label={`${track.title} video`}
            className="h-full w-full object-contain"
          />
        ) : (
          <img
            src={videoInfo.url}
            alt={`${track.title} video`}
            onError={() => setStreamError('Video feed disconnected')}
            className="h-full w-full object-contain"
          />
        )
      ) : (
        <video
          ref={videoRef}
          src={videoInfo.url}
          muted
          playsInline
          preload="auto"
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            const targetSeconds = Math.max(0, playback.positionMs / 1000);
            if (!el.seeking && Math.abs(el.currentTime - targetSeconds) > 1.0) {
              el.currentTime = targetSeconds;
            }
            if (isPlaying) {
              void el.play().catch(() => {});
            }
          }}
          onCanPlay={(e) => {
            if (isPlaying && e.currentTarget.paused) {
              void e.currentTarget.play().catch(() => {});
            }
          }}
          onError={() => setStreamError('Unable to decode MP4 video stream')}
          className="h-full w-full object-contain"
        />
      )}
    </div>
  );
}
