// story: e07s03 — the deck-open record names the input modality through the
// nav-map path. tests/diveDeeperDcr.test.ts covers the service contract; this
// file covers the routing: a keyboard advance must record 'keyboard' while the
// pointer-button, report, restore and swipe paths keep theirs (the epic
// constraint — pointer and programmatic advancement are unchanged).
//
// The repo has no DOM test harness, so per the e09 source-level contract
// pattern this file is two layers:
//   1. Behavioural, on the pure seam deckOpenTriggerForAdvance — the exact
//      function the routing uses to name the trigger.
//   2. Structural, on the source — the wiring from FeedContainer's keydown
//      through the nav map into TopicRow's reportDeepDiveProgress. These
//      cannot prove a React render works; they pin that the origin parameter
//      is actually carried, which is the class of bug this story fixes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { deckOpenTriggerForAdvance } from '../src/services/telemetryService';

const FEED_SRC = readFileSync(new URL('../src/components/FeedContainer.tsx', import.meta.url), 'utf8');
const TOPIC_ROW_SRC = readFileSync(new URL('../src/components/TopicRow.tsx', import.meta.url), 'utf8');

test('e07s03: the pure seam names the modality — keyboard advance is keyboard, everything else is button', () => {
  assert.equal(deckOpenTriggerForAdvance('keyboard'), 'keyboard');
  assert.equal(deckOpenTriggerForAdvance(), 'button', 'no origin = the pointer footer tap');
  // React call sites hand the handler an event object (onClick passes it); any
  // value that is not exactly 'keyboard' must keep the 2026-11-25 meaning.
  assert.equal(deckOpenTriggerForAdvance('button' as 'keyboard' | undefined), 'button');
});

test("e07s03: FeedContainer's keyboard dispatch calls nav.next with the keyboard origin", () => {
  // The ArrowRight branch is the only keyboard entry into the nav map; the
  // dispatch region sits inside the single window keydown handler (the e07s01
  // deck-nav guard region).
  const guardAt = FEED_SRC.indexOf('shouldHandleDeckNavKey(e, targetTag)');
  const nextCall = FEED_SRC.indexOf("nav.next('keyboard')");
  assert.ok(guardAt > -1, 'anchor: the deck-nav guard exists (e07s01)');
  assert.ok(nextCall > guardAt, 'the keyboard origin must ride inside the guarded dispatch region');
  // The nav map type must accept the origin parameter, or the call is a type
  // error — pin the registered signature.
  assert.ok(
    /next:\s*\(origin\?: 'keyboard'\) => void/.test(FEED_SRC),
    'the nav map entry accepts the optional keyboard origin'
  );
});

test('e07s03: TopicRow carries the origin into the deck-open record', () => {
  const handler = TOPIC_ROW_SRC.indexOf('const handleFooterNextFact = useCallback');
  assert.ok(handler > -1, 'anchor: handleFooterNextFact exists');
  const report = TOPIC_ROW_SRC.indexOf('deckOpenTriggerForAdvance(origin)', handler);
  assert.ok(report > handler, 'the footer-next handler names the trigger via the pure seam');
  // The DCR consequence must sit next to the routing, not only in the spec —
  // the metric owner reads the diff.
  const dcrNote = TOPIC_ROW_SRC.indexOf('DCR rises', handler);
  assert.ok(dcrNote > -1 && dcrNote - handler < 2000, 'the DCR-consequence note lives next to the routing');
  // The stale "button covers both non-swipe advance paths" comment must be
  // gone — the keyboard path no longer records 'button'.
  assert.ok(
    !TOPIC_ROW_SRC.includes("'button' covers both non-swipe advance paths"),
    'the pre-e07s03 comment claiming both paths are button is stale'
  );
});

test('e07s03: the nav map still registers the same handler for pointer and keyboard', () => {
  // One registration site (onRegisterHorizontalNav) — pointer footer taps and
  // the keyboard dispatch share handleFooterNextFact; the origin parameter is
  // the only difference. Splitting the registration would fork the advance
  // logic; pinning the single registration keeps the epic constraint (pointer
  // and programmatic advancement unchanged).
  const registrations = TOPIC_ROW_SRC.match(/next: handleFooterNextFact/g) ?? [];
  assert.equal(registrations.length, 1, 'exactly one nav-map registration for next');
});