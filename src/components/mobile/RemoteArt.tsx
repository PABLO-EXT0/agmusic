import { Music2 } from 'lucide-react';
import { useState } from 'react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import type { RemoteArtKind } from '../../types';

interface RemoteArtProps {
  kind: RemoteArtKind;
  pluginId?: string;
  id?: string;
  className?: string;
  iconClassName?: string;
  alt?: string;
}

/** Album art fetched from the desktop (`GET /art`), with a placeholder when unavailable. */
export function RemoteArt({ kind, pluginId, id, className = '', iconClassName = 'h-4 w-4', alt = '' }: RemoteArtProps) {
  const artUrl = useRemoteControlStore((s) => s.artUrl);
  // Re-render when the connection state changes so a fresh URL is computed after reconnects.
  useRemoteControlStore((s) => s.status);
  const [failed, setFailed] = useState<string | null>(null);
  const url = artUrl(kind, { pluginId, id });
  const showImg = url !== null && failed !== url;
  return (
    <span
      className={`flex items-center justify-center overflow-hidden border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] ${className}`}
    >
      {showImg ? (
        <img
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
