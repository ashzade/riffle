// Story e07s01 — held keys and IME composition stop driving the deck.
//
// The contract for the navigator's deck-key decision is ONE exported pure
// predicate, shouldHandleDeckNavKey(event, targetTag), so it can be graded
// without a DOM and cannot silently regress (story spec R1/AC5). Every
// assertion below was proven to fail by re-introducing its defect on the
// implementation in place (e01s01 negative-test discipline); the mutation
// evidence lives in the story's verification record.
//
// Acceptance cases pinned here:
//   AC1 held ArrowRight/ArrowLeft advances one slide per press (repeat case)
//   AC2 isComposing=true moves nothing (composition case)
//   AC3 contenteditable keys neither move the deck nor get swallowed; the
//      input/textarea/select behavior is unchanged
//   AC4 the help-overlay branch of the handler is untouched (source pin)
//   AC5 this file is the contract: it fails on a re-introduced repeat leak,
//      a composing leak, or a contenteditable gap

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as FeedContainer from '../src/components/FeedContainer';

type Predicate = (event: { repeat: boolean; isComposing: boolean }, targetTag: string) => boolean;
const mod = FeedContainer as unknown as { shouldHandleDeckNavKey?: Predicate };
const predicate = (): Predicate => {
  assert.ok(typeof mod.shouldHandleDeckNavKey === 'function', 'shouldHandleDeckNavKey must be exported');
  return mod.shouldHandleDeckNavKey as Predicate;
};

/** Minimal event shape the predicate needs — a structural subset of KeyboardEvent. */
function keyEvent(overrides: { repeat?: boolean; isComposing?: boolean } = {}) {
  return { repeat: false, isComposing: false, ...overrides };
}

test('AC5/contract: a plain arrow key on a non-editable target is handled', () => {
  assert.equal(predicate()(keyEvent(), 'div'), true);
  assert.equal(predicate()(keyEvent(), ''), true); // no target tag (window/body edge)
});

test('AC1: a held key (event.repeat) never drives the deck', () => {
  assert.equal(predicate()(keyEvent({ repeat: true }), 'div'), false);
});

test('AC2: a key during IME composition (isComposing) never drives the deck', () => {
  assert.equal(predicate()(keyEvent({ isComposing: true }), 'div'), false);
});

test('AC3: a focused contenteditable target is treated as typing — keys not swallowed, deck not moved', () => {
  assert.equal(predicate()(keyEvent(), 'contenteditable'), false);
});

test('AC3: the pre-existing input/textarea/select guard behavior is unchanged', () => {
  for (const tag of ['input', 'textarea', 'select']) {
    assert.equal(predicate()(keyEvent(), tag), false, `${tag} must remain guarded`);
  }
});

// --- Handler wiring (R2): the one keydown handler must consult the predicate,
// once, before every branch. Graded at the source level, the pattern tests/
// diveDeeperDcr.test.ts established for handler wiring. ---

const FEED_CONTAINER_SRC = readFileSync(
  new URL('../src/components/FeedContainer.tsx', import.meta.url),
  'utf8',
);

test('R2: the typing guard routes through shouldHandleDeckNavKey', () => {
  assert.match(
    FEED_CONTAINER_SRC,
    /if \(!shouldHandleDeckNavKey\(/,
    'the handler must consult the predicate once (if (!shouldHandleDeckNavKey(...)))',
  );
  assert.doesNotMatch(
    FEED_CONTAINER_SRC,
    /\['input',\s*'textarea',\s*'select'\]\.includes\(targetTag\)/,
    'the old tagName-only guard must be gone — the predicate replaces it, not shadows it',
  );
  // Reviewer finding (r1, e07s01): presence pins alone would pass if the guard
  // moved after the help branch. R2 says "once, before every branch" — pin the
  // ordering too, so a reorder cannot sneak repeat/composing keys into
  // closeHelp()/deck dispatch.
  const guardAt = FEED_CONTAINER_SRC.indexOf('if (!shouldHandleDeckNavKey(');
  const helpAt = FEED_CONTAINER_SRC.indexOf('if (helpOverlayOpenRef.current) {');
  assert.ok(guardAt !== -1 && helpAt !== -1 && guardAt < helpAt,
    'the guard must sit before the help-overlay branch, not after it');
});

test('R2/AC3: the handler maps isContentEditable targets to the contenteditable tag', () => {
  // A real contenteditable region reports tagName 'div' — the predicate's
  // 'contenteditable' entry only bites if the handler normalizes the target
  // first. Found as a verify-work gap: the tagName-only computation made the
  // AC3 clause unreachable in a real browser.
  assert.match(
    FEED_CONTAINER_SRC,
    /isContentEditable\s*\?\s*'contenteditable'/,
    'the handler must map editable targets before consulting the predicate',
  );
});

test('AC4: the help-overlay branch of the keydown handler is unchanged', () => {
  // Anchor on the handler's own branch (openHelp's early-return guard also
  // reads helpOverlayOpenRef, so a bare indexOf would pin the wrong site).
  assert.match(
    FEED_CONTAINER_SRC,
    /if \(helpOverlayOpenRef\.current\) \{\s*if \(e\.key === 'Escape' \|\| e\.key === 'ArrowLeft'\)/,
    'Escape/ArrowLeft must still close help inside the keydown handler',
  );
});