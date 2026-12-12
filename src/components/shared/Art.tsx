import { useLayoutEffect, useRef, useState } from 'react';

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
 * The crop is clipped by the wrapper's own square-ish overflow-hidden box.
 */
export function Art({ src, alt, loading = 'lazy', className, onError }: ArtProps) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const loaded = loadedSrc === src;
  const yt = isYoutubeThumb(src);
  const boxRef = useRef<HTMLSpanElement>(null);
  const [square, setSquare] = useState(false);

  // Crop only applies inside a roughly square box (the 4:3 thumbnail frame); wide hero frames are left alone.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => {
      const { width, height } = box.getBoundingClientRect();
      setSquare(width > 0 && height > 0 && Math.abs(width / height - 1) < 0.1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [src]);

  return (
    <span
      key={src}
      ref={boxRef}
      data-square={square ? '' : undefined}
      data-art-box={yt ? '1' : '0'}
      className="relative block h-full w-full overflow-hidden"
    >
      {!loaded && <span aria-hidden="true" className="sk absolute inset-0" />}
      <img
        src={src}
        alt={alt}
        loading={loading}
        data-yt={yt ? '1' : '0'}
        data-loaded={loaded ? '1' : '0'}
        onLoad={() => setLoadedSrc(src)}
        onError={() => {
          setLoadedSrc(src);
          onError?.();
        }}
        ref={(el) => {
          if (el?.complete && el.naturalWidth > 0) {
            setLoadedSrc(src);
          }
        }}
        className={`art-img ${className ?? 'h-full w-full object-cover'}`}
      />
    </span>
  );
}
