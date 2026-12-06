import { useEffect, useState } from 'react';

export interface PlatformInfo {
  isMobileLayout: boolean;
  isAndroid: boolean;
  isLinuxDesktop: boolean;
}

const MOBILE_BREAKPOINT_QUERY = '(max-width: 767px)';

function detectUserAgentFlags(): Pick<PlatformInfo, 'isAndroid' | 'isLinuxDesktop'> {
  if (typeof navigator === 'undefined') {
    return { isAndroid: false, isLinuxDesktop: false };
  }
  const ua = navigator.userAgent;
  const isAndroid = /android/i.test(ua);
  const isLinuxDesktop = /linux/i.test(ua) && !isAndroid;
  return { isAndroid, isLinuxDesktop };
}

function readIsMobileViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(MOBILE_BREAKPOINT_QUERY).matches;
}

/** Detects responsive viewport breakpoint (< 768px) and host platform user agent. */
export function usePlatform(): PlatformInfo {
  const [isMobileLayout, setIsMobileLayout] = useState<boolean>(readIsMobileViewport);
  const [{ isAndroid, isLinuxDesktop }] = useState(detectUserAgentFlags);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia(MOBILE_BREAKPOINT_QUERY);
    const updateMatch = (event: MediaQueryListEvent) => {
      setIsMobileLayout(event.matches);
    };

    setIsMobileLayout(mediaQuery.matches);
    mediaQuery.addEventListener('change', updateMatch);
    return () => mediaQuery.removeEventListener('change', updateMatch);
  }, []);

  return { isMobileLayout, isAndroid, isLinuxDesktop };
}
