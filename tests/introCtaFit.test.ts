// story: intro-badges-first — mobile intro badges precede the CTA, which still fits the
// viewport; the Saved chrome hides only while the intro row is the active
// snap row. Source-level pins (repo has no DOM harness); runtime fit is
// verified by Playwright screenshots in the verification step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const INTRO_SRC = readFileSync(new URL('../src/components/cards/IntroCard.tsx', import.meta.url), 'utf8');
const FEED_SRC = readFileSync(new URL('../src/components/FeedContainer.tsx', import.meta.url), 'utf8');
const APP_SRC = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

test('intro-badges-first: mobile bottom block renders the badges before the CTA', () => {
  const mobileAt = INTRO_SRC.lastIndexOf('snap-start shrink-0 overflow-hidden');
  const section = INTRO_SRC.slice(mobileAt);
  const ctaAt = section.indexOf('Start scrolling');
  const badgeAt = section.indexOf('Human-written, no AI summaries');
  assert.ok(ctaAt > -1 && badgeAt > -1, 'mobile CTA and badges present');
  assert.ok(badgeAt < ctaAt, 'badges precede the CTA in the mobile branch');
  // The wide branch (before the mobile section) keeps its CTA-first order.
  const wideAt = INTRO_SRC.indexOf('Start scrolling');
  assert.ok(wideAt < mobileAt, 'wide branch untouched above the mobile section');
});

test('intro-cta-fit: FeedContainer reports intro visibility from the active row, not mounting', () => {
  assert.ok(FEED_SRC.includes('onIntroVisibilityChange?: (visible: boolean) => void'));
  assert.ok(
    FEED_SRC.includes('Boolean(showIntroRow) && activeTopicIndex === INTRO_ROW_INDEX'),
    'visibility is gated on the snapped row (INTRO_ROW_INDEX), not showIntroRow alone'
  );
});

test('intro-cta-fit: App hides the Saved chrome only while the intro is visible', () => {
  assert.ok(APP_SRC.includes('onIntroVisibilityChange={setIsIntroVisible}'));
  assert.ok(APP_SRC.includes('!isIntroVisible &&'), 'chrome gate uses live intro visibility');
  assert.ok(!APP_SRC.includes('!cadence.shouldShowIntro &&'), 'chrome must not be gated on shouldShowIntro (mounted, not visible)');
  // Drawer and save wiring untouched by the gate.
  assert.ok(APP_SRC.includes('<SavedDrawer'), 'SavedDrawer still rendered');
  assert.ok(APP_SRC.includes('onSaveToggle={handleSaveToggle}'));
});
