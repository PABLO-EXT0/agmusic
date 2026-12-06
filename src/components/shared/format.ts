import type { AudioStream } from '../../types';

/** Formats a millisecond timestamp or duration as `m:ss`. */
export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '0:00';
  }
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

/** Formats a resolved audio stream into a crisp codec/bitrate badge label. */
export function formatStreamQualityBadge(stream?: AudioStream | null): string | null {
  if (!stream) {
    return null;
  }
  const mime = (stream.mimeType || '').toLowerCase();
  const url = (stream.url || '').toLowerCase();
  if (mime.includes('flac') || url.includes('.flac')) {
    return stream.bitrate > 500 ? `FLAC · ${stream.bitrate} kbps` : 'FLAC';
  }
  if (mime.includes('alac') || url.includes('.alac')) {
    return 'ALAC';
  }
  if (mime.includes('wav')) {
    return 'WAV';
  }
  if (stream.bitrate >= 300) {
    return `${stream.bitrate} kbps`;
  }
  if (stream.bitrate >= 220) {
    return `${stream.bitrate} kbps`;
  }
  if (mime.includes('opus')) {
    return stream.bitrate > 0 ? `Opus · ${stream.bitrate} kbps` : 'Opus';
  }
  if (mime.includes('mp4') || mime.includes('aac')) {
    return stream.bitrate > 0 ? `AAC · ${stream.bitrate} kbps` : 'AAC';
  }
  if (mime.includes('mpeg') || mime.includes('mp3')) {
    return stream.bitrate > 0 ? `MP3 · ${stream.bitrate} kbps` : 'MP3';
  }
  return stream.bitrate > 0 ? `${stream.bitrate} kbps` : 'Audio';
}

/** Returns true when a bitrate/mime represents lossless or high-bitrate audio (>= 256 kbps or FLAC/ALAC). */
export function isLosslessOrHighQuality(
  mimeType?: string,
  bitrate?: number,
): boolean {
  const mime = (mimeType || '').toLowerCase();
  if (mime.includes('flac') || mime.includes('alac') || mime.includes('wav')) {
    return true;
  }
  return typeof bitrate === 'number' && bitrate >= 256;
}
