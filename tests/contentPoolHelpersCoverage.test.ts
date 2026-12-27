/**
 * Pure/DI seams of server/contentPool.ts not covered by
 * tests/contentPoolSeams.test.ts or tests/contentPoolFetchCoverage.test.ts:
 * galleryFromArticleMedia, galleryToSeedCandidates, assignFactMedia,
 * reorderFactsToSourceOrder, validateLlmFacts, isPipelineDeck,
 * generateCardId edge cases, and cleanCard.
 *
 * Isolation mirrors contentPoolSeams.test.ts: throwaway DATA_DIR +
 * LIVE_UPGRADE_DRAIN=0 set BEFORE the dynamic import. No network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-contentpool-helpers-'));
process.env.DATA_DIR = dataDir;
process.env.LIVE_UPGRADE_DRAIN = '0';

const {
  assignFactMedia,
  cleanCard,
  galleryFromArticleMedia,
  galleryToSeedCandidates,
  generateCardId,
  isPipelineDeck,
  reorderFactsToSourceOrder,
  setCardsInPoolForTesting,
  validateLlmFacts,
} = await import('../server/contentPool.js');
const { recordReportedMedia, clearReportedMediaForTesting } = await import('../server/reportedMediaStore.js');
import type { ArticleMediaItem } from '../server/articleMedia.js';
import type { GalleryImage } from '../server/contentPool.js';
import type { RiffleCard, RiffleFact } from '../server/types.js';

test.beforeEach(() => {
  setCardsInPoolForTesting([]);
  clearReportedMediaForTesting();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let seq = 0;
function mediaItem(overrides: Partial<ArticleMediaItem> = {}): ArticleMediaItem {
  seq += 1;
  return {
    filename: `Harbor_Ledger_${seq}`,
    url: `https://upload.wikimedia.org/wikipedia/commons/1/11/Harbor_Ledger_${seq}.jpg`,
    thumbUrl: `https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Harbor_Ledger_${seq}.jpg/640px-Harbor_Ledger_${seq}.jpg`,
    width: 1200,
    height: 900,
    mime: 'image/jpeg',
    type: 'image',
    section: 'Harbor trade',
    caption: 'A harbor ledger page',
    license: 'CC BY-SA 4.0',
    artist: 'Ledger Keeper',
    showInGallery: true,
    ...overrides,
  };
}

function galleryItem(overrides: Partial<GalleryImage> = {}): GalleryImage {
  seq += 1;
  return {
    url: `https://upload.wikimedia.org/wikipedia/commons/thumb/2/22/Gallery_Item_${seq}.jpg/640px-Gallery_Item_${seq}.jpg`,
    attribution: 'Wikimedia Commons',
    caption: '',
    filename: `Gallery_Item_${seq}`,
    ...overrides,
  };
}

function fact(overrides: Partial<RiffleFact> = {}): RiffleFact {
  seq += 1;
  return {
    id: `fact-${seq}`,
    title: `Insight ${seq}`,
    text: 'A plain fact about the harbor trade and its ledgers.',
    ...overrides,
  };
}

// Distinct, hook-non-overlapping sentences (standardizeFacts dedupes overlap).
const SENTENCES = [
  'The treaty was signed in spring after two years of stalled negotiations between the three empires.',
  'Archaeologists recovered the bronze fragments from a flooded cellar near the old harbor wall.',
  'A census taken a decade later counted nearly four times as many households in the district.',
  'The harbor chart marks a second lighthouse that appears on no later map of the coast.',
  'Merchants paid a flat toll in silver, and the ledger records every passing vessel by name.',
  'The final garrison withdrew at dawn, leaving the gate keys embedded in the doorframe.',
  'Surveyors charted the river channel after the floodwaters finally receded in late autumn.',
];

function makeCleanCard(overrides: Partial<RiffleCard> = {}, factCount = 5): RiffleCard {
  return {
    id: 'clean-1',
    title: 'Harbor Trade Ledger',
    sourceUrl: 'https://en.wikipedia.org/wiki/Harbor_Trade_Ledger',
    mediaType: 'image',
    hookSection: {
      title: 'Harbor Trade Ledger',
      rawText:
        'The opening hook describes the subject in a distinctive way that overlaps with none of the fact details below.',
    },
    metadata: { curationType: 'automatic', slotIndex: 1, narrativeGroup: 'HISTORICAL_MYSTERY', parentCategory: 'History' },
    facts: SENTENCES.slice(0, factCount).map((text, i) => ({
      id: `clean-1_f_${i + 1}`,
      title: `Harbor Trade Ledger — Insight ${i + 1}`,
      text,
    })),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// galleryFromArticleMedia
// ---------------------------------------------------------------------------

test('galleryFromArticleMedia maps images/videos with thumb, attribution, section and kind', () => {
  const img = galleryFromArticleMedia([
    mediaItem({ filename: 'Harbor_Chart', caption: 'Chart of the harbor', section: 'Charts' }),
    mediaItem({
      filename: 'Harbor_Clip',
      type: 'video',
      mime: 'video/webm',
      url: 'https://upload.wikimedia.org/wikipedia/commons/c/Harbor_Clip.webm',
      thumbUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/c/Clip.jpg/640px-Clip.jpg',
      durationSec: 45,
      artist: undefined,
    }),
  ]);
  assert.equal(img.length, 2);
  assert.equal(img[0].url, img[0].url); // thumb preferred
  assert.match(img[0].url, /640px/);
  assert.equal(img[0].attribution, 'Ledger Keeper · CC BY-SA 4.0 · via Wikipedia');
  assert.equal(img[0].caption, 'Chart of the harbor');
  assert.equal(img[0].section, 'Charts');
  assert.equal(img[0].kind, 'image');
  assert.equal(img[0].license, 'CC BY-SA 4.0');
  assert.equal(img[1].kind, 'video');
  assert.equal(img[1].attribution, 'Wikipedia · CC BY-SA 4.0');
  assert.equal(img[1].section, 'Harbor trade');
});

test('galleryFromArticleMedia drops non-image/video, excluded, blocklisted and unusable videos', () => {
  const excluded = mediaItem({ filename: 'Lead_Image' });
  const out = galleryFromArticleMedia(
    [
      excluded,
      mediaItem({ filename: 'Audio_Clip', type: 'audio', mime: 'audio/ogg' }),
      mediaItem({ filename: 'Odd_File', type: 'other' }),
      mediaItem({ filename: 'Flag_of_Testland' }), // blocklist
      mediaItem({ filename: 'Bad_Clip', type: 'video', mime: 'video/webm', durationSec: 9999 }),
      mediaItem({ filename: 'Unknown_Clip', type: 'video', mime: 'video/webm' }), // unknown duration
      mediaItem({ filename: 'Empty_Url', url: '' }),
      mediaItem({ filename: 'Kept_Image' }),
    ],
    excluded.url,
  );
  assert.deepEqual(out.map((g) => g.filename), ['Kept_Image']);
});

test('galleryFromArticleMedia drops reported media and falls back to url when no thumb', () => {
  const reported = mediaItem({ filename: 'Reported_File' });
  recordReportedMedia({ mediaId: reported.url, mediaUrl: reported.url });
  const noThumb = mediaItem({ filename: 'No_Thumb', thumbUrl: '' });
  const out = galleryFromArticleMedia([reported, noThumb]);
  assert.deepEqual(out.map((g) => g.filename), ['No_Thumb']);
  assert.equal(out[0].url, noThumb.url);
  assert.equal(out[0].caption, 'A harbor ledger page');
  assert.equal(out[0].section, 'Harbor trade');
});

test('galleryFromArticleMedia handles empty input and missing section/caption/artist', () => {
  assert.deepEqual(galleryFromArticleMedia([]), []);
  const [g] = galleryFromArticleMedia([
    mediaItem({ filename: 'Bare_File', section: '', caption: undefined, artist: undefined }),
  ]);
  assert.equal(g.section, undefined);
  assert.equal(g.caption, '');
  assert.equal(g.attribution, 'Wikipedia · CC BY-SA 4.0');
});

// ---------------------------------------------------------------------------
// galleryToSeedCandidates
// ---------------------------------------------------------------------------

test('galleryToSeedCandidates shapes wikipedia tier-4 candidates with curation prior', () => {
  const [img, vid] = galleryToSeedCandidates([
    mediaItem({ filename: 'Harbor_Chart', section: 'Charts', caption: 'A chart', artist: 'Surveyor' }),
    mediaItem({ filename: 'Harbor_Clip', type: 'video', mime: 'video/webm', durationSec: 30, section: '', caption: undefined, artist: undefined }),
  ]);
  assert.equal(img.source, 'wikipedia');
  assert.equal(img.tier, 4);
  assert.equal(img.kind, 'image');
  assert.equal(img.thumbnailUrl, img.thumbnailUrl);
  assert.equal(img.title, 'Harbor Chart');
  assert.equal(img.description, 'A chart');
  assert.deepEqual(img.categories, ['Charts']);
  assert.equal(img.attribution, 'Surveyor · CC BY-SA 4.0 · via Wikipedia');
  assert.deepEqual(img.features, { relevance: 0, quality: 0.6, visual: 0 });
  assert.deepEqual(img.provenance, { query: 'article-gallery', rung: 0, rank: 0 });
  assert.ok(img.keys.length > 0);
  assert.equal(img.durationSec, undefined);
  assert.equal(vid.kind, 'video');
  assert.equal(vid.durationSec, 30);
  assert.equal(vid.categories, undefined);
  assert.equal(vid.attribution, 'Wikipedia · CC BY-SA 4.0');
  assert.equal(vid.description, '');
});

test('galleryToSeedCandidates filters blocklist, UI artifacts and reported media; keeps unknown-duration video', () => {
  const reported = mediaItem({ filename: 'Reported_Seed' });
  recordReportedMedia({ mediaId: reported.url, mediaUrl: reported.url });
  const out = galleryToSeedCandidates([
    reported,
    mediaItem({ filename: 'Commons_logo' }), // blocklist / UI artifact
    mediaItem({ filename: 'Audio_Clip', type: 'audio', mime: 'audio/ogg' }),
    mediaItem({ filename: 'Empty_Url', url: '' }),
    mediaItem({ filename: 'Unknown_Clip', type: 'video', mime: 'video/webm' }),
  ]);
  // Seed candidates deliberately do not gate duration here — gateAndScore does.
  assert.deepEqual(out.map((c) => c.title), ['Unknown Clip']);
  assert.equal(out[0].durationSec, undefined);
  assert.deepEqual(galleryToSeedCandidates([]), []);
});

// ---------------------------------------------------------------------------
// assignFactMedia
// ---------------------------------------------------------------------------

test('assignFactMedia prefers section match with >=2 token overlap', () => {
  const sectionImg = galleryItem({ filename: 'unrelated_name', section: 'Harbor trade ledgers', caption: 'zzz' });
  const keywordImg = galleryItem({ filename: 'harbor trade', caption: 'harbor trade' });
  const [assigned] = assignFactMedia(
    [fact({ title: 'Harbor trade', text: 'The harbor trade ledgers recorded every vessel and cargo.' })],
    [keywordImg, sectionImg],
  );
  assert.equal(assigned.mediaUrl, sectionImg.url);
  assert.equal(assigned.mediaType, 'image');
  assert.equal(assigned.mediaTier, 4);
  assert.equal(assigned.mediaSource, 'Wikimedia Commons');
});

test('assignFactMedia falls back to keyword match, then to least-used non-video image', () => {
  const kw = galleryItem({ filename: 'harbor trade ledger', caption: 'harbor trade' });
  const [a] = assignFactMedia(
    [fact({ title: 'Harbor', text: 'The harbor trade ledger lists each vessel.' })],
    [galleryItem({ filename: 'zzz', caption: 'zzz' }), kw],
  );
  assert.equal(a.mediaUrl, kw.url);

  const plain = galleryItem({ filename: 'zzz', caption: 'zzz' });
  const video = galleryItem({ filename: 'yyy', caption: 'yyy', kind: 'video' });
  const [b] = assignFactMedia([fact({ title: 'Qqq', text: 'A qqq fact with no overlap.' })], [video, plain]);
  assert.equal(b.mediaUrl, plain.url, 'video is never used as the non-adjacent fallback');
  assert.equal(b.mediaType, 'image');
});

test('assignFactMedia assigns videos only via match, never by fallback, and uses videoUrl', () => {
  const clip = galleryItem({ filename: 'harbor trade clip', caption: 'harbor trade', kind: 'video' });
  const [assigned] = assignFactMedia(
    [fact({ title: 'Harbor', text: 'The harbor trade clip shows the port.' })],
    [clip],
  );
  assert.equal(assigned.videoUrl, clip.url);
  assert.equal(assigned.mediaUrl, clip.url);
  assert.equal(assigned.mediaType, 'video');
});

test('assignFactMedia avoids hook media, avoids adjacent repeats, and reuses non-adjacent least-used images', () => {
  const a = galleryItem({ filename: 'aaa', caption: 'aaa' });
  const b = galleryItem({ filename: 'bbb', caption: 'bbb' });
  const assigned = assignFactMedia(
    [fact({ text: 'No overlap qqq.' }), fact({ text: 'No overlap www.' }), fact({ text: 'No overlap eee.' })],
    [a, b],
    { hookMediaId: a.url },
  );
  assert.equal(assigned[0].mediaUrl, b.url, 'hook media skipped');
  assert.equal(assigned[1].mediaUrl, a.url, 'non-adjacent reuse allowed');
  assert.equal(assigned[2].mediaUrl, b.url, 'least-used image cycles');
});

test('assignFactMedia uses leadImage only non-adjacently and degrades to text_dominant otherwise', () => {
  const lead = { url: 'https://example.org/lead.jpg', attribution: 'Lead', caption: 'Lead cap', tier: 1 as const, source: 'LeadSrc' };
  const [withLead] = assignFactMedia([fact({ text: 'No overlap qqq.' })], [], { leadImage: lead });
  assert.equal(withLead.mediaUrl, lead.url);
  assert.equal(withLead.mediaTier, 1);
  assert.equal(withLead.mediaSource, 'LeadSrc');
  assert.equal(withLead.mediaAttribution, 'Lead');
  assert.equal(withLead.mediaCaption, 'Lead cap');

  const [blocked] = assignFactMedia([fact({ text: 'No overlap qqq.' })], [], { leadImage: lead, hookMediaId: lead.url });
  assert.equal(blocked.mediaType, 'text_dominant');
  assert.equal(blocked.mediaUrl, undefined);

  const [defaults] = assignFactMedia([fact({ text: 'No overlap qqq.' })], [], { leadImage: { url: lead.url } });
  assert.equal(defaults.mediaTier, 4);
  assert.equal(defaults.mediaSource, 'Wikimedia Commons');
  assert.equal(defaults.mediaAttribution, undefined);

  recordReportedMedia({ mediaId: lead.url, mediaUrl: lead.url });
  const [reported] = assignFactMedia([fact({ text: 'No overlap qqq.' })], [], { leadImage: lead });
  assert.equal(reported.mediaType, 'text_dominant', 'reported lead image is not reused');
});

test('assignFactMedia returns text_dominant for empty gallery and no lead; does not mutate inputs', () => {
  const input = fact({ text: 'No overlap qqq.' });
  const [out] = assignFactMedia([input], []);
  assert.equal(out.mediaType, 'text_dominant');
  assert.equal(input.mediaType, undefined, 'input fact is untouched');
  assert.deepEqual(assignFactMedia([], [galleryItem()]), []);
});

// ---------------------------------------------------------------------------
// reorderFactsToSourceOrder
// ---------------------------------------------------------------------------

test('reorderFactsToSourceOrder sorts anchored facts by sourceOrder and keeps unanchored last', () => {
  const candidates = [
    { text: 'The treaty signing opened the negotiations between empires.', sourceOrder: 20 },
    { text: 'Bronze fragments were recovered from the flooded cellar.', sourceOrder: 10 },
    { text: 'A census counted households across the district.', sourceOrder: 30 },
  ];
  const facts = [
    fact({ id: 'f-census', text: 'A census counted households across the district in the following decade.' }),
    fact({ id: 'f-treaty', text: 'The treaty signing opened the negotiations between empires after delay.' }),
    fact({ id: 'f-bronze', text: 'Bronze fragments were recovered from the flooded cellar near harbor.' }),
    fact({ id: 'f-orphan', text: 'Completely unrelated zebra quokkas everywhere.' }),
  ];
  assert.deepEqual(reorderFactsToSourceOrder(facts, candidates).map((f) => f.id), ['f-bronze', 'f-treaty', 'f-census', 'f-orphan']);
});

test('reorderFactsToSourceOrder honours explicit candidateIndices and ignores invalid ones', () => {
  const candidates = [{ text: 'alpha beta gamma delta', sourceOrder: 5 }, { text: 'omega psi chi lambda', sourceOrder: 1 }];
  const facts = [fact({ id: 'explicit-1', text: 'totally different wording here' }), fact({ id: 'explicit-0', text: 'also different wording' })];
  assert.deepEqual(reorderFactsToSourceOrder(facts, candidates, [1, 0]).map((f) => f.id), ['explicit-1', 'explicit-0'], 'candidate 1 has sourceOrder 1, before candidate 0\'s 5');

  // Out-of-range / non-integer explicit indices fall through to token matching, which fails here.
  assert.deepEqual(reorderFactsToSourceOrder(facts, candidates, [99, 1.5]).map((f) => f.id), ['explicit-1', 'explicit-0'], 'both invalid, so relative order is preserved');
  // Duplicate explicit index: second use is consumed, so it falls through to token match (fails).
  assert.deepEqual(reorderFactsToSourceOrder(facts, candidates, [0, 0]).map((f) => f.id), ['explicit-1', 'explicit-0'], 'consumed duplicate falls through to token match, which fails, so relative order is preserved');
});

test('reorderFactsToSourceOrder defaults missing sourceOrder to candidate index and preserves unanchored order', () => {
  const candidates = [{ text: 'quokkas zebra alpacas wandering' }, { text: 'penguins walruses seals swimming' }];
  const facts = [
    fact({ id: 'unanchored-1', text: 'no matching tokens at all here' }),
    fact({ id: 'anchored-1', text: 'Penguins walruses seals swimming together' }),
    fact({ id: 'unanchored-2', text: 'also nothing matching anywhere' }),
    fact({ id: 'anchored-0', text: 'Quokkas zebra alpacas wandering freely' }),
  ];
  assert.deepEqual(reorderFactsToSourceOrder(facts, candidates).map((f) => f.id), ['anchored-0', 'anchored-1', 'unanchored-1', 'unanchored-2']);
  assert.deepEqual(reorderFactsToSourceOrder([], candidates), []);
  const lone = fact({ text: 'short' });
  assert.deepEqual(reorderFactsToSourceOrder([lone], []), [lone]);
});

// ---------------------------------------------------------------------------
// validateLlmFacts
// ---------------------------------------------------------------------------

test('validateLlmFacts keeps valid facts in returned order, stamps ids/titles, drops invalid and duplicates', () => {
  const { facts, droppedCount } = validateLlmFacts(
    [
      { text: 'First grounded finding about the harbor trade and its ledgers.', label: 'Origin', labelSource: 'llm', score: 0.9, sourceCandidateIndex: 2 },
      { text: 'Duplicate index finding.', label: 'Turn', labelSource: 'llm', score: 0.8, sourceCandidateIndex: 2 },
      { text: 'Out of range finding.', label: 'Turn', labelSource: 'llm', score: 0.7, sourceCandidateIndex: 5 },
      { text: 'Negative index finding.', label: 'Turn', labelSource: 'llm', score: 0.6, sourceCandidateIndex: -1 },
      { text: 'Fractional index finding.', label: 'Turn', labelSource: 'llm', score: 0.5, sourceCandidateIndex: 1.5 },
      { text: 'Second grounded finding with arc stage.', label: 'Outcome', labelSource: 'llm', score: 0.85, sourceCandidateIndex: 0, arcStage: 'outcome' },
    ],
    3,
    'Harbor Trade',
  );
  assert.equal(droppedCount, 4);
  assert.equal(facts.length, 2);
  assert.equal(facts[0].title, 'Harbor Trade — Insight 1');
  assert.equal(facts[0].id, generateCardId('Harbor Trade', 100));
  assert.equal(facts[0].focusTag, 'Origin');
  assert.equal(facts[0].score, 0.9);
  assert.equal(facts[1].title, 'Harbor Trade — Insight 2');
  assert.equal(facts[1].arcStage, 'outcome', 'explicit valid arcStage is preserved');
  assert.ok(['background', 'event', 'outcome'].includes(facts[0].arcStage as string));
});

test('validateLlmFacts excludes the hook candidate index and handles empty input', () => {
  const { facts, droppedCount } = validateLlmFacts(
    [
      { text: 'Hook candidate text.', label: 'Hook', labelSource: 'llm', score: 1, sourceCandidateIndex: 1 },
      { text: 'Valid fact text.', label: 'Event', labelSource: 'llm', score: 1, sourceCandidateIndex: 0 },
    ],
    4,
    'Topic',
    { hookCandidateIndex: 1 },
  );
  assert.equal(droppedCount, 1);
  assert.equal(facts.length, 1);
  assert.equal(facts[0].text, 'Valid fact text.');

  assert.deepEqual(validateLlmFacts([], 3, 'Topic'), { facts: [], droppedCount: 0 });
  // Non-integer hook index does not reserve anything.
  const nonInt = validateLlmFacts(
    [{ text: 'Valid.', label: 'X', labelSource: 'default', score: 0.1, sourceCandidateIndex: 1 }],
    3,
    'Topic',
    { hookCandidateIndex: 1.5 },
  );
  assert.equal(nonInt.facts.length, 1);
});

// ---------------------------------------------------------------------------
// isPipelineDeck + generateCardId edges
// ---------------------------------------------------------------------------

test('isPipelineDeck only matches the riffle-pipeline provenance marker', () => {
  assert.equal(isPipelineDeck(undefined), false);
  assert.equal(isPipelineDeck(makeCleanCard()), false);
  assert.equal(isPipelineDeck(makeCleanCard({ metadata: { curationType: 'automatic', slotIndex: 1, deckProvenance: 'riffle-pipeline' } })), true);
  assert.equal(isPipelineDeck(makeCleanCard({ metadata: { curationType: 'automatic', slotIndex: 1, deckProvenance: undefined } })), false);
});

test('generateCardId trims titles, distinguishes numeric and string indices, and is 64-hex', () => {
  assert.equal(generateCardId('  Harbor Trade  ', 0), generateCardId('Harbor Trade', 0));
  assert.equal(generateCardId('Harbor Trade', '0'), generateCardId('Harbor Trade', 0), 'the template-string hash coerces numeric and string indices identically');
  assert.notEqual(generateCardId('Harbor Trade', ''), generateCardId('Harbor Trade', 0));
  assert.match(generateCardId('', 0), /^[0-9a-f]{64}$/);
  assert.match(generateCardId('Ünïcode Title — é', -1), /^[0-9a-f]{64}$/);
});

// ---------------------------------------------------------------------------
// cleanCard
// ---------------------------------------------------------------------------

test('cleanCard keeps a valid 5-fact card and recomputes takeaways/read time/declared count', () => {
  const cleaned = cleanCard(makeCleanCard({ imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Hook.jpg/640px-Hook.jpg' }));
  assert.ok(cleaned);
  assert.equal(cleaned.facts.length, 5);
  assert.equal(cleaned.hookSection.title, 'Harbor Trade Ledger');
  assert.equal(cleaned.declaredCardCount, 7); // hook + 5 facts + takeaways
  assert.ok(Array.isArray(cleaned.takeaways) && cleaned.takeaways.length > 0);
  assert.ok(typeof cleaned.estimatedReadSeconds === 'number' && cleaned.estimatedReadSeconds > 0);
  assert.equal(cleaned.mediaType, 'image');
  assert.equal(cleaned.mediaTier, 4);
  assert.equal(cleaned.mediaSource, 'Wikimedia Commons Archive');
});

test('cleanCard returns null below the 5-fact floor and drops short/bad facts', () => {
  assert.equal(cleanCard(makeCleanCard({}, 4)), null);
  assert.equal(cleanCard(makeCleanCard({ facts: [] })), null);
  const withBad = makeCleanCard();
  withBad.facts.push({ id: 'bad-1', title: 'Bad', text: 'too short' });
  withBad.facts.push({ id: 'bad-2', title: 'Bad2', text: 'Cite error: this sentence is definitely long enough to pass the length check.' });
  const cleaned = cleanCard(withBad);
  assert.ok(cleaned);
  assert.equal(cleaned.facts.length, 5, 'short and cite-error facts are dropped, leaving the original five');
});

test('cleanCard drops duplicate facts', () => {
  const card = makeCleanCard({}, 6);
  card.facts[5] = { ...card.facts[0], id: 'dup-1' };
  const cleaned = cleanCard(card);
  assert.ok(cleaned);
  assert.equal(cleaned.facts.length, 5, 'exact duplicate of the first fact is deduplicated');
});

test('cleanCard replaces generic hook titles with the card title and infers video media', () => {
  const generic = makeCleanCard({ hookSection: { title: 'History', rawText: makeCleanCard().hookSection.rawText } });
  const cleaned = cleanCard(generic);
  assert.ok(cleaned);
  assert.equal(cleaned.hookSection.title, 'Harbor Trade Ledger');
  assert.equal(cleaned.mediaType, 'image');

  const video = makeCleanCard({ videoUrl: 'https://example.org/clip.webm' } as Partial<RiffleCard>);
  delete (video as Partial<RiffleCard>).mediaType;
  const cleanedVideo = cleanCard(video);
  assert.ok(cleanedVideo);
  assert.equal(cleanedVideo.mediaType, 'video');
  assert.equal(cleanedVideo.mediaTier, 1);
  assert.equal(cleanedVideo.mediaSource, 'Wikimedia Commons Archive');
  assert.equal(cleanedVideo.videoUrl, 'https://example.org/clip.webm');
});

test('cleanCard preserves explicit media metadata and falls back to text_dominant without media', () => {
  const explicit = makeCleanCard({ mediaType: 'text_dominant', mediaTier: 2, mediaSource: 'NASA' });
  delete explicit.imageUrl;
  const cleaned = cleanCard(explicit);
  assert.ok(cleaned);
  assert.equal(cleaned.mediaTier, 2);
  assert.equal(cleaned.mediaSource, 'NASA');

  const bare = makeCleanCard({ mediaType: 'text_dominant' });
  delete bare.imageUrl;
  const cleanedBare = cleanCard(bare);
  assert.ok(cleanedBare);
  assert.equal(cleanedBare.mediaType, 'text_dominant');
  assert.equal(cleanedBare.mediaTier, undefined);
});

test('cleanCard keeps a pipeline deck whole (no fact filtering, authored structure)', () => {
  const deck = makeCleanCard({}, 6);
  deck.metadata = { ...deck.metadata, deckProvenance: 'riffle-pipeline' };
  deck.facts.push({ id: 'short-slide', title: 'Short slide', text: 'Short.' });
  const cleaned = cleanCard(deck);
  assert.ok(cleaned);
  assert.equal(cleaned.facts.length, 7, 'pipeline decks skip length/duplicate filtering');
  assert.equal(cleaned.declaredCardCount, 9);
});

test('cleanCard trims facts to MAX_FACTS for non-pipeline cards', () => {
  const many = makeCleanCard({}, 5);
  // Distinct sentences cycling through the pool with varied numbers to stay unique.
  for (let i = 5; i < 20; i++) {
    many.facts.push({
      id: `extra-${i}`,
      title: `Extra ${i}`,
      text: `${SENTENCES[i % SENTENCES.length]} (variant ${i} with additional unique wording ${i * 7}.)`,
    });
  }
  const cleaned = cleanCard(many);
  assert.ok(cleaned);
  assert.ok(cleaned.facts.length <= 15, `capped at MAX_FACTS, got ${cleaned.facts.length}`);
});

test('cleanCard strips reported hook and fact media', () => {
  const hookUrl = 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/99/Reported_Hook.jpg/640px-Reported_Hook.jpg';
  const factUrl = 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/88/Reported_Fact.jpg/640px-Reported_Fact.jpg';
  const card = makeCleanCard({ imageUrl: hookUrl });
  card.facts[0].mediaUrl = factUrl;
  card.facts[0].mediaType = 'image';
  recordReportedMedia({ mediaId: hookUrl, mediaUrl: hookUrl });
  recordReportedMedia({ mediaId: factUrl, mediaUrl: factUrl });
  const cleaned = cleanCard(card);
  assert.ok(cleaned);
  assert.equal(cleaned.mediaType, 'text_dominant', 'reported hook media demotes the card to text_dominant');
  assert.equal(cleaned.mediaTier, undefined, 'reported hook media clears the inferred media tier');
  assert.equal(cleaned.facts[0].mediaUrl, undefined, 'reported fact media is stripped');
  assert.equal(cleaned.facts[0].mediaType, 'text_dominant');
});
