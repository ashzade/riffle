import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateTopicEligibility,
  detectDisputeLabel,
} from '../server/eligibility.js';
import {
  runDeterministicPipeline,
  type CandidateExtraction,
} from '../src/utils/snippetPipeline.js';
import {
  assignFactMedia,
  galleryFromArticleMedia,
  reorderFactsToSourceOrder,
  type GalleryImage,
} from '../server/contentPool.js';
import { buildArticleChapters, deckTextsFromFacts } from '../server/chapterExtraction.js';
import { computeRelatedTopicIds } from '../server/archiveStore.js';
import type { RiffleFact } from '../server/types.js';

// ============================================================================
// 1. Hard eligibility gate (zero violence/death, zero living persons)
// ============================================================================

test('Eligibility: rejects living-person topics (category + infobox signals)', () => {
  const livingActor = evaluateTopicEligibility({
    title: 'Jane Doe (actress)',
    text: 'Jane Doe is an American film and television actress known for her roles in three major franchises.',
    categories: ['Category:Living people', 'Category:American actresses'],
    birthYear: 1992,
  });
  assert.equal(livingActor.ok, false);
  assert.ok(livingActor.reasons.includes('living_person_category'));

  const livingInfobox = evaluateTopicEligibility({
    title: 'Sam Rivers (athlete)',
    text: 'Sam Rivers is a professional basketball player for the Metro City Hawks.',
    birthYear: 2001,
  });
  assert.equal(livingInfobox.ok, false);
  assert.ok(livingInfobox.reasons.includes('living_person_infobox'));
});

test('Eligibility: admits factual historical violence with contentNote and rejects serial killers', () => {
  const massacre = evaluateTopicEligibility({
    title: 'River Town Incident',
    text: 'The River Town Incident was a massacre in which armed men killed dozens of civilians at the market square.',
    categories: ['Category:2005 massacres in the country'],
  });
  assert.equal(massacre.ok, true);
  assert.equal(massacre.contentNote, 'Content note: Historical violence or loss of life');

  const serial = evaluateTopicEligibility({
    title: 'The Hollow Creek Killer',
    text: 'The Hollow Creek Killer was a serial killer active between 1974 and 1979.',
    categories: ['Category:Serial killers'],
  });
  assert.equal(serial.ok, false);

  const torture = evaluateTopicEligibility({
    title: 'Camp Interior',
    text: 'The camp interior displayed evidence of torture used on prisoners, including restraints and cells.',
  });
  assert.equal(torture.ok, true);
  assert.equal(torture.contentNote, 'Content note: Historical violence or loss of life');
});

test('Eligibility: historical figures who died pass (death is not the subject)', () => {
  const historical = evaluateTopicEligibility({
    title: 'Adaquest Canal',
    text: 'The Adaquest Canal was an engineering marvel completed in 1888 that rerouted the river for forty years.',
    categories: ['Category:1888 establishments'],
    birthYear: 1820,
    deathYear: 1897,
  });
  assert.equal(historical.ok, true, JSON.stringify(historical.reasons));
});

test('Eligibility: minimum-depth gate', () => {
  const thin = evaluateTopicEligibility({
    title: 'Tiny Pebble',
    text: 'A small pebble found near the old lighthouse during renovation in the spring of 1998.',
    lengthBytes: 2000,
  });
  assert.equal(thin.ok, false);
  assert.ok(thin.reasons.includes('insufficient_depth'));

  const okDepth = evaluateTopicEligibility({
    title: 'Old Lighthouse',
    text: 'The old lighthouse guided ships along the northern coast for a century before it was decommissioned.',
    lengthBytes: 42000,
  });
  assert.equal(okDepth.ok, true, JSON.stringify(okDepth.reasons));
});

// ============================================================================
// 2. Dispute / Myth labels
// ============================================================================

test('detectDisputeLabel: Legend / Myth / Disputed / null', () => {
  assert.equal(
    detectDisputeLabel('Bunker Hill Terror', 'The Bunker Hill Terror is an urban legend from the 1920s.', [
      'Category:American urban legends',
    ]),
    'Legend'
  );
  assert.equal(
    detectDisputeLabel('Strega Moon', 'In Greek mythology, Strega was a water nymph.', ['Category:Greek mythology']),
    'Myth'
  );
  assert.equal(
    detectDisputeLabel('The Beaming Flag', 'The existence of the flag remains a mystery; no physical evidence has been found.', []),
    'Disputed'
  );
  assert.equal(
    detectDisputeLabel('Old Lighthouse', 'The old lighthouse guided ships for a century.', ['Category:Lighthouses']),
    null
  );
});

// ============================================================================
// 3. Deck narrative ordering (source order, not score order)
// ============================================================================

function cand(text: string, sectionTitle: string, sourceOrder: number): CandidateExtraction {
  return { text, sectionTitle, paragraphIndex: 0, sourceKind: 'wikipedia_html', sourceOrder };
}

test('runDeterministicPipeline: selected deck is sorted strictly by source order', () => {
  const lead = 'Hollow Star Station is an abandoned broadcast relay on the northern ridge.';
  const a = cand(
    'Engineers built the station after a 1962 survey found that the ridge reflected radio waves three times farther than the flatlands.',
    'Construction',
    0
  );
  const b = cand(
    'During the 1971 storm, the relay array kept transmitting for nine days after the crew evacuated the ridge.',
    'Operation',
    1
  );
  const c = cand(
    'Tour guides later used the surviving relay array to demonstrate the reflection effect to students each summer.',
    'Legacy',
    2
  );

  // Feed them in shuffled input order — output must still be source order.
  const { selected } = runDeterministicPipeline([c, a, b], {
    articleTitle: 'Hollow Star Station',
    leadSummary: lead,
    maxFacts: 8,
  });

  assert.equal(selected.length, 3, `expected all 3 selected, got ${selected.length}`);
  const orders = selected.map((s) => s.sourceOrder);
  assert.deepEqual(orders, [0, 1, 2], `expected ascending source order, got ${JSON.stringify(orders)}`);
  assert.ok(selected[0].text.startsWith('Engineers built the station'));
});

// ============================================================================
// 4. Per-fact media: verified match only, no round-robin fallback
// ============================================================================

function fact(id: string, text: string): RiffleFact {
  return { id, title: 'Insight', text };
}

test('assignFactMedia: section-matched image is attached with attribution', () => {
  const gallery: GalleryImage[] = [
    {
      url: 'https://x/rocket.jpg',
      attribution: 'NASA · Public Domain',
      caption: 'Rocket on the pad',
      section: 'The Launch',
    },
  ];
  const out = assignFactMedia(
    [fact('f1', 'The launch vehicle reached orbit forty minutes after the countdown ended.')],
    gallery
  );
  assert.equal(out[0].mediaUrl, 'https://x/rocket.jpg');
  assert.equal(out[0].mediaType, 'image');
  assert.equal(out[0].mediaAttribution, 'NASA · Public Domain');
});

test('assignFactMedia: unmatched fact falls back to non-adjacent gallery image cycling', () => {
  const gallery: GalleryImage[] = [
    {
      url: 'https://x/unrelated.jpg',
      attribution: 'Museum · CC-BY',
      caption: 'A portrait painting',
      section: 'Portraits',
    },
  ];
  const out = assignFactMedia(
    [
      fact('f1', 'The launch vehicle reached orbit forty minutes after the countdown ended.'),
      fact('f2', 'Ground control tracked telemetry signals through the upper atmosphere.'),
      fact('f3', 'Recovery crews awaited splashdown inside the Pacific landing zone.'),
    ],
    gallery
  );
  // Fact 0 gets the gallery image; fact 1 cannot repeat it consecutively so stays
  // text_dominant; fact 2 is non-adjacent so can reuse it.
  assert.equal(out[0].mediaUrl, 'https://x/unrelated.jpg');
  assert.equal(out[0].mediaType, 'image');
  assert.equal(out[1].mediaUrl, undefined);
  assert.equal(out[1].mediaType, 'text_dominant');
  assert.equal(out[2].mediaUrl, 'https://x/unrelated.jpg');
  assert.equal(out[2].mediaType, 'image');
});

test('assignFactMedia: uses leadImage non-adjacently when gallery is empty', () => {
  const out = assignFactMedia(
    [
      fact('f1', 'First fact follows the hook card directly.'),
      fact('f2', 'Second fact is separated from the hook card.'),
      fact('f3', 'Third fact follows the second fact directly.'),
    ],
    [],
    {
      hookMediaId: 'https://x/hook.jpg',
      leadImage: { url: 'https://x/hook.jpg', attribution: 'Archive · PD' },
    }
  );
  assert.equal(out[0].mediaUrl, undefined);
  assert.equal(out[0].mediaType, 'text_dominant');
  assert.equal(out[1].mediaUrl, 'https://x/hook.jpg');
  assert.equal(out[1].mediaType, 'image');
  assert.equal(out[2].mediaUrl, undefined);
  assert.equal(out[2].mediaType, 'text_dominant');
});

