import { Film, Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { useSettingsStore } from '../../stores/useSettingsStore';

interface VideoStageProps {
  className?: string;
}

/**
 * Renders the active track's live video feed:
 * - `mode === 'mjpeg'` (Linux WebKitGTK): continuous `<img>` MJPEG stream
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
  const [streamError, setStreamError] = useState<string | null>(null);

  const track = playback.currentTrack;
  const isPlaying = playback.status === 'playing';

  useEffect(() => {
    setStreamError(null);
  }, [videoInfo?.url]);

  // Synchronize <video> play/pause, rate, and timecode with Rust audio playback state.
  useEffect(() => {
    const el = videoRef.current;
    if (!el || videoInfo?.mode !== 'mp4') {
      return;
    }

    el.playbackRate = playbackSpeed;

    const targetSeconds = Math.max(0, playback.positionMs / 1000);
    if (el.readyState >= 1 && Math.abs(el.currentTime - targetSeconds) > 0.65) {
      try {
        el.currentTime = targetSeconds;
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
        className={`flex aspect-video w-full flex-col items-center justify-center rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#0A0A09] px-4 text-center ${className}`}
      >
        <Film className="mb-2 h-5 w-5 text-[#6D685E]" strokeWidth={1.5} />
        <p className="text-xs text-[#A09A8E]">Start a track to watch its video feed</p>
      </div>
    );
  }

  if (videoLoading) {
    return (
      <div
        className={`flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#0A0A09] px-4 text-center ${className}`}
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
        className={`flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#0A0A09] px-4 text-center ${className}`}
      >
        <p className="max-w-xs text-xs text-[#A09A8E]">
          {effectiveError ?? 'Video stream unavailable for this track'}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void setMediaMode('video')}
            className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.12)] bg-[#1C1B18] px-3 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E]"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>Retry</span>
          </button>
          <button
            type="button"
            onClick={() => void setMediaMode('song', false)}
            className="inline-flex h-8 items-center rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 text-xs font-medium text-[#A09A8E] transition-colors hover:text-[#F4F1EA]"
          >
            Back to Song
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative aspect-video w-full overflow-hidden rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#0A0A09] ${className}`}
    >
      {videoInfo.mode === 'mjpeg' ? (
        <img
          src={videoInfo.url}
          alt={`${track.title} video`}
          onError={() => setStreamError('Video feed disconnected')}
          className="h-full w-full object-contain"
        />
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
            if (Math.abs(el.currentTime - targetSeconds) > 0.5) {
              el.currentTime = targetSeconds;
            }
            if (isPlaying) {
              void el.play().catch(() => {});
            }
          }}
          onError={() => setStreamError('Unable to decode MP4 video stream')}
          className="h-full w-full object-contain"
        />
      )}
    </div>
  );
}
