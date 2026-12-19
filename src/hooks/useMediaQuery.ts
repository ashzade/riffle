/**
 * useMediaQuery — the breakpoint seam for render-decision branches (ADR-0015).
 *
 * Mirrors the useReducedMotion seam pattern (e09): hand-written, no new
 * dependency, SSR-safe. The useState initializer reads matchMedia, so server
 * renders and tests can pin a breakpoint by stubbing `window.matchMedia`
 * (house pattern, tests/motionSeam.test.ts); the effect subscribes to changes
 * in the browser. Without a window — or without matchMedia on it — the query
 * never matches, so a caller gating a breakpoint on this falls back to its
 * narrowest render path (the shipped mobile behavior for the topic picker).
 */

import { useEffect, useState } from 'react';

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent): void => setMatches(event.matches);
    setMatches(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}