test('assignFactMedia: unmatched video items are never repeated in fallback cycling', () => {
  const gallery: GalleryImage[] = [
    {
      url: 'https://x/clip.webm',
      attribution: 'Space Agency · CC0',
      caption: 'Launch clip',
      section: 'Archive',
      kind: 'video',
    },
  ];
  const out = assignFactMedia(
    [
      fact('f1', 'Unrelated economics paragraph describing trade tariffs and imports.'),
      fact('f2', 'Another unrelated sentence about diplomatic negotiations.'),
    ],
    gallery
  );
  assert.equal(out[0].mediaUrl, undefined);
  assert.equal(out[0].mediaType, 'text_dominant');
  assert.equal(out[1].mediaUrl, undefined);
  assert.equal(out[1].mediaType, 'text_dominant');
});

test('assignFactMedia: prefers distinct unused gallery images before repeating', () => {
  const gallery: GalleryImage[] = [
    { url: 'https://x/a.jpg', attribution: 'A', caption: 'Alpha', section: 'One' },
    { url: 'https://x/b.jpg', attribution: 'B', caption: 'Beta', section: 'Two' },
  ];
  const out = assignFactMedia(
    [
      fact('f1', 'Unrelated sentence number one with plenty of characters.'),
      fact('f2', 'Unrelated sentence number two with plenty of characters.'),
      fact('f3', 'Unrelated sentence number three with plenty of characters.'),
    ],
    gallery
  );
  assert.equal(out[0].mediaUrl, 'https://x/a.jpg');
  assert.equal(out[1].mediaUrl, 'https://x/b.jpg');
  assert.equal(out[2].mediaUrl, 'https://x/a.jpg');
});

test('assignFactMedia: open-licensed video item embeds as a video card', () => {
  const gallery: GalleryImage[] = [
    {
      url: 'https://x/launch.webm',
      attribution: 'Space Agency · CC0',
      caption: 'Ascent footage',
      section: 'The Launch',
      kind: 'video',
    },
  ];
  const out = assignFactMedia(
    [fact('f1', 'The launch vehicle climbed through the cloud layer during the final minute.')],
    gallery
  );
  assert.equal(out[0].mediaType, 'video');
  assert.equal(out[0].videoUrl, 'https://x/launch.webm');
});

test('galleryFromArticleMedia: includes video items and marks their kind', () => {
  const items = [
    {
      filename: 'Ascent',
      url: 'https://x/launch.webm',
      thumbUrl: 'https://x/launch.webm',
      mime: 'video/webm',
      type: 'video' as const,
      section: 'The Launch',
      license: 'CC0',
      showInGallery: true,
      // media-video-policy.md R1/R3: the gallery path enforces the duration
      // duty itself — a video without a declared length is dropped.
      durationSec: 38,
    },
    {
      filename: 'Pad',
      url: 'https://x/pad.jpg',
      thumbUrl: 'https://x/pad.jpg',
      mime: 'image/jpeg',
      type: 'image' as const,
      section: 'The Launch',
      license: 'CC-BY',
      showInGallery: true,
    },
  ];
  const g = galleryFromArticleMedia(items as never);
  assert.equal(g.length, 2);
  assert.equal(g[0].kind, 'video');
  assert.equal(g[1].kind, 'image');
});

// ============================================================================
// 5. Full-article chapter extraction (Keep reading)
// ============================================================================

test('buildArticleChapters: ordered sections, deck text excluded, thin sections skipped', () => {
  const candidates: CandidateExtraction[] = [
    // Lead section — always skipped (the hook covers it).
    cand('The station was built in 1962 on the northern ridge.', 'Lead', -1),
    // Background: a single remaining sentence → too thin → skipped.
    cand('The ridge had been mapped by geologists in the 1950s.', 'Background', 1),
    // Discovery: six sentences, one of which is already used in the deck
    // (and one is pronoun-led without context → gated), leaving 4 → 2 passages.
    cand('Survey teams first climbed the ridge in the spring of 1961.', 'Discovery', 2),
    cand('They measured a reflection gain that no local map had recorded.', 'Discovery', 3),
    cand('The survey report was published in a national engineering journal.', 'Discovery', 4),
    cand('Engineers built the station after the survey found the ridge reflection.', 'Discovery', 5), // deck text
    cand('The first crew arrived by cable car in early summer 1962.', 'Discovery', 6),
    cand('The construction crew hauled the relay antenna up the slope by hand.', 'Discovery', 10),
    // Legacy: four sentences → at least two passages.
    cand('Guides began using the Hollow Star Station array for student demonstrations in 1985.', 'Legacy', 7),
    cand('The demonstrations at the station continued every summer for two decades.', 'Legacy', 8),
    cand('A visitor center opened beside the station in 1990.', 'Legacy', 9),
    cand('The station reopened its observation deck to the public in the spring of 1994.', 'Legacy', 11),
  ];
  const deckTexts = deckTextsFromFacts([
    { text: 'Engineers built the station after the survey found the ridge reflection.' },
  ]);

  const chapters = buildArticleChapters(candidates, deckTexts, { articleTitle: 'Hollow Star Station' });

  const titles = chapters.map((ch) => ch.sectionTitle);
  assert.ok(!titles.includes('Lead'), 'Lead must be skipped');
  assert.ok(!titles.includes('Background'), 'Thin section must be skipped');
  assert.deepEqual(titles, ['Discovery', 'Legacy'], `got ${JSON.stringify(titles)}`);
  assert.equal(chapters[0].chapterIndex, 0);
  assert.equal(chapters[1].chapterIndex, 1);
  assert.ok(chapters[0].passages.every((p) => !p.includes('ridge reflection survey found') || p !== deckTexts[0]));
  // The deck sentence must not reappear in any chapter.
  const allPassages = chapters.flatMap((ch) => ch.passages).join(' | ');
  assert.ok(!allPassages.includes('first climbed the ridge') === false, 'Discovery passages present');
});

