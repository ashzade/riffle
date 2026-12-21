import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const repo = new URL('..', import.meta.url);
const readSrc = (p: string): string => readFileSync(new URL(p, repo), 'utf8');

test('useReadingIdle softens after ~2 seconds and restores on interaction', () => {
  const src = readSrc('src/hooks/useReadingIdle.ts');
  assert.match(src, /READING_IDLE_MS\s*=\s*2000/, 'idle timeout must be ~2 seconds');
  for (const event of ['pointerdown', 'touchstart', 'touchmove', 'wheel', 'keydown', 'scroll']) {
    assert.ok(src.includes(`'${event}'`), `useReadingIdle must restore on ${event}`);
  }
  assert.ok(src.includes('passive: true'), 'activity listeners must stay passive');
});

test('FooterProgressHairline replaces dots and counter with an accessible progressbar', () => {
  const src = readSrc('src/components/FooterProgressHairline.tsx');
  assert.ok(src.includes('role="progressbar"'), 'hairline must expose progressbar role');
  assert.ok(src.includes('aria-valuemin={1}') && src.includes('aria-valuemax={safeTotal}') && src.includes('aria-valuenow={safeCurrent}'));
  assert.ok(src.includes('opacity-0 scale-0'), 'leading bead fades out while reading');
  assert.ok(src.includes('riffle-motion'), 'animations obey reduced-motion convention class');
});

test('TopicCardFooter and WideCardFooter share the hairline, quiet controls, single solid CTA, and reading state', () => {
  const mobile = readSrc('src/components/TopicCardFooter.tsx');
  const wide = readSrc('src/components/WideCardFooterControls.tsx');

  for (const [name, src] of [['TopicCardFooter', mobile], ['WideCardFooter', wide]] as const) {
    assert.ok(src.includes('FooterProgressHairline'), `${name} must render FooterProgressHairline`);
    assert.ok(src.includes('useReadingIdle'), `${name} must wire useReadingIdle`);
    assert.ok(src.includes("data-reading-state={isReading ? 'reading' : 'rest'}"), `${name} must expose reading state`);
    assert.ok(src.includes('bg-[#E8EFEA] text-[#18623D]'), `${name} CTA must soften to tinted green while reading`);
    assert.ok(src.includes('bg-[#18623D] text-white'), `${name} CTA must be solid deep green at rest`);
    assert.doesNotMatch(src, /role="tablist"/, `${name} must not render legacy dot tablist`);
    assert.doesNotMatch(src, /border-t(?![-\w])/, `${name} must replace the divider border-t with the hairline`);
  }

  // Preserved accessibility / no-drag probe labels
  assert.ok(mobile.includes('aria-label="Go to previous slide"'));
  assert.ok(mobile.includes('title="Skip to the next topic"'));
  assert.doesNotMatch(mobile, /ArrowDown|ArrowRight/, 'mobile footer keeps borderless Skip and icon-free Next');
  assert.doesNotMatch(wide, /ArrowDown|ArrowRight/, 'wide footer keeps borderless Skip and icon-free Next');
});
