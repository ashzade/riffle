// Story e09s01 task 1 — the motion seam answers the preference question in one place.
// Tests the public interface: the predicate, the exported query/class constants, and the
// SSR-safe boundary. The stub replaces the browser boundary (matchMedia) only.
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  REDUCED_MOTION_QUERY,
  MOTION_CONVENTION_CLASS,
  prefersReducedMotion,
} from '../src/hooks/useReducedMotion.ts';

type MatchMediaStub = {
  matches: boolean;
  addEventListener: () => void;
  removeEventListener: () => void;
};

const originalWindow = (globalThis as { window?: unknown }).window;

function stubWindow(matches: boolean): void {
  const mql: MatchMediaStub = {
    matches,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as { window?: unknown }).window = {
    matchMedia: (query: string) => {
      assert.equal(query, REDUCED_MOTION_QUERY, 'the seam must ask the canonical query');
      return mql;
    },
  };
}

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    (globalThis as { window?: unknown }).window = originalWindow;
  }
});

describe('prefersReducedMotion', () => {
  it('is true when the media query matches', () => {
    stubWindow(true);
    assert.equal(prefersReducedMotion(), true);
  });

  it('is false when the media query does not match', () => {
    stubWindow(false);
    assert.equal(prefersReducedMotion(), false);
  });

  it('is false when there is no window (SSR-safe)', () => {
    delete (globalThis as { window?: unknown }).window;
    assert.equal(prefersReducedMotion(), false);
  });

  it('is false when matchMedia is unavailable (older engines)', () => {
    (globalThis as { window?: unknown }).window = {};
    assert.equal(prefersReducedMotion(), false);
  });
});

describe('seam constants', () => {
  it('names the canonical media query exactly once', () => {
    assert.equal(REDUCED_MOTION_QUERY, '(prefers-reduced-motion: reduce)');
  });

  it('exports the convention class the stylesheet block disables', () => {
    assert.equal(MOTION_CONVENTION_CLASS, 'riffle-motion');
  });
});