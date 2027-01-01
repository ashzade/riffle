/**
 * Media gap engine (docs/media-fetching.md).
 *
 * Covers the three things the old pipeline could not do:
 *   1. queue the empty media slots of a deck the feed just served (demand);
 *   2. find gaps in ARCHIVE decks, not only in the ~100 in-memory pool cards;
 *   3. write a resolved asset back onto a stored deck slide, so the next
 *      reader of that topic sees it without another fetch.
 *
 * Runs fully offline: the fill path (which would hit the network) is never
 * entered — the queue, the dedupe/cooldown rules, the sweep's candidate
 * selection and the store write path are what is under test.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-gaps-'));
process.env.LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-gaps-logs-'));
process.env.MEDIA_GAP_PASS_ENABLED = '1';
process.env.MEDIA_GAP_FACT_SLOTS = '2';
process.env.MEDIA_GAP_COOLDOWN_MS = '600000';

const { ArchiveStore, getArchiveStore, setArchiveStoreForTesting } = await import('../server/archiveStore.ts');

// Force the in-memory store: this file must not open the real Postgres pool
// (the suite runs in parallel and Supabase's pooler caps at 15 clients).
setArchiveStoreForTesting(new ArchiveStore(false));
const gaps = await import('../server/mediaGaps.ts');
const { MIN_FACTS } = await import('../server/textUtils.ts');
const { getMediaGapFactSlots, getMediaGapCooldownMs } = await import('../server/mediaConfig.ts');

const dir = process.env.DATA_DIR!;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const store = () => getArchiveStore();

/**
 * Seed decks. In memory mode `upsertCards()` only indexes rows, so the deck
 * slides come from `hydrateFromCards()` - the same call the boot path makes
 * when Postgres is unavailable.
 */
async function seed(cards: any[]) {
  store().hydrateFromCards(cards);
}

/** A deck card: optional hook media, `facts` facts of which `imaged` carry art. */
function deckCard(
  title: string,
  opts: { hook?: boolean; facts?: number; imaged?: number; quality?: number } = {}
) {
  const n = Math.max(MIN_FACTS, opts.facts ?? MIN_FACTS + 1);
  const imaged = opts.imaged ?? 0;
  const slug = title.replace(/\W+/g, '');
  return {
    id: `gap-${slug.toLowerCase()}`,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${slug}`,
    mediaType: opts.hook ? 'image' : 'text_dominant',
    imageUrl: opts.hook ? `https://upload.wikimedia.org/wikipedia/commons/thumb/x/${slug}_hook.jpg` : undefined,
    topicQualityScore: opts.quality ?? 80,
    addedAt: new Date(Date.now() - 1000).toISOString(),
    hookSection: {
      title: `${title} hook`,
      rawText: `${title} is a subject with enough text to be a real deck at all.`,
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'HISTORICAL_MYSTERY',
    },
    facts: Array.from({ length: n }, (_, i) => ({
      id: `${slug}-f${i}`,
      title: `Fact ${i} about ${title}`,
      text: `Fact ${i} about ${title} carries well over twenty characters of substance.`,
      mediaUrl:
        i < imaged ? `https://upload.wikimedia.org/wikipedia/commons/thumb/y/${slug}_f${i}.jpg` : undefined,
      mediaType: i < imaged ? 'image' : undefined,
    })),
  } as any;
}

test('demand: a served deck queues one gap per empty slot (hook capped facts)', async () => {
  await seed([deckCard('Demand Alpha', { hook: false, facts: 6, imaged: 1 })]);
  gaps.clearMediaGapQueueForTesting();

  const card = (await store().getTopicCardPayload('gap-demandalpha'))!;
  const added = gaps.noteServedCardsForMedia([card as any]);
  const queued = gaps.getQueuedGaps();

  assert.ok(added > 0, 'gaps were queued');
  assert.ok(
    queued.some((g) => g.topicId === 'gap-demandalpha' && g.kind === 'hook'),
    'the media-less hook is queued'
  );
  // 6 facts, 1 already imaged -> 5 gaps, capped by MEDIA_GAP_FACT_SLOTS.
  assert.equal(queued.filter((g) => g.kind === 'fact').length, Math.min(getMediaGapFactSlots(), 5));
  assert.ok(
    queued.every((g) => g.priority === 100),
    'reader-facing slots outrank the background sweep'
  );

  // Queued indexes must point at slides that really are empty (0 = hook).
  const slides = await store().getTopicSlides('gap-demandalpha');
  for (const g of queued.filter((x) => x.kind === 'fact')) {
    const slide = slides.find((sl) => sl.slideIndex === g.slotIndex)!;
    assert.ok(slide, `slide ${g.slotIndex} exists`);
    assert.ok(!slide.mediaUrl, 'the queued slide carries no media');
  }
});

test('demand: re-serving the same deck adds nothing (per-slot dedupe)', async () => {
  const card = (await store().getTopicCardPayload('gap-demandalpha'))!;
  const before = gaps.getQueuedGaps().length;
  gaps.noteServedCardsForMedia([card as any]);
  gaps.noteServedCardsForMedia([card as any]);
  assert.equal(gaps.getQueuedGaps().length, before, 'the queue is idempotent');
});

test('demand: a fully imaged deck queues nothing', async () => {
  gaps.clearMediaGapQueueForTesting();
  await seed([deckCard('Fully Covered', { hook: true, facts: MIN_FACTS, imaged: MIN_FACTS })]);
  const card = (await store().getTopicCardPayload('gap-fullycovered'))!;
  assert.equal(gaps.noteServedCardsForMedia([card as any]), 0);
  assert.equal(gaps.getQueuedGaps().length, 0);
});

test('sweep: an ARCHIVE-only deck is a gap even though it is not in the pool', async () => {
  gaps.clearMediaGapQueueForTesting();
  await seed([
    deckCard('Archive Poor', { hook: false, facts: 5, imaged: 0, quality: 70 }),
    deckCard('Archive Rich', { hook: true, facts: 5, imaged: 5, quality: 95 }),
  ]);

  // The old pipeline only ever walked `cardPool`; this deck is archive-only.
  const found = await gaps.peekArchiveGaps(10, new Set());
  const ids = new Set(found.map((g) => g.topicId));
  assert.ok(ids.has('gap-archivepoor'), 'the media-less archive deck is surfaced');
  assert.ok(!ids.has('gap-archiverich'), 'a fully imaged deck is not a gap');
  assert.ok(
    found.every((g) => g.priority < 100),
    'sweep slots sit below demand slots'
  );
});

test('coverage: the gauge counts hooks, fact slides and chapters separately', async () => {
  const coverage = await gaps.getMediaCoverageStats([]);
  assert.equal(coverage.pool.topics, 0, 'no pool cards were passed');
  assert.ok(coverage.archive.hooks.total >= 2);
  assert.ok(coverage.archive.hooks.withMedia < coverage.archive.hooks.total);
  assert.ok(coverage.archive.slides.total > 0, 'deck slides are counted');
  assert.ok(coverage.pct.archiveHooks > 0 && coverage.pct.archiveHooks < 100);
  assert.equal(typeof coverage.gaps.queued, 'number');
});

test('store: setSlideMedia fills a hook, syncs the row, and rejects unknown slides', async () => {
  const id = 'gap-writepath';
  await seed([deckCard('Write Path', { hook: false, facts: MIN_FACTS, imaged: 0 })]);
  assert.equal(store().getTopic(id)!.topic.hasMedia, false);

  const hookUrl = 'https://upload.wikimedia.org/wikipedia/commons/thumb/z/hook.jpg';
  assert.equal(
    await store().setSlideMedia(id, 0, {
      mediaType: 'image',
      mediaUrl: hookUrl,
      mediaSource: 'Wikimedia Commons',
      mediaTier: 2,
      mediaAttribution: 'Test',
    }),
    true
  );
  const row = store().getTopic(id)!.topic;
  assert.equal(row.hasMedia, true, 'the serving index sees the hook now');
  assert.equal(row.mediaUrl, hookUrl);

  assert.equal(
    await store().setSlideMedia(id, 2, {
      mediaType: 'image',
      mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/z/f2.jpg',
      mediaSource: 'Wikimedia Commons',
      mediaTier: 2,
    }),
    true
  );
  assert.equal(await store().setSlideMedia(id, 99, { mediaType: 'image', mediaUrl: 'x' }), false);

  const card = (await store().getTopicCardPayload(id))! as any;
  assert.equal(card.imageUrl, hookUrl);
  assert.equal(card.mediaType, 'image', 'the deck is no longer text_dominant');
  assert.equal(card.facts[1].mediaUrl, 'https://upload.wikimedia.org/wikipedia/commons/thumb/z/f2.jpg');

  const coverage = await gaps.getMediaCoverageStats([]);
  assert.ok(
    coverage.archive.slides.byType.fact.withMedia > 0,
    'the written fact slide is counted by the gauge'
  );
});

test('store: a video write keeps the poster + youtube id', async () => {
  const id = 'gap-videowrite';
  await seed([deckCard('Video Write', { hook: false, facts: MIN_FACTS, imaged: 0 })]);
  assert.equal(
    await store().setSlideMedia(id, 0, {
      mediaType: 'video',
      mediaUrl: 'yt:dQw4-wmB1Yg',
      youtubeVideoId: 'dQw4-wmB1Yg',
      videoThumbnailUrl: 'https://i.ytimg.com/vi/dQw4-wmB1Yg/hqdefault.jpg',
      mediaSource: 'youtube',
      mediaTier: 3,
    }),
    true
  );
  const card = (await store().getTopicCardPayload(id))! as any;
  assert.equal(card.mediaType, 'video');
  assert.equal(card.youtubeVideoId, 'dQw4-wmB1Yg');
  assert.equal(card.videoThumbnailUrl, 'https://i.ytimg.com/vi/dQw4-wmB1Yg/hqdefault.jpg');
});

test('cooldown: an attempted slot is not re-queued while it is cooling down', async () => {
  gaps.clearMediaGapQueueForTesting();
  const id = 'gap-cooldown';
  await seed([deckCard('Cooldown', { hook: false, facts: MIN_FACTS, imaged: 0 })]);
  const card = (await store().getTopicCardPayload(id))!;
  gaps.noteServedCardsForMedia([card as any]);
  const hook = gaps.getQueuedGaps().find((g) => g.kind === 'hook')!;
  assert.ok(hook);

  // Simulate one failed attempt (what `markAttempt` does after a miss).
  hook.attempts = 1;
  hook.lastAttemptAt = Date.now();
  gaps.noteServedCardsForMedia([card as any]);
  assert.equal(
    gaps.getQueuedGaps().find((g) => g.key === hook.key)!.attempts,
    1,
    'a cooling-down slot is not reset or duplicated'
  );

  // Once the cooldown expires, the same slot is re-queued for another try.
  hook.lastAttemptAt = Date.now() - getMediaGapCooldownMs() - 1;
  gaps.noteServedCardsForMedia([card as any]);
  assert.equal(gaps.getQueuedGaps().some((g) => g.key === hook.key), true);
});

test('persistence: the queue round-trips through disk', async () => {
  gaps.clearMediaGapQueueForTesting();
  await seed([deckCard('Persisted', { hook: false, facts: MIN_FACTS, imaged: 0 })]);
  gaps.noteServedCardsForMedia([(await store().getTopicCardPayload('gap-persisted'))!] as any);
  const before = gaps.getQueuedGaps().map((g) => g.key).sort();
  assert.ok(before.length > 0);

  gaps.flushMediaGapQueue();
  gaps.clearMediaGapQueueForTesting();
  assert.equal(gaps.getQueuedGaps().length, 0);
  const restored = gaps.restoreMediaGapQueue();
  assert.ok(restored >= 1, `restored ${restored}`);
  assert.deepEqual(gaps.getQueuedGaps().map((g) => g.key).sort(), before);
});

test('demand: a served chapter batch queues its media-less chapters', async () => {
  gaps.clearMediaGapQueueForTesting();
  setArchiveStoreForTesting(new ArchiveStore(false)); // isolated store: the sweep is store-wide
  await seed([deckCard('Chapter Reader', { hook: true, facts: MIN_FACTS, imaged: MIN_FACTS })]);
  const id = 'gap-chapterreader';
  store().seedChaptersForTesting([
    { topicId: id, chapterIndex: 0, sectionTitle: 'Early life', passages: ['A long enough passage about early life.'], mediaUrl: null, mediaType: null, mediaAttribution: null },
    { topicId: id, chapterIndex: 1, sectionTitle: 'Career', passages: ['A long enough passage about the career.'], mediaUrl: null, mediaType: null, mediaAttribution: null },
    { topicId: id, chapterIndex: 2, sectionTitle: 'Legacy', passages: ['Already imaged chapter.'], mediaUrl: 'https://example.com/legacy.jpg', mediaType: 'image', mediaAttribution: null },
  ] as any);

  const added = gaps.noteServedChapters(id, [
    { chapterIndex: 0, sectionTitle: 'Early life', passages: ['A long enough passage.'] },
    { chapterIndex: 1, sectionTitle: 'Career', passages: ['A long enough passage.'] },
    { chapterIndex: 2, sectionTitle: 'Legacy', passages: ['Already imaged chapter.'] },
  ]);
  assert.equal(added, 2, 'only the two media-less chapters are gaps');
  const queued = gaps.getQueuedGaps();
  assert.deepEqual(queued.map((g) => g.slotIndex).sort(), [0, 1]);
  assert.ok(queued.every((g) => g.kind === 'chapter' && g.priority === 100));

  // Re-serving the same batch adds nothing.
  gaps.noteServedChapters(id, [{ chapterIndex: 0, sectionTitle: 'Early life' }]);
  assert.equal(gaps.getQueuedGaps().length, 2);
});

test('store: setChapterMedia persists the resolved asset on the chapter row', async () => {
  const id = 'gap-chapterwrite';
  await seed([deckCard('Chapter Write', { hook: true, facts: MIN_FACTS, imaged: MIN_FACTS })]);
  store().seedChaptersForTesting([
    { topicId: id, chapterIndex: 0, sectionTitle: 'S', passages: ['p'], mediaUrl: null, mediaType: null, mediaAttribution: null },
  ] as any);
  assert.equal(store().getTopicChapters(id, -1, 5)[0].mediaUrl, null);

  assert.equal(
    await store().setChapterMedia(id, 0, {
      mediaType: 'image',
      mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/q/ch0.jpg',
      mediaSource: 'Wikimedia Commons',
      mediaTier: 2,
    }),
    true
  );
  assert.equal(store().getTopicChapters(id, -1, 5)[0].mediaUrl, 'https://upload.wikimedia.org/wikipedia/commons/thumb/q/ch0.jpg');
  assert.equal(await store().setChapterMedia(id, 77, { mediaType: 'image', mediaUrl: 'x' }), false);

  const coverage = await gaps.getMediaCoverageStats([]);
  assert.ok(coverage.archive.chapters.withMedia > 0, 'the gauge sees chapter media');
});

test('sweep: chapter gaps are collected and rank below deck slots', async () => {
  gaps.clearMediaGapQueueForTesting();
  setArchiveStoreForTesting(new ArchiveStore(false)); // isolated store: the sweep is store-wide
  await seed([deckCard('Sweep Chapters', { hook: true, facts: MIN_FACTS, imaged: 0 })]);
  store().seedChaptersForTesting([
    { topicId: 'gap-sweepchapters', chapterIndex: 0, sectionTitle: 'A', passages: ['x'], mediaUrl: null, mediaType: null, mediaAttribution: null },
  ] as any);
  const found = await gaps.peekArchiveGaps(8, new Set());
  const chapterGaps = found.filter((g) => g.kind === 'chapter');
  assert.ok(chapterGaps.length > 0, 'chapter gaps are surfaced by the sweep');
  const factGaps = found.filter((g) => g.kind === 'fact');
  if (factGaps.length) {
    assert.ok(chapterGaps[0].priority < factGaps[0].priority, 'chapters rank behind deck facts');
  }
});

