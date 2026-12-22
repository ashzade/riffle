import { useEffect, useState } from 'react';

export type LayoutMode = 'mobile' | 'tablet-portrait' | 'tablet' | 'desktop';

export interface LayoutInfo {
  mode: LayoutMode;
  width: number;
  height: number;
  /** True for tablet landscape (768–1199px landscape) and desktop (1200px+) */
  isWide: boolean;
  isDesktop: boolean;
  isTabletLandscape: boolean;
  /** True for tablet portrait (768–1199px width with height > width) */
  isTabletPortrait: boolean;
  /** Below 1100px wide while in wide-screen mode (used to stack Intro & Loading) */
  isStackedWide: boolean;
  isCoarsePointer: boolean;
}

function computeLayoutInfo(): LayoutInfo {
  if (typeof window === 'undefined') {
    return {
      mode: 'desktop',
      width: 1440,
      height: 900,
      isWide: true,
      isDesktop: true,
      isTabletLandscape: false,
      isTabletPortrait: false,
      isStackedWide: false,
      isCoarsePointer: false,
    };
  }

  const width = window.innerWidth;
  const height = window.innerHeight;
  const isCoarsePointer = Boolean(window.matchMedia?.('(pointer: coarse)').matches);

  let mode: LayoutMode;
  if (width >= 1200) {
    mode = 'desktop';
  } else if (width >= 768) {
    mode = width >= height ? 'tablet' : 'tablet-portrait';
  } else {
    mode = 'mobile';
  }

  const isWide = mode === 'tablet' || mode === 'desktop';

  return {
    mode,
    width,
    height,
    isWide,
    isDesktop: mode === 'desktop',
    isTabletLandscape: mode === 'tablet',
    isTabletPortrait: mode === 'tablet-portrait',
    isStackedWide: isWide && width < 1100,
    isCoarsePointer,
  };
}

export function useLayoutMode(): LayoutInfo {
  const [info, setInfo] = useState<LayoutInfo>(computeLayoutInfo);

  useEffect(() => {
    const update = () => {
      setInfo(computeLayoutInfo());
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return info;
}
