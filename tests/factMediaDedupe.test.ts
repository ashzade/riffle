import test from 'node:test';
import assert from 'node:assert/strict';

import { cleanCard } from '../server/contentPool.js';
import { RiffleCard, RiffleFact } from '../server/types.js';
import { applyTextOnlyFallback, MediaCadenceTarget } from '../src/utils/mediaCadence.js';

/**
 * Regression test for the per-fact media dedupe rule (docs/mixed-media.md §3.3):
 * an image may repeat on a NON-ADJACENT card (every card should carry an
 * image; text-only is the last resort), but must NOT repeat the asset shown by
 * the immediately preceding rendered card (hook, then facts in deck order) —
 * TopicRow suppresses exactly that case at render time.
 */

const IMG = (name: string) =>
  `https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/${name}.jpg/800px-${name}.jpg`;

// Distinct sentences (the content-overlap filter in standardizeFacts drops
// near-duplicate fact text, so every sentence must share little with the others).
const SENTENCES = [
  'The treaty was signed in spring after two years of stalled negotiations between the three empires.',
  'Archaeologists recovered the bronze fragments from a flooded cellar near the old harbor wall.',
  'A census taken a decade later counted nearly four times as many households in the district.',
  'The harbor chart marks a second lighthouse that appears on no later map of the coast.',
  'Merchants paid a flat toll in silver, and the ledger records every passing vessel by name.',
  'The final garrison withdrew at dawn, leaving the gate keys embedded in the doorframe.',
];

let factSeq = 0;
function buildFact(imageUrl?: string, sentenceIndex?: number): RiffleFact {
  factSeq += 1;
  return {
    id: `test_fact_${factSeq}`,
    title: `Detail ${factSeq} of the dedupe topic`,
    text: SENTENCES[sentenceIndex ?? 0],
    focusTag: 'FACT',
    ...(imageUrl
      ? { mediaUrl: imageUrl, mediaType: 'image' as const, mediaTier: 4 as const }
      : { mediaType: 'text_dominant' as const }),
  };
}

function buildCard(hookImage: string | undefined, facts: RiffleFact[]): RiffleCard {
  return {
    id: 'test_dedupe_card',
    title: 'Test Topic For Media Dedupe',
    sourceUrl: 'https://en.wikipedia.org/wiki/Test_Topic_For_Media_Dedupe',
    imageUrl: hookImage,
    mediaType: hookImage ? 'image' : 'text_dominant',
    mediaTier: 4,
    mediaSource: 'Wikimedia Commons',
    hookSection: {
      title: 'Test Topic For Media Dedupe',
      rawText:
        'The opening hook describes the subject in a distinctive way that overlaps with none of the fact details below.',
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      parentCategory: 'Category:History',
    },
    facts,
  };
}

const mediaOf = (f: RiffleFact) => f.mediaUrl ?? null;

test('non-consecutive image reuse is KEPT (image card beats text-only card)', () => {
  const A = IMG('artifact_alpha');
  const B = IMG('artifact_beta');
  const C = IMG('artifact_gamma');
  const D = IMG('artifact_delta');
  const card = buildCard(IMG('hook_image'), [
    buildFact(A, 0),
    buildFact(B, 1),
    buildFact(A, 2), // reuses A but is not adjacent to fact 1 — must be kept
    buildFact(C, 3),
    buildFact(D, 4),
  ]);

  const cleaned = cleanCard(card);
  assert.ok(cleaned, 'card should pass the 5-fact floor');
  assert.deepEqual(
    cleaned!.facts.map(mediaOf),
    [A, B, A, C, D],
    'all five facts keep their image; A repeats on a non-adjacent card'
  );
  assert.ok(
    cleaned!.facts.every((f) => f.mediaType !== 'text_dominant'),
    'no fact should be demoted to text_dominant'
  );
});

test('consecutive image repeat is demoted (TopicRow would suppress it at render time)', () => {
  const A = IMG('consec_alpha');
  const B = IMG('consec_beta');
  const C = IMG('consec_gamma');
  const card = buildCard(IMG('consec_hook'), [
    buildFact(A, 0),
    buildFact(B, 1),
    buildFact(A, 2), // non-adjacent reuse — kept
    buildFact(A, 3), // adjacent to the previous A — demoted
    buildFact(C, 4),
  ]);

  const cleaned = cleanCard(card);
  assert.ok(cleaned);
  assert.deepEqual(
    cleaned!.facts.map(mediaOf),
    [A, B, A, null, C],
    'only the fact whose asset repeats the immediately preceding card is demoted'
  );
});

test('a fact reusing the HOOK image is demoted; the next fact may reuse it again', () => {
  const H = IMG('hook_repeat');
  const B = IMG('hook_beta');
  const C = IMG('hook_gamma');
  const card = buildCard(H, [
    buildFact(H, 0), // adjacent to the hook — demoted
    buildFact(B, 1),
    buildFact(H, 2), // not adjacent to the hook — kept
    buildFact(C, 3),
    buildFact(IMG('hook_delta'), 4),
  ]);

  const cleaned = cleanCard(card);
  assert.ok(cleaned);
  assert.deepEqual(
    cleaned!.facts.map(mediaOf),
    [null, B, H, C, IMG('hook_delta')],
    'hook collision demotes fact 1 only; after the text-only gap the hook image may return'
  );
});

test('a text-only fact resets the adjacency run', () => {
  const A = IMG('gap_alpha');
  const B = IMG('gap_beta');
  const C = IMG('gap_gamma');
  const card = buildCard(IMG('gap_hook'), [
    buildFact(A, 0),
    buildFact(undefined, 1), // text-only fact — resets the run
    buildFact(A, 2), // adjacent to a text-only card — kept
    buildFact(B, 3),
    buildFact(C, 4),
  ]);

  const cleaned = cleanCard(card);
  assert.ok(cleaned);
  assert.deepEqual(
    cleaned!.facts.map(mediaOf),
    [A, null, A, B, C],
    'the image after a text-only gap is not a consecutive repeat'
  );
});

test('legacy text_dominant fact that kept an image is restored to an image card (feedService fallback)', () => {
  // Mirrors src/services/feedService.ts: the per-fact mediaType comes from the
  // pool, and applyTextOnlyFallback must promote mediaUrl + text_dominant back
  // to an image card instead of rendering the kept image as a background wash.
  const A = IMG('legacy_alpha');
  const legacyFacts: MediaCadenceTarget[] = [
    { mediaUrl: A, mediaType: 'text_dominant' },
    { mediaUrl: undefined, mediaType: undefined },
  ];
  const fixed = applyTextOnlyFallback(legacyFacts);
  assert.equal(fixed[0].mediaType, 'image');
  assert.equal(fixed[1].mediaType, 'text_dominant');
});
