/**
 * Coverage-debt ratchet step 1 (specs/bugs/BUG-2026-12-06T13-30-00Z): the
 * deterministic, network-free seams of server/contentPool.ts. Each test pins
 * one exported behavior that the corrected coverage gate had been hiding:
 * identity/dedup helpers, pool mutation helpers, stats, live-upgrade queue
 * gating, reported-media stripping, and the indexed-replacement fast path.
 *
 * Isolation: a throwaway DATA_DIR is written before contentPool resolves its
 * paths (same pattern as liveUpgradeQueue.test.ts), LIVE_UPGRADE_DRAIN=0 keeps
 * the queue from ever fetching, and no test performs a network call.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-contentpool-seams-'));
process.env.DATA_DIR = dataDir;
process.env.LIVE_UPGRADE_DRAIN = '0';
// Promote an indexed asset to verified after a single media_view signal so the
// fast path can be exercised without a real impression campaign.
process.env.MEDIA_INDEX_PROMOTE_IMPRESSIONS = '1';

const {
  applyIndexedReplacementToCard,
  generateCardId,
  getCardById,
  getCuratedCardByTitle,
  getPoolStats,
  mergeCardsIntoPool,
  queueLiveTopicUpgrade,
  replaceCardsInPool,
  setCardsInPoolForTesting,
  stripReportedMediaFromPool,
  persistLiveUpgradeQueue,
  persistPoolNow,
  wikiCanonicalTitle,
} = await import('../server/contentPool.js');
const {
  recordReportedMedia,
  clearReportedMediaForTesting,
} = await import('../server/reportedMediaStore.js');
const {
  recordResolution,
  recordSignal,
  _resetIndexForTesting,
} = await import('../server/mediaIndex.js');
const { CURRENT_QUALITY_VERSION } = await import('../src/utils/snippetPipeline.js');
const { MIN_FACTS } = await import('../server/textUtils.js');
import type { RiffleCard } from '../server/types.js';

const POOL_FILE = path.join(dataDir, 'contentPool.json');
const QUEUE_FILE = path.join(dataDir, 'liveTopicUpgrades.json');

function makeCard(id: string, title: string, overrides: Partial<RiffleCard> = {}): RiffleCard {
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    mediaType: 'image',
    hookSection: {
      title,
      rawText: `${title} is a remarkable historical mystery investigated across centuries of archival records.`,
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 1,
      narrativeGroup: 'HISTORICAL_MYSTERY',
      parentCategory: 'Historical enigmas',
    },
    facts: Array.from({ length: 5 }, (_, i) => ({
      id: `${id}_f_${i + 1}`,
      title: `${title} — Insight ${i + 1}`,
      text: `Distinct verified archival finding number ${i + 1} describing unique historical evidence about ${title}.`,
    })),
    ...overrides,
  };
}

test.beforeEach(() => {
  setCardsInPoolForTesting([]);
  clearReportedMediaForTesting();
  _resetIndexForTesting();
});

// ---------------------------------------------------------------------------
// Identity helpers
// ---------------------------------------------------------------------------

test('wikiCanonicalTitle prefers the API title and falls back to the requested key', () => {
  assert.equal(wikiCanonicalTitle('requested key', 'API Title'), 'API Title');
  assert.equal(wikiCanonicalTitle('requested key', null), 'requested key');
  assert.equal(wikiCanonicalTitle('requested key', ''), 'requested key');
  // The literal string "None" is what the API returns for missing titles.
  assert.equal(wikiCanonicalTitle('requested key', 'None'), 'requested key');
  // Whitespace-only titles are also treated as missing.
  assert.equal(wikiCanonicalTitle('requested key', '   '), 'requested key');
});

test('generateCardId is deterministic and collision-free for distinct inputs', () => {
  const a1 = generateCardId('Flatiron Building', 2);
  const a2 = generateCardId('Flatiron Building', 2);
  assert.equal(a1, a2);
  assert.notEqual(a1, generateCardId('Flatiron Building', 3));
  assert.notEqual(a1, generateCardId('Empire State Building', 2));
});

// ---------------------------------------------------------------------------
// Pool mutation helpers
// ---------------------------------------------------------------------------

test('mergeCardsIntoPool appends unseen cards and skips id/title collisions', () => {
  setCardsInPoolForTesting([
    makeCard('card-1', 'Original Title'),
    makeCard('card-2', 'Second Title'),
  ]);

  const added = mergeCardsIntoPool([
    makeCard('card-1', 'Renamed By Id'), // id collision → skipped
    makeCard('card-3', 'second title'), // normalized-title collision → skipped
    makeCard('card-4', 'Brand New Title'),
  ]);

  assert.equal(added, 1);
  assert.equal(getCardById('card-4')?.title, 'Brand New Title');
  assert.equal(getCardById('card-1')?.title, 'Original Title', 'the collision did not mutate the pool');
  assert.equal(mergeCardsIntoPool([]), 0);
});

test('replaceCardsInPool swaps cards whose titles match and appends the rest', () => {
  setCardsInPoolForTesting([
    makeCard('old-1', 'Replace Me'),
    makeCard('old-2', 'Keep Me'),
  ]);

  const result = replaceCardsInPool([
    makeCard('new-1', 'Replace Me'),
    makeCard('new-2', 'Fresh Entry'),
  ]);

  assert.deepEqual(result, { added: 1, replaced: 1 });
  assert.equal(getCardById('old-1'), undefined, 'title-matched card is gone');
  assert.equal(getCardById('new-1')?.title, 'Replace Me');
  assert.equal(getCardById('old-2')?.title, 'Keep Me');
  assert.equal(getCardById('new-2')?.title, 'Fresh Entry');
});

test('getCuratedCardByTitle only returns a current, fact-complete card', () => {
  setCardsInPoolForTesting([
    // Current quality but too few facts.
    makeCard('cur-1', 'Thin Deck', {
      qualityVersion: CURRENT_QUALITY_VERSION,
      facts: makeCard('x', 'y').facts.slice(0, MIN_FACTS - 1),
    }),
    // Current and complete.
    makeCard('cur-2', 'Full Deck', { qualityVersion: CURRENT_QUALITY_VERSION }),
  ]);

  assert.equal(getCuratedCardByTitle('Thin Deck'), undefined);
  assert.equal(getCuratedCardByTitle('Full Deck')?.id, 'cur-2');
  assert.equal(getCuratedCardByTitle('Not In Pool'), undefined);
  assert.equal(getCuratedCardByTitle(''), undefined);
});

test('getPoolStats tallies groups, quality versions, and refresh state', () => {
  setCardsInPoolForTesting([
    makeCard('s-1', 'One'),
    makeCard('s-2', 'Two', {
      qualityVersion: CURRENT_QUALITY_VERSION,
      metadata: {
        curationType: 'automatic',
        slotIndex: 2,
        narrativeGroup: 'BIOGRAPHICAL_INTRIGUE',
        parentCategory: 'Lives',
      },
    }),
  ]);

  const stats = getPoolStats();
  assert.equal(stats.totalCards, 2);
  assert.equal(stats.isRefreshing, false);
  assert.equal(stats.byNarrativeGroup.HISTORICAL_MYSTERY, 1);
  assert.equal(stats.byNarrativeGroup.BIOGRAPHICAL_INTRIGUE, 1);
  assert.equal(stats.byQualityVersion[`v${CURRENT_QUALITY_VERSION}`], 1);
  assert.equal(stats.byQualityVersion.v1, 1);
});

// ---------------------------------------------------------------------------
// Live-upgrade queue gating (no network: LIVE_UPGRADE_DRAIN=0)
// ---------------------------------------------------------------------------

test('queueLiveTopicUpgrade rejects blank titles before any queueing', () => {
  assert.deepEqual(queueLiveTopicUpgrade('   '), { queued: false, reason: 'invalid_title' });
  assert.deepEqual(queueLiveTopicUpgrade(''), { queued: false, reason: 'invalid_title' });
});

test('queueLiveTopicUpgrade refuses topics a pipeline deck already serves', () => {
  setCardsInPoolForTesting([
    makeCard('pipe-1', 'Deck Owned Topic', {
      qualityVersion: 1,
      metadata: {
        curationType: 'automatic',
        slotIndex: 1,
        narrativeGroup: 'HISTORICAL_MYSTERY',
        parentCategory: 'Historical enigmas',
        deckProvenance: 'riffle-pipeline',
      },
    }),
  ]);

  assert.deepEqual(queueLiveTopicUpgrade('Deck Owned Topic'), {
    queued: false,
    reason: 'pipeline_deck',
  });
});

test('queueLiveTopicUpgrade skips topics that are already current', () => {
  setCardsInPoolForTesting([
    makeCard('live-1', 'Already Current Topic', { qualityVersion: CURRENT_QUALITY_VERSION }),
  ]);

  assert.deepEqual(queueLiveTopicUpgrade('Already Current Topic'), {
    queued: false,
    reason: 'already_current',
  });
});

test('queueLiveTopicUpgrade queues an eligible topic once, and maps its narrative group', () => {
  const result = queueLiveTopicUpgrade('The Vanishing Ledger Keeper', 'space exploration');
  assert.deepEqual(result, { queued: true });
  // Dedupe gate: the same topic cannot be queued twice.
  assert.deepEqual(queueLiveTopicUpgrade('The Vanishing Ledger Keeper'), {
    queued: false,
    reason: 'already_queued',
  });

  persistLiveUpgradeQueue();
  const saved = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf-8'));
  const job = saved.queued.find((j: { title: string }) => j.title === 'The Vanishing Ledger Keeper');
  assert.ok(job, 'the queued job reached disk');
  assert.equal(job.group, 'SCIENTIFIC_PHENOMENON', '"space" maps to the scientific group');

  // A category with no signal falls back to the default group.
  queueLiveTopicUpgrade('The Silent Cartographer', 'miscellaneous');
  persistLiveUpgradeQueue();
  const saved2 = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf-8'));
  const fallback = saved2.queued.find((j: { title: string }) => j.title === 'The Silent Cartographer');
  assert.equal(fallback.group, 'HISTORICAL_MYSTERY');
});

// ---------------------------------------------------------------------------
// Reported-media stripping
// ---------------------------------------------------------------------------

test('stripReportedMediaFromPool strips card and fact media, records targets, and persists', () => {
  const cardMedia = 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Seam_target.jpg/640px-Seam_target.jpg';
  const factMedia = 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/22/Fact_target.jpg/640px-Fact_target.jpg';
  const card = makeCard('rep-1', 'Reported Media Topic', { imageUrl: cardMedia });
  card.facts[0].mediaUrl = factMedia;
  setCardsInPoolForTesting([card]);

  recordReportedMedia({ mediaId: cardMedia, mediaUrl: cardMedia });
  recordReportedMedia({ mediaId: factMedia, mediaUrl: factMedia });

  const { changedCount, targets } = stripReportedMediaFromPool();
  assert.equal(changedCount, 1);
  const cardTarget = targets.find((t) => t.factId === undefined);
  const factTarget = targets.find((t) => t.factId === 'rep-1_f_1');
  assert.ok(cardTarget, 'a card-level replacement target was recorded');
  assert.equal(cardTarget.cardId, 'rep-1');
  assert.ok(factTarget, 'a fact-level replacement target was recorded');
  assert.equal(factTarget.cardId, 'rep-1');

  // The strip is synchronous AND persisted so no later read can serve it.
  const stored = JSON.parse(fs.readFileSync(POOL_FILE, 'utf-8'));
  assert.equal(stored[0].imageUrl, undefined);
  assert.equal(stored[0].facts[0].mediaUrl, undefined);

  // A second sweep finds nothing left to strip.
  const second = stripReportedMediaFromPool();
  assert.equal(second.changedCount, 0);
});

test('stripReportedMediaFromPool can skip persistence when asked', () => {
  const mediaUrl = 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/33/No_persist.jpg/640px-No_persist.jpg';
  setCardsInPoolForTesting([makeCard('rep-2', 'No Persist Topic', { imageUrl: mediaUrl })]);
  recordReportedMedia({ mediaId: mediaUrl, mediaUrl });
  fs.rmSync(POOL_FILE, { force: true });

  const { changedCount } = stripReportedMediaFromPool({ persist: false });
  assert.equal(changedCount, 1);
  assert.ok(!fs.existsSync(POOL_FILE), 'no pool file is written when persist is false');
});

test('persistPoolNow writes the in-memory pool to disk', () => {
  setCardsInPoolForTesting([makeCard('pers-1', 'Persist Me Topic')]);
  persistPoolNow();
  const stored = JSON.parse(fs.readFileSync(POOL_FILE, 'utf-8'));
  assert.equal(stored[0].title, 'Persist Me Topic');
});

// ---------------------------------------------------------------------------
// Indexed-replacement fast path
// ---------------------------------------------------------------------------

function seedVerifiedImageAsset(topicTitle: string, url: string): void {
  const topic = { title: topicTitle, category: 'Historical enigmas', clean: topicTitle, tokens: [], aliases: [] };
  recordResolution(topic, {
    source: 'commons',
    tier: 1,
    kind: 'image',
    url,
    title: 'Seam asset',
    license: 'Public Domain',
    attribution: 'Wikimedia Commons',
    features: { relevance: 0.9, quality: 0.9, visual: 0.9 },
    provenance: { query: topicTitle, rung: 1, rank: 1 },
    keys: [url],
  }, 0.8);
  // One view promotes the asset (MEDIA_INDEX_PROMOTE_IMPRESSIONS=1).
  recordSignal({ assetKey: url, type: 'media_view', dwellMs: 100 }, [url]);
}

test('applyIndexedReplacementToCard swaps in a verified indexed image', () => {
  const goodUrl = 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/44/Index_target.jpg/960px-Index_target.jpg';
  seedVerifiedImageAsset('Indexed Seam Topic', goodUrl);

  const card = makeCard('idx-1', 'Indexed Seam Topic');
  const resolved = applyIndexedReplacementToCard(card, 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/99/Dead_asset.jpg/640px-Dead_asset.jpg');

  assert.ok(resolved, 'the verified asset was found and applied');
  assert.equal(card.imageUrl, goodUrl);
  assert.equal(card.mediaType, 'image');
  assert.equal(card.mediaSource, 'commons');
  assert.equal(card.leadAttribution, 'Wikimedia Commons');
});

test('applyIndexedReplacementToCard returns null when the only asset is the dead URL', () => {
  const deadUrl = 'https://upload.wikimedia.org/wikipedia/commons/thumb/5/55/Only_asset.jpg/960px-Only_asset.jpg';
  seedVerifiedImageAsset('Sole Asset Topic', deadUrl);

  const card = makeCard('idx-2', 'Sole Asset Topic');
  assert.equal(applyIndexedReplacementToCard(card, deadUrl), null, 'the dead asset is excluded');
  assert.equal(applyIndexedReplacementToCard(card, ''), null, 'an empty deadUrl short-circuits');
});

test('applyIndexedReplacementToCard applies a video asset with poster and embed id', () => {
  const prev = process.env.MEDIA_FLAG_VIDEOS;
  process.env.MEDIA_FLAG_VIDEOS = 'true';
  try {
    const topic = { title: 'Indexed Clip Topic', category: 'Historical enigmas', clean: 'Indexed Clip Topic', tokens: [], aliases: [] };
    const clipUrl = 'https://upload.wikimedia.org/wikipedia/commons/transcoded/6/66/Clip.webm/660px-Clip.webm.webm';
    const posterUrl = 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/77/ClipPoster.jpg/640px-ClipPoster.jpg';
    recordResolution(topic, {
      source: 'youtube',
      tier: 3,
      kind: 'video',
      url: clipUrl,
      thumbnailUrl: posterUrl,
      youtubeVideoId: 'abcDEF12345',
      // R1 (media-video-policy.md): the index read path skips stored videos
      // without a known, at-cap duration — the fixture must declare one.
      durationSec: 45,
      title: 'Archive clip',
      license: 'CC BY 2.0',
      attribution: 'Some Uploader',
      features: { relevance: 0.8, quality: 0.8, visual: 0.8 },
      provenance: { query: 'Indexed Clip Topic', rung: 3, rank: 1 },
      keys: ['yt:abcDEF12345'],
    }, 0.7);
    recordSignal({ assetKey: 'yt:abcDEF12345', type: 'media_view', dwellMs: 100 }, ['yt:abcDEF12345']);

    const card = makeCard('idx-3', 'Indexed Clip Topic');
    const resolved = applyIndexedReplacementToCard(card, 'https://example.com/dead.mp4');

    assert.ok(resolved);
    assert.equal(card.mediaType, 'video');
    assert.equal(card.videoUrl, clipUrl);
    // A YouTube asset is indexed by its thumbnail: the image slot gets the
    // poster, not the clip.
    assert.equal(card.imageUrl, posterUrl);
    assert.equal(card.youtubeVideoId, 'abcDEF12345');
  } finally {
    if (prev === undefined) delete process.env.MEDIA_FLAG_VIDEOS;
    else process.env.MEDIA_FLAG_VIDEOS = prev;
  }
});

test('index read path skips stored videos failing the duration cap; images fail open (e11s01-10)', () => {
  const prev = process.env.MEDIA_FLAG_VIDEOS;
  process.env.MEDIA_FLAG_VIDEOS = 'true';
  try {
    const seedVideo = (topicTitle: string, videoId: string, durationSec?: number): void => {
      const topic = { title: topicTitle, category: 'Historical enigmas', clean: topicTitle, tokens: [], aliases: [] };
      recordResolution(topic, {
        source: 'youtube',
        tier: 3,
        kind: 'video',
        url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        youtubeVideoId: videoId,
        ...(durationSec !== undefined ? { durationSec } : {}),
        title: 'Indexed clip',
        license: 'CC BY 2.0',
        attribution: 'Some Uploader',
        features: { relevance: 0.8, quality: 0.8, visual: 0.8 },
        provenance: { query: topicTitle, rung: 1, rank: 1 },
        keys: [`yt:${videoId}`],
      }, 0.9);
      recordSignal({ assetKey: `yt:${videoId}`, type: 'media_view', dwellMs: 100 }, [`yt:${videoId}`]);
    };
    seedVideo('Overcap Video Topic', 'capvid000001', 900);
    seedVideo('Unknown Video Topic', 'unkvid0000001');
    seedVideo('Good Video Topic', 'goodvid000001', 45);

    const replace = (title: string) =>
      applyIndexedReplacementToCard(makeCard(`dur-${title}`, title), `https://example.com/dead-${title.replace(/ /g, '-')}.mp4`);

    assert.equal(replace('Overcap Video Topic'), null, 'stored 900s video fails the 600s cap');
    assert.equal(replace('Unknown Video Topic'), null, 'stored video without duration is rejected (strict R1)');
    const good = replace('Good Video Topic');
    assert.ok(good, 'stored 45s video is served');
    assert.equal(good!.youtubeVideoId, 'goodvid000001');
  } finally {
    if (prev === undefined) delete process.env.MEDIA_FLAG_VIDEOS;
    else process.env.MEDIA_FLAG_VIDEOS = prev;
  }
});