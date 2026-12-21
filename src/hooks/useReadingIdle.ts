import { useCallback, useEffect, useRef, useState } from 'react';

export const READING_IDLE_MS = 2000;

/**
 * Tracks whether the reader has been still long enough (~2s) to soften the
 * bottom bar chrome. Any touch, click, scroll, wheel, or key interaction
 * restores the chrome immediately and restarts the timer.
 */
export function useReadingIdle(resetKey: string | number, idleMs: number = READING_IDLE_MS) {
  const [isReading, setIsReading] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleIdle = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    timerRef.current = setTimeout(() => {
      setIsReading(true);
      timerRef.current = null;
    }, idleMs);
  }, [idleMs]);

  const restore = useCallback(() => {
    setIsReading((prev) => (prev ? false : prev));
    scheduleIdle();
  }, [scheduleIdle]);

  useEffect(() => {
    setIsReading(false);
    scheduleIdle();
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [resetKey, scheduleIdle]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onActivity = () => restore();
    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'touchstart',
      'touchmove',
      'wheel',
      'keydown',
      'focusin',
      'scroll',
    ];

    for (const event of events) {
      window.addEventListener(event, onActivity, { passive: true, capture: true });
    }

    return () => {
      for (const event of events) {
        window.removeEventListener(event, onActivity, { capture: true });
      }
    };
  }, [restore]);

  return { isReading, restore };
}
