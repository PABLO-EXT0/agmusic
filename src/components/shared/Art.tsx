import { useEffect, useState } from 'react';

export interface ArtProps {
  src: string;
  alt: string;
  loading?: 'lazy' | 'eager';
  className?: string;
  onError?: () => void;
}

/** True for YouTube-sourced thumbnails, which are 16:9 frames letterboxed with black bars. */
export function isYoutubeThumb(url: string): boolean {
  return /ytimg\.com|img\.youtube\.com/.test(url);
}

/**
 * Artwork image wrapper: shimmer placeholder until loaded, fade-in on load, and optional
 * bar-trimming crop (see `html[data-art-crop]`) applied only to YouTube-sourced thumbnails.
 * The parent is expected to be `overflow-hidden`.
 */
export function Art({ src, alt, loading = 'lazy', className, onError }: ArtProps) {
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
  }, [src]);

  return (
    <span className="relative block h-full w-full">
      {!loaded && <span aria-hidden="true" className="sk absolute inset-0" />}
      <img
        src={src}
        alt={alt}
        loading={loading}
        data-yt={isYoutubeThumb(src) ? '1' : '0'}
        data-loaded={loaded ? '1' : '0'}
        onLoad={() => setLoaded(true)}
        onError={() => {
          setLoaded(true);
          onError?.();
        }}
        ref={(el) => {
          if (el?.complete && el.naturalWidth > 0 && !loaded) {
            setLoaded(true);
          }
        }}
        className={`art-img ${className ?? 'h-full w-full object-cover'}`}
      />
    </span>
  );
}
