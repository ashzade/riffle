import { useEffect, useState } from 'react';

/**
 * The single home of the reduced-motion question (ADR-0001 obligation 3).
 * One query string, one predicate, one hook, one convention class — consumers
 * never re-derive the preference themselves, and the stylesheet block in
 * index.css keys off MOTION_CONVENTION_CLASS to answer the CSS half.
 * Hand-written on purpose: the unused `motion` (framer-motion) dependency in
 * package.json is not, and must not become, this seam (e09 constraint).
 */
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** Class every animated surface in the reader path carries; index.css disables it under reduce. */
export const MOTION_CONVENTION_CLASS = 'riffle-motion';

/** Non-hook predicate for timing/behaviour branches (SSR-safe, matchMedia-less engines safe). */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** Reactive form for components that re-render on preference changes. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(REDUCED_MOTION_QUERY);
    setReduced(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return reduced;
}