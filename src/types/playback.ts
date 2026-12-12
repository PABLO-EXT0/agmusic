import type { AudioStream, Track } from './media';

/** Current audio engine status (`agmusic_plugin_api::PlaybackStatus`). */
export type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

/** Queue repeat mode (`agmusic_plugin_api::RepeatMode`). */
export type RepeatMode = 'off' | 'all' | 'one';

/** Full player state synchronized from the Rust core (`agmusic_plugin_api::PlaybackState`). */
export interface PlaybackState {
  status: PlaybackStatus;
  currentTrack?: Track;
  currentStream?: AudioStream;
  positionMs: number;
  durationMs: number;
  volume: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
  queue: Track[];
  queueIndex?: number;
  error?: string;
}

/** Sleep timer scheduling mode synchronized with the Rust audio controller. */
export type SleepTimerMode = 'off' | { minutes: number } | 'endOfTrack';

/** Current sleep timer configuration and remaining countdown seconds. */
export interface SleepTimerState {
  mode: SleepTimerMode;
  remainingSeconds?: number;
}
