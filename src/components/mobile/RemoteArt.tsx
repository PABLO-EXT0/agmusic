import { Music2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import type { RemoteArtKind } from '../../types';
import { Art } from '../shared/Art';

interface RemoteArtProps {
  kind: RemoteArtKind;
  pluginId?: string;
  id?: string;
  className?: string;
  iconClassName?: string;
  alt?: string;
}

/** Album art fetched from the desktop (`GET /art` with a bearer header, shown via blob URL), with a placeholder when unavailable. */
export function RemoteArt({ kind, pluginId, id, className = '', iconClassName = 'h-4 w-4', alt = '' }: RemoteArtProps) {
  const fetchArt = useRemoteControlStore((s) => s.fetchArt);
  // Re-fetch when the connection state changes so art is retried after reconnects.
  const status = useRemoteControlStore((s) => s.status);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    void fetchArt(kind, { pluginId, id }).then((u) => {
      // Blob URLs are cached and revoked by the client on disconnect.
      if (!cancelled) {
        setUrl(u);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [fetchArt, kind, pluginId, id, status]);
  const [failed, setFailed] = useState<string | null>(null);
  const showImg = url !== null && failed !== url;
  return (
    <span
      className={`flex items-center justify-center overflow-hidden border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] ${className}`}
    >
      {showImg ? (
        <Art
          src={url}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(url)}
          className="h-full w-full object-cover"
        />
      ) : (
        <Music2 className={`${iconClassName} text-[#6D685E]`} strokeWidth={1.5} />
      )}
    </span>
  );
}