test('pass fairness: the budget spreads across topics, and the interval gates re-runs', async () => {
  gaps.clearMediaGapQueueForTesting();
  setArchiveStoreForTesting(new ArchiveStore(false));
  const offline = {
    MEDIA_WIKIDATA_ENTITY: 'http://127.0.0.1:9/entity',
    MEDIA_WIKIPEDIA_API: 'http://127.0.0.1:9/w/api.php',
    MEDIA_COMMONS_SEARCH: 'http://127.0.0.1:9/w/commons',
    MEDIA_YOUTUBE_API: 'http://127.0.0.1:9/youtube',
    MEDIA_OPENverse: 'http://127.0.0.1:9/openverse',
    FlickrApiKey: '',
    IMG_SEARCH_API: '',
    IMG_SEARCH_KEY: '',
    MEDIA_SEARCH_TIMEOUT_MS: '250',
    MEDIA_MAX_CANDIDATES: '1',
  };
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(offline)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }

  // Three media-less topics, each with plenty of empty slides.
  await seed([
    deckCard('Fair One', { hook: false, facts: MIN_FACTS, imaged: 0 }),
    deckCard('Fair Two', { hook: false, facts: MIN_FACTS, imaged: 0 }),
    deckCard('Fair Three', { hook: false, facts: MIN_FACTS, imaged: 0 }),
  ]);
  // Give each of them a full deck worth of demand-queued gaps.
  for (const title of ['Fair One', 'Fair Two', 'Fair Three']) {
    const id = `gap-${title.replace(/\s+/g, '')}`;
    for (let i = 0; i < 4; i++) gaps.__testEnqueueGap({ topicId: id, kind: 'fact', slotIndex: i + 1, title });
  }

  try {
    const pass = await gaps.runMediaGapPass({ topics: 2, slotsPerTopic: 1, force: true, minIntervalMs: 0 });
    // The cap is what matters: 2 topics x 1 slot, never 4 slots on one topic.
    assert.equal(pass.topics, 2, 'a pass touches exactly `topics` topics');
    assert.equal(pass.attempted, 2, 'at most topics * slotsPerTopic slots are attempted');
    assert.equal(pass.filledSlots, 0, 'the offline cascade fills nothing');

    // Immediate re-run is gated by the min interval; force bypasses it.
    const gated = await gaps.runMediaGapPass({ topics: 2, slotsPerTopic: 1, minIntervalMs: 60_000 });
    assert.equal(gated.attempted, 0, 'an immediate re-run is gated by the interval');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('a fresh store still builds a complete deck (no gap engine coupling)', async () => {
  const fresh = new ArchiveStore(false);
  fresh.hydrateFromCards([deckCard('Fresh Store', { hook: true, facts: MIN_FACTS, imaged: MIN_FACTS })]);
  const slides = await fresh.getTopicSlides('gap-freshstore');
  assert.equal(slides.length, MIN_FACTS + 1);
  assert.equal(slides.filter((sl) => !sl.mediaUrl).length, 0, 'every slide carries media');
});

test('pickBestCandidateForContext matches each slide to its closest contextual candidate and falls back to 0', () => {
  const cands = [
    { title: 'Scottish loch landscape', description: 'Calm waters in the Highlands', categories: ['Scotland'] },
    { title: 'Water horse sculpture', description: 'Bronze kelpie statue in Falkirk', categories: ['Sculpture', 'Kelpie'] },
    { title: 'Antique woodcut print', description: 'Illustrated horse emerging from river', categories: ['Folklore'] },
  ];
  assert.equal(
    gaps.pickBestCandidateForContext(cands, 'The famous bronze kelpie sculpture stands in Falkirk.'),
    1
  );
  assert.equal(
    gaps.pickBestCandidateForContext(cands, 'An antique woodcut illustrated the folklore creature near a river.'),
    2
  );
  assert.equal(
    gaps.pickBestCandidateForContext(cands, 'No shared vocabulary whatsoever zzz qqq.'),
    0
  );
  assert.equal(gaps.pickBestCandidateForContext([], 'anything'), -1);
});
