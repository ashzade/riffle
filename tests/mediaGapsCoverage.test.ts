/**
 * Additional coverage for server/mediaGaps.ts — pure / offline paths the
 * primary suite misses: rankDeckMediaGap, applyChapterMediaEnrichment,
 * peekArchiveGaps edge cases, malformed persistence, queue stats, and the
 * disabled-pass branches. No network: the candidate search is stubbed via
 * __setSearchImplForTesting and the store is in-memory.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-gaps-cov-'));
process.env.LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-gaps-cov-logs-'));
process.env.MEDIA_GAP_FACT_SLOTS = '2';
process.env.MEDIA_GAP_CHAPTER_SLOTS = '2';
process.env.MEDIA_GAP_COOLDOWN_HOURS = '0.01'; // ~36s; still far above a test run

const { ArchiveStore, getArchiveStore, setArchiveStoreForTesting } = await import('../server/archiveStore.ts');
setArchiveStoreForTesting(new ArchiveStore(false));
const gaps = await import('../server/mediaGaps.ts');
const { MIN_FACTS } = await import('../server/textUtils.ts');
const { getMediaDeckGapWeights } = await import('../server/mediaConfig.ts');

const dir = process.env.DATA_DIR!;
after(() => {
  gaps.__setSearchImplForTesting(null);
  fs.rmSync(dir, { recursive: true, force: true });
});
const store = () => getArchiveStore();
const queueFile = path.join(dir, 'mediaGapQueue.json');

function deckCard(title: string, opts: { hook?: boolean; facts?: number; imaged?: number; quality?: number } = {}) {
  const n = Math.max(MIN_FACTS, opts.facts ?? MIN_FACTS);
  const imaged = opts.imaged ?? 0;
  const slug = title.replace(/\W+/g, '');
  return {
    id: `cov-${slug.toLowerCase()}`,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${slug}`,
    mediaType: opts.hook ? 'image' : 'text_dominant',
    imageUrl: opts.hook ? `https://upload.wikimedia.org/wikipedia/commons/thumb/x/${slug}_hook.jpg` : undefined,
    topicQualityScore: opts.quality ?? 80,
    addedAt: new Date(Date.now() - 1000).toISOString(),
    hookSection: { title: `${title} hook`, rawText: `${title} is a subject with enough text to be a real deck at all.` },
    metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'HISTORICAL_MYSTERY' },
    facts: Array.from({ length: n }, (_, i) => ({
      id: `${slug}-f${i}`,
      title: `Fact ${i} about ${title}`,
      text: `Fact ${i} about ${title} carries well over twenty characters of substance.`,
      mediaUrl: i < imaged ? `https://upload.wikimedia.org/wikipedia/commons/thumb/y/${slug}_f${i}.jpg` : undefined,
      mediaType: i < imaged ? 'image' : undefined,
    })),
  } as any;
}
const seed = (cards: any[]) => store().hydrateFromCards(cards);
const fresh = () => { setArchiveStoreForTesting(new ArchiveStore(false)); gaps.clearMediaGapQueueForTesting(); fs.rmSync(queueFile, { force: true }); };
const cand = (url: string, extra: Record<string, unknown> = {}) =>
  ({ url, kind: 'image', source: 'test', tier: 1, attribution: 'Attr', score: 1, ...extra }) as any;
const stubSearch = (candidates: any[]) => gaps.__setSearchImplForTesting((async () => ({ candidates })) as any);

// ---------------------------------------------------------------- rankDeckMediaGap
test('rankDeckMediaGap: empty deck and fully-imaged deck score 0', () => {
  assert.equal(gaps.rankDeckMediaGap([]), 0);
  assert.equal(gaps.rankDeckMediaGap([
    { cardType: 'hook', mediaUrl: 'https://x/hook.jpg' },
    { cardType: 'fact', mediaUrl: 'https://x/f.jpg' },
    { cardType: 'summary', mediaUrl: 'https://x/s.jpg' },
  ]), 0);
});

test('rankDeckMediaGap: bare slides use default weights (fact fallback for unknown types)', () => {
  const w = getMediaDeckGapWeights();
  assert.ok(w.fact >= 1);
  const score = gaps.rankDeckMediaGap([
    { cardType: 'fact' },
    { cardType: 'fact', mediaUrl: null },
    { cardType: 'fact', mediaUrl: '' },
    { cardType: 'hook', mediaUrl: 'https://x/hook.jpg' },
    { cardType: 'mystery-type' },
  ]);
  // 3 fact gaps + unknown type falls back to the fact weight.
  assert.equal(score, 4 * w.fact);
});

test('rankDeckMediaGap: custom MEDIA_DECK_GAP_WEIGHTS are honoured', () => {
  const prev = process.env.MEDIA_DECK_GAP_WEIGHTS;
  try {
    process.env.MEDIA_DECK_GAP_WEIGHTS = 'fact:3,summary:1,hook:4';
    assert.equal(gaps.rankDeckMediaGap([{ cardType: 'hook' }, { cardType: 'fact' }, { cardType: 'summary' }]), 8);
    assert.equal(gaps.rankDeckMediaGap([{ cardType: 'unknown' }]), 3, 'unknown falls back to fact weight');
  } finally {
    if (prev === undefined) delete process.env.MEDIA_DECK_GAP_WEIGHTS; else process.env.MEDIA_DECK_GAP_WEIGHTS = prev;
  }
});

test('rankDeckMediaGap: malformed weight config falls back to defaults', () => {
  const prev = process.env.MEDIA_DECK_GAP_WEIGHTS;
  try {
    process.env.MEDIA_DECK_GAP_WEIGHTS = 'not-a-weight-list';
    assert.ok(gaps.rankDeckMediaGap([{ cardType: 'fact' }]) > 0);
  } finally {
    if (prev === undefined) delete process.env.MEDIA_DECK_GAP_WEIGHTS; else process.env.MEDIA_DECK_GAP_WEIGHTS = prev;
  }
});

// --------------------------------------------------- applyChapterMediaEnrichment
test('enrichment: assigns distinct candidates in order, maps video kind, drops null attribution', async () => {
  stubSearch([cand('https://x/1.jpg'), cand('https://x/2.mp4', { kind: 'video', attribution: undefined }), cand('https://x/3.jpg')]);
  const out = await gaps.applyChapterMediaEnrichment('Title', 'Cat', [
    { chapterIndex: 0, sectionTitle: 'A' }, { chapterIndex: 2, sectionTitle: 'B' }, { chapterIndex: 5, sectionTitle: 'C' },
  ]);
  assert.deepEqual([...out.entries()], [
    [0, { mediaType: 'image', mediaUrl: 'https://x/1.jpg', mediaAttribution: 'Attr' }],
    [2, { mediaType: 'video', mediaUrl: 'https://x/2.mp4', mediaAttribution: null }],
    [5, { mediaType: 'image', mediaUrl: 'https://x/3.jpg', mediaAttribution: 'Attr' }],
  ]);
});

test('enrichment: skips a candidate that repeats the previous chapter asset', async () => {
  stubSearch([cand('https://x/same.jpg'), cand('https://x/same.jpg'), cand('https://x/next.jpg')]);
  const out = await gaps.applyChapterMediaEnrichment('Title', 'Cat', [{ chapterIndex: 0 }, { chapterIndex: 1 }]);
  assert.equal(out.get(0)?.mediaUrl, 'https://x/same.jpg');
  assert.equal(out.get(1)?.mediaUrl, 'https://x/next.jpg');
});

test('enrichment: exhausting the pool omits later holes', async () => {
  stubSearch([cand('https://x/only.jpg')]);
  const out = await gaps.applyChapterMediaEnrichment('Title', 'Cat', [{ chapterIndex: 0 }, { chapterIndex: 1 }, { chapterIndex: 2 }]);
  assert.deepEqual([...out.keys()], [0]);
});

test('enrichment: empty chapters, empty query, empty/throwing search all return empty', async () => {
  stubSearch([cand('https://x/1.jpg')]);
  assert.equal((await gaps.applyChapterMediaEnrichment('Title', 'Cat', [])).size, 0);
  assert.equal((await gaps.applyChapterMediaEnrichment('', '', [{ chapterIndex: 0 }])).size, 0);
  // Category alone is a usable query.
  assert.equal((await gaps.applyChapterMediaEnrichment('', 'Cat', [{ chapterIndex: 0 }])).size, 1);
  stubSearch([]);
  assert.equal((await gaps.applyChapterMediaEnrichment('Title', 'Cat', [{ chapterIndex: 0 }])).size, 0);
  gaps.__setSearchImplForTesting((async () => { throw new Error('offline'); }) as any);
  assert.equal((await gaps.applyChapterMediaEnrichment('Title', 'Cat', [{ chapterIndex: 0 }])).size, 0);
});

test('enrichment: maxHoles caps the holes examined (min 1), and contextText is accepted', async () => {
  stubSearch([cand('https://x/1.jpg'), cand('https://x/2.jpg'), cand('https://x/3.jpg')]);
  const capped = await gaps.applyChapterMediaEnrichment('Title', 'Cat',
    [{ chapterIndex: 0 }, { chapterIndex: 1 }, { chapterIndex: 2 }], { maxHoles: 2, contextText: 'extra context' });
  assert.deepEqual([...capped.keys()], [0, 1]);
  const minOne = await gaps.applyChapterMediaEnrichment('Title', 'Cat', [{ chapterIndex: 7 }], { maxHoles: 0 });
  assert.deepEqual([...minOne.keys()], [7]);
});

// ------------------------------------------------------------- demand edge cases
test('noteServedCardsForMedia: empty list, null cards and unknown ids are no-ops', () => {
  fresh();
  assert.equal(gaps.noteServedCardsForMedia([]), 0);
  assert.equal(gaps.noteServedCardsForMedia([null as any, undefined as any, {} as any, { id: 'no-such-topic' } as any]), 0);
  assert.equal(gaps.getQueuedGaps().length, 0);
});

test('noteServedCardsForMedia: facts with videoUrl or youtubeVideoId count as covered', async () => {
  fresh();
  await seed([deckCard('Video Facts', { hook: true, facts: MIN_FACTS, imaged: 0 })]);
  const card: any = await store().getTopicCardPayload('cov-videofacts');
  card.facts[0].videoUrl = 'https://x/v.mp4';
  card.facts[1].youtubeVideoId = 'abc123';
  assert.equal(gaps.noteServedCardsForMedia([card]), 2, 'fact cap (2) binds before the remaining holes');
  assert.ok(gaps.getQueuedGaps().every((g) => g.slotIndex !== 1 && g.slotIndex !== 2));
});

test('noteServedChapters: empty chapters, unknown topic, and negative index are no-ops', async () => {
  fresh();
  await seed([deckCard('Chap Edge', { hook: true, facts: MIN_FACTS, imaged: MIN_FACTS })]);
  assert.equal(gaps.noteServedChapters('cov-chapedge', []), 0);
  assert.equal(gaps.noteServedChapters('no-such-topic', [{ chapterIndex: 0 }]), 0);
  assert.equal(gaps.noteServedChapters('cov-chapedge', [{ chapterIndex: -1 }]), 0);
  assert.equal(gaps.getQueuedGaps().length, 0);
});

test('noteServedChapters: disabled chapter media flag queues nothing', async () => {
  const prev = process.env.MEDIA_FLAG_CHAPTER_MEDIA;
  try {
    process.env.MEDIA_FLAG_CHAPTER_MEDIA = '0';
    fresh();
    await seed([deckCard('Chap Off', { hook: true, facts: MIN_FACTS, imaged: MIN_FACTS })]);
    assert.equal(gaps.noteServedChapters('cov-chapoff', [{ chapterIndex: 0 }]), 0);
  } finally {
    if (prev === undefined) delete process.env.MEDIA_FLAG_CHAPTER_MEDIA; else process.env.MEDIA_FLAG_CHAPTER_MEDIA = prev;
  }
});

// --------------------------------------------------------------- peekArchiveGaps
test('peekArchiveGaps: limit 0 returns nothing; skipIds excludes topics; quality order', async () => {
  fresh();
  await seed([
    deckCard('Low Quality', { hook: false, facts: MIN_FACTS, imaged: 0, quality: 10 }),
    deckCard('High Quality', { hook: false, facts: MIN_FACTS, imaged: 0, quality: 99 }),
    deckCard('Skipped Top', { hook: false, facts: MIN_FACTS, imaged: 0, quality: 100 }),
  ]);
  assert.deepEqual(await gaps.peekArchiveGaps(0, new Set()), []);
  const all = await gaps.peekArchiveGaps(10, new Set());
  assert.equal(all[0].topicId, 'cov-skippedtop', 'highest quality hook gap first');
  const without = await gaps.peekArchiveGaps(10, new Set(['cov-skippedtop', 'cov-highquality']));
  assert.deepEqual([...new Set(without.map((g) => g.topicId))], ['cov-lowquality']);
  const one = await gaps.peekArchiveGaps(1, new Set());
  assert.equal(one.length, 1);
  assert.equal(one[0].kind, 'hook');
});

test('peekArchiveGaps: fact gaps only for media-having decks, capped by limit', async () => {
  fresh();
  await seed([
    deckCard('Hooked Bare', { hook: true, facts: MIN_FACTS, imaged: 0, quality: 90 }),
    deckCard('Hookless', { hook: false, facts: MIN_FACTS, imaged: 0, quality: 80 }),
  ]);
  const found = await gaps.peekArchiveGaps(3, new Set());
  // Hook gap for the hook-less deck first, then fact holes of the hooked deck.
  assert.equal(found[0].kind, 'hook');
  assert.equal(found[0].topicId, 'cov-hookless');
  assert.ok(found.slice(1).every((g) => g.kind === 'fact' && g.topicId === 'cov-hookedbare'));
  assert.ok(found.length <= 3);
});

// ------------------------------------------------------------------- stats/queue
test('getMediaGapStats derives demandQueued from the live queue; __testEnqueueGap defaults', () => {
  fresh();
  gaps.__testEnqueueGap({ topicId: 't1', kind: 'hook', slotIndex: 0 });
  gaps.__testEnqueueGap({ topicId: 't2', kind: 'fact', slotIndex: 1, priority: 40, attempts: 2, title: 'T2' });
  const s = gaps.getMediaGapStats();
  assert.equal(s.queued, 2);
  assert.equal(s.demandQueued, 1, 'only the default (demand) priority counts');
  const [a, b] = gaps.getQueuedGaps();
  assert.equal(a.key, 't1:hook:0'); assert.equal(a.priority, 100); assert.equal(a.attempts, 0); assert.equal(a.category, 'Test');
  assert.equal(b.title, 'T2'); assert.equal(b.attempts, 2);
  const copy = gaps.getMediaGapStats();
  assert.notEqual(copy, s, 'stats are returned as a copy');
});

// ------------------------------------------------------- persistence edge cases
test('restoreMediaGapQueue: malformed files, non-array gaps, and bad entries return 0 / skip', () => {
  fresh();
  fs.writeFileSync(queueFile, '{not json');
  assert.equal(gaps.restoreMediaGapQueue(), 0);
  fs.writeFileSync(queueFile, JSON.stringify({ gaps: 'nope' }));
  assert.equal(gaps.restoreMediaGapQueue(), 0);
  fs.writeFileSync(queueFile, JSON.stringify({ gaps: [
    { key: 'x:hook:0' }, // no topicId
    { topicId: 'x' }, // no key
    null,
    { key: 'ok:hook:0', topicId: 'ok', kind: 'hook', slotIndex: 0, title: 'Ok', category: 'C', priority: 100, attempts: 3, lastAttemptAt: Date.now() },
  ] }));
  assert.equal(gaps.restoreMediaGapQueue(), 1, 'only the well-formed entry restores');
  // Duplicates are not double-counted on a second restore.
  assert.equal(gaps.restoreMediaGapQueue(), 0);
  assert.equal(gaps.getQueuedGaps().find((g) => g.key === 'ok:hook:0')?.attempts, 3, 'cooling entries keep attempt history');
});

test('persist merges on-disk attempt history instead of resetting it', () => {
  fresh();
  gaps.__testEnqueueGap({ topicId: 'merge', kind: 'hook', slotIndex: 0, attempts: 1 });
  // Another writer persisted a newer, higher-attempt snapshot.
  fs.writeFileSync(queueFile, JSON.stringify({ gaps: [
    { key: 'merge:hook:0', topicId: 'merge', kind: 'hook', slotIndex: 0, title: '', category: 'Test', priority: 60, attempts: 3, lastAttemptAt: Date.now() },
  ] }));
  gaps.flushMediaGapQueue();
  const entry = gaps.getQueuedGaps().find((g) => g.key === 'merge:hook:0')!;
  assert.equal(entry.attempts, 3, 'higher on-disk attempts win');
  assert.equal(entry.priority, 100, 'priority takes the max');
});

test('persist drops long-expired attempted slots but keeps never-attempted ones', () => {
  fresh();
  gaps.__testEnqueueGap({ topicId: 'fresh', kind: 'hook', slotIndex: 0 });
  gaps.__testEnqueueGap({ topicId: 'stale', kind: 'hook', slotIndex: 0, attempts: 4 });
  gaps.getQueuedGaps().find((g) => g.key === 'stale:hook:0')!.lastAttemptAt = Date.now() - 1000 * 60 * 60 * 24 * 100;
  gaps.flushMediaGapQueue();
  assert.deepEqual(gaps.getQueuedGaps().map((g) => g.key), ['fresh:hook:0']);
});

// ---------------------------------------------------------------- runMediaGapPass
test('runMediaGapPass: disabled flag returns empty without touching the queue', async () => {
  const prev = process.env.MEDIA_FLAG_MEDIA_GAPS;
  try {
    process.env.MEDIA_FLAG_MEDIA_GAPS = '0';
    fresh();
    gaps.__testEnqueueGap({ topicId: 'off', kind: 'hook', slotIndex: 0 });
    assert.deepEqual(await gaps.runMediaGapPass({ force: true }), { attempted: 0, filledSlots: 0, topics: 0, ms: 0, demand: 0, sweep: 0 });
    assert.equal(gaps.getQueuedGaps().length, 1);
  } finally {
    if (prev === undefined) delete process.env.MEDIA_FLAG_MEDIA_GAPS; else process.env.MEDIA_FLAG_MEDIA_GAPS = prev;
  }
});

test('runMediaGapPass: empty store and empty queue returns empty', async () => {
  fresh();
  assert.deepEqual(await gaps.runMediaGapPass({ force: true, minIntervalMs: 0 }), { attempted: 0, filledSlots: 0, topics: 0, ms: 0, demand: 0, sweep: 0 });
});

// ------------------------------------------------------ hydrateMissingChapterMedia
test('hydrateMissingChapterMedia: fills via one stubbed search, writes rows, marks attempts', async () => {
  fresh();
  await seed([deckCard('Hydrate', { hook: true, facts: MIN_FACTS, imaged: MIN_FACTS })]);
  store().seedChaptersForTesting([
    { topicId: 'cov-hydrate', chapterIndex: 0, sectionTitle: 'A', passages: ['p'], mediaUrl: null, mediaType: null, mediaAttribution: null },
    { topicId: 'cov-hydrate', chapterIndex: 1, sectionTitle: 'B', passages: ['p'], mediaUrl: null, mediaType: null, mediaAttribution: null },
  ] as any);
  stubSearch([cand('https://x/h0.jpg'), cand('https://x/h1.jpg')]);
  const r = await gaps.hydrateMissingChapterMedia({ topicLimit: 1, limit: 10 });
  assert.equal(r.topics, 1); assert.equal(r.chapters, 2); assert.equal(r.filled, 2);
  assert.equal(store().getTopicChapters('cov-hydrate', -1, 5).filter((c) => c.mediaUrl).length, 2);
  const queued = gaps.getQueuedGaps().filter((g) => g.kind === 'chapter');
  assert.equal(queued.length, 2);
  assert.ok(queued.every((g) => g.attempts === 1), 'hydrated chapters carry an attempt');
});

test('hydrateMissingChapterMedia: search failure fills nothing and respects caps', async () => {
  fresh();
  await seed([deckCard('Hydrate Fail', { hook: true, facts: MIN_FACTS, imaged: MIN_FACTS })]);
  store().seedChaptersForTesting([
    { topicId: 'cov-hydratefail', chapterIndex: 0, sectionTitle: 'A', passages: ['p'], mediaUrl: null, mediaType: null, mediaAttribution: null },
  ] as any);
  gaps.__setSearchImplForTesting((async () => { throw new Error('down'); }) as any);
  const r = await gaps.hydrateMissingChapterMedia({ topicLimit: 1 });
  assert.deepEqual(r, { topics: 1, chapters: 1, filled: 0 });
  // topicLimit 0 is clamped to 1 (Math.max(1, ...)), so the topic is still visited.
  assert.deepEqual(await gaps.hydrateMissingChapterMedia({ topicLimit: 0 }), { topics: 1, chapters: 1, filled: 0 });
});

// ------------------------------------------------------------------ coverage pct
test('getMediaCoverageStats: pool cards drive video/fact counts and pct denominators', async () => {
  fresh();
  const cards: any[] = [
    { id: 'p1', imageUrl: 'https://x/1.jpg', facts: [
      { mediaUrl: 'https://x/f1.jpg' }, { videoUrl: 'https://x/v.mp4' }, {} ] },
    { id: 'p2', mediaType: 'video', youtubeVideoId: 'yt1', facts: [] },
    { id: 'p3', facts: [{ youtubeVideoId: 'yt2' }] },
  ];
  const c = await gaps.getMediaCoverageStats(cards);
  assert.equal(c.pool.topics, 3);
  assert.equal(c.pool.hooks.withMedia, 2);
  assert.equal(c.pool.videos, 1, 'mediaType video counts once');
  assert.deepEqual(c.pool.facts, { total: 4, withMedia: 3 });
  assert.equal(c.pct.poolHooks, 66.7);
  assert.equal(c.pct.poolFacts, 75);
  assert.equal(c.pct.archiveHooks, 0, 'empty archive: pct is 0, not NaN');
  assert.equal(c.pct.archiveFactSlides, 0);
  assert.equal(c.pct.archiveChapters, 0);
  assert.equal(c.pct.archiveSlides, 0);
});