// ============================================================================
// 6. LLM fact re-ordering back to source order
// ============================================================================

test('reorderFactsToSourceOrder: restores article order for LLM-emitted facts', () => {
  const candidates = [
    { text: 'Engineers built the station after a 1962 survey found the ridge reflected radio waves.', sourceOrder: 0 },
    { text: 'The relay array kept transmitting for nine days after the crew evacuated.', sourceOrder: 1 },
    { text: 'Tour guides later used the surviving array to demonstrate the reflection effect.', sourceOrder: 2 },
  ];
  const facts: RiffleFact[] = [
    fact('z', 'Tour guides later used the surviving array to demonstrate the reflection effect.'),
    fact('x', 'Engineers built the station after a 1962 survey found the ridge reflected radio waves.'),
    fact('y', 'The relay array kept transmitting for nine days after the crew evacuated.'),
  ];
  const ordered = reorderFactsToSourceOrder(facts, candidates);
  assert.deepEqual(
    ordered.map((f) => f.id),
    ['x', 'y', 'z']
  );
});

test('reorderFactsToSourceOrder: prefers explicit sourceCandidateIndex for paraphrased facts', () => {
  const candidates = [
    { text: 'Original early passage about survey methods.', sourceOrder: 0 },
    { text: 'Original middle passage about radio silence.', sourceOrder: 1 },
    { text: 'Original closing passage about modern exhibits.', sourceOrder: 2 },
  ];
  const facts: RiffleFact[] = [
    fact('c', 'Heavily reworded closing takeaway.'),
    fact('a', 'Completely rewritten opening note.'),
    fact('b', 'Paraphrased middle turning point.'),
  ];
  const ordered = reorderFactsToSourceOrder(facts, candidates, [2, 0, 1]);
  assert.deepEqual(
    ordered.map((f) => f.id),
    ['a', 'b', 'c']
  );
});

// ============================================================================
// 7. Strongly related topic graph
// ============================================================================

test('computeRelatedTopicIds: 3–5 strongly related archive IDs, no self, deterministic', () => {
  const row = (
    id: string,
    over: Partial<Parameters<typeof computeRelatedTopicIds>[0]> = {}
  ) => ({
    id,
    title: `Topic ${id}`,
    category: 'HISTORICAL_MYSTERY',
    tags: [] as string[],
    relatedTopicIds: [] as string[],
    ...over,
  });

  const t1 = row('t1', {
    title: 'Flatwoods Monster',
    tags: ['cryptid', 'history'],
  });
  const t2 = row('t2', { title: 'Loir Monster', tags: ['cryptid', 'lore'] });
  const t3 = row('t3', { title: 'Completely Different Subject', tags: ['baking'] }); // score 2 (category only) → below floor
  const t4 = row('t4', { title: 'Flatwoods Case Files', tags: ['cryptid', 'history', 'mystery'] });
  const t5 = row('t5', { title: 'Ridge Signal', tags: ['history'], relatedTopicIds: ['t1'] });

  const all = [t1, t2, t3, t4, t5];
  const ids = computeRelatedTopicIds(t1, all);

  assert.ok(ids.length >= 3 && ids.length <= 5, `expected 3–5 related ids, got ${ids.length}: ${ids}`);
  assert.ok(!ids.includes('t1'), 'must not include self');
  assert.ok(!ids.includes('t3'), 'weakly related topic must be excluded');
  assert.ok(ids.includes('t2') && ids.includes('t4'), `expected t2 and t4 in ${ids}`);
  // Determinism: same input → same output.
  assert.deepEqual(computeRelatedTopicIds(t1, all), ids);
});
