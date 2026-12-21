import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RANKING_CONFIG,
  calculateEvergreenDcrQuality,
  calculateFinalScore,
  calculateGlobalQuality,
  calculateIntrinsicQualityPrior,
} from '../server/qualityScore.js';
import {
  DEFAULT_FEED_CONFIG,
  applyFeedConfigEnvOverrides,
  configureFeedConfig,
  getFeedConfig,
  resetFeedConfig,
} from '../src/config/feedConfig.js';
import { clearMetricsStoreForTesting, recordMetricEvent } from '../server/metricsStore.js';
import { clearUserSignalsForTesting } from '../server/userSignals.js';
import { setCardsInPoolForTesting } from '../server/contentPool.js';
import { generateFeed } from '../server/feedEngine.js';
import type { CardMetricRecord, RiffleCard } from '../server/types.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function makeCard(id: string, over: Partial<RiffleCard> = {}): RiffleCard {
  const title = over.title ?? `Evergreen Topic ${id}`;
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType: 'image',
    imageUrl: `https://example.org/${id}.jpg`,
    hookSection: {
      title,
      rawText: `${title} is a verified historical anomaly preserved in primary archival records with clear provenance.`,
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'HISTORY_MYSTERY',
      parentCategory: 'Category:History',
    },
    facts: [1, 2, 3, 4, 5].map((n) => ({
      id: `${id}_f${n}`,
      title: `Fact ${n}`,
      text: `Verified archival fact number ${n} describing ${title}.`,
      focusTag: 'HISTORY_MYSTERY',
    })),
    relatedTopics: [],
    addedAt: new Date(NOW).toISOString(),
    ...over,
  };
}

function makeRecord(over: Partial<CardMetricRecord> = {}): CardMetricRecord {
  return {
    impressions: 0,
    swipes: 0,
    completions: 0,
    goDeeper: 0,
    saves: 0,
    shares: 0,
    positiveFeedback: 0,
    negativeFeedback: 0,
    visitors: 0,
    returnVisitors: 0,
    hookViewed3s: 0,
    activeDwellMs: 0,
    dwellSamples: 0,
    sourceClicks: 0,
    createdAt: new Date(NOW).toISOString(),
    downvotes: {},
    everDampened: false,
    ...over,
  };
}

beforeEach(() => {
  resetFeedConfig();
  clearMetricsStoreForTesting();
  clearUserSignalsForTesting();
  setCardsInPoolForTesting([]);
});

test('FF_EVERGREEN_DCR_RANKING defaults on and toggles cleanly via env', () => {
  // ADR-0017: evergreen DCR ranking is the default scorer; the env override
  // can still force either direction, including back to the legacy path.
  assert.equal(DEFAULT_FEED_CONFIG.flags.evergreenDcrRanking, true);
  applyFeedConfigEnvOverrides({ FF_EVERGREEN_DCR_RANKING: 'false' });
  assert.equal(getFeedConfig().flags.evergreenDcrRanking, false);
  applyFeedConfigEnvOverrides({ FF_EVERGREEN_DCR_RANKING: 'true' });
  assert.equal(getFeedConfig().flags.evergreenDcrRanking, true);
});

test('calculateFinalScore caps the zero-relevance penalty at 50% (ADR-0017)', () => {
  // Full alpha_eff (personalizationStrength 0.5) + zero relevance: exactly -50%.
  assert.equal(calculateFinalScore(0.8, 0, 0.5), 0.4);
  // No personalization (alphaEff 0) or full relevance: score unchanged.
  assert.equal(calculateFinalScore(0.8, 0, 0), 0.8);
  assert.equal(calculateFinalScore(0.8, 1, 0.5), 0.8);
});

test('calculateIntrinsicQualityPrior favors verified videos, rich decks, and works on archive stubs', () => {
  const videoRich = makeCard('v1', {
    mediaType: 'video',
    mediaTier: 1,
    videoUrl: 'https://upload.wikimedia.org/commons/demo.webm',
    facts: Array.from({ length: 8 }, (_, i) => ({
      id: `v1_${i}`,
      title: `F${i}`,
      text: `Fact ${i}`,
      focusTag: 'SCIENCE',
    })),
    takeaways: ['a', 'b', 'c'],
    relatedTopics: ['Other Topic'],
    topicQualityScore: 90,
  });
  const imageBasic = makeCard('i1', { mediaType: 'image', topicQualityScore: 50 });
  const textBare = makeCard('t1', {
    mediaType: 'text_dominant',
    imageUrl: undefined,
    topicQualityScore: 30,
  });

  const pv = calculateIntrinsicQualityPrior(videoRich);
  const pi = calculateIntrinsicQualityPrior(imageBasic);
  const pt = calculateIntrinsicQualityPrior(textBare);
  assert.ok(pv > pi && pi > pt, `expected video (${pv}) > image (${pi}) > text (${pt})`);

  const stub8 = makeCard('s8', {
    facts: [],
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'HISTORY_MYSTERY',
      archiveFactCount: 8,
    },
  });
  const full8 = makeCard('f8', {
    facts: Array.from({ length: 8 }, (_, i) => ({
      id: `f8_${i}`,
      title: `F${i}`,
      text: `Fact ${i}`,
      focusTag: 'HISTORY_MYSTERY',
    })),
  });
  assert.equal(calculateIntrinsicQualityPrior(stub8), calculateIntrinsicQualityPrior(full8));
});

test('calculateEvergreenDcrQuality starts at intrinsic prior, ignores sourceClicks, and resists age collapse', () => {
  const card = makeCard('c1', {
    mediaType: 'video',
    mediaTier: 3,
    youtubeVideoId: 'abc12345678',
    topicQualityScore: 80,
  });
  const prior = calculateIntrinsicQualityPrior(card);
  const cold = calculateEvergreenDcrQuality(makeRecord({ impressions: 0 }), card, 1, DEFAULT_RANKING_CONFIG, NOW);
  assert.ok(Math.abs(cold - prior) < 1e-12, 'zero-impression score must equal intrinsic prior');

  // External sourceClicks do not move the DCR-first score
  const noClicks = calculateEvergreenDcrQuality(
    makeRecord({ impressions: 100, completions: 20, goDeeper: 15, saves: 10 }),
    card,
    1,
    DEFAULT_RANKING_CONFIG,
    NOW
  );
  const withClicks = calculateEvergreenDcrQuality(
    makeRecord({ impressions: 100, completions: 20, goDeeper: 15, saves: 10, sourceClicks: 40 }),
    card,
    1,
    DEFAULT_RANKING_CONFIG,
    NOW
  );
  assert.equal(withClicks, noClicks);

  // Strong 30-day-old evergreen gem beats weak brand-new card under evergreen
  // scoring; ADR-0017's gentle legacy decayExponent=0.3 (÷2.8 at 30 days, was
  // ÷61.6 at 1.2) also keeps it ahead on the legacy path.
  const oldGemRec = makeRecord({
    impressions: 100,
    completions: 50,
    goDeeper: 45,
    saves: 30,
    shares: 15,
    positiveFeedback: 20,
    createdAt: new Date(NOW - 30 * DAY_MS).toISOString(),
  });
  const newWeakRec = makeRecord({
    impressions: 100,
    completions: 5,
    goDeeper: 3,
    saves: 1,
    createdAt: new Date(NOW).toISOString(),
  });

  assert.ok(
    calculateGlobalQuality(oldGemRec, DEFAULT_RANKING_CONFIG, NOW) >
      calculateGlobalQuality(newWeakRec, DEFAULT_RANKING_CONFIG, NOW),
    'gentle 0.3 legacy decay keeps the 30-day-old gem ahead of the brand-new weak card'
  );
  assert.ok(
    calculateEvergreenDcrQuality(oldGemRec, card, 1, DEFAULT_RANKING_CONFIG, NOW) >
      calculateEvergreenDcrQuality(newWeakRec, card, 1, DEFAULT_RANKING_CONFIG, NOW),
    'evergreen DCR scorer keeps 30-day-old gem ahead'
  );

  // Higher impressions hand off from prior to observed low DCR
  const lowDcrHighImp = calculateEvergreenDcrQuality(
    makeRecord({ impressions: 200, completions: 2, goDeeper: 1 }),
    card,
    1,
    DEFAULT_RANKING_CONFIG,
    NOW
  );
  assert.ok(lowDcrHighImp < prior * 0.4, 'poor observed DCR must drag score below intrinsic prior');
});

test('generateFeed ranks older rich deck ahead of newer weak deck on both legacy and evergreen paths (ADR-0017)', async () => {
  const { getMetricRecord } = await import('../server/metricsStore.js');

  const oldRichImage = makeCard('old-rich-image', {
    mediaType: 'image',
    imageUrl: 'https://example.org/rich.jpg',
    facts: Array.from({ length: 8 }, (_, i) => ({
      id: `r_${i}`,
      title: `F${i}`,
      text: `Verified archival fact ${i}.`,
      focusTag: 'ASTRONOMY',
    })),
    takeaways: ['t1', 't2', 't3'],
    relatedTopics: ['Nebula'],
    topicQualityScore: 95,
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'ASTRONOMY',
      parentCategory: 'Category:Astronomy',
    },
    addedAt: new Date(NOW - 30 * DAY_MS).toISOString(),
  });

  const newWeakImage = makeCard('new-weak-image', {
    mediaType: 'image',
    imageUrl: 'https://example.org/weak.jpg',
    topicQualityScore: 30,
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'ENGINEERING',
      parentCategory: 'Category:Engineering',
    },
    addedAt: new Date(NOW).toISOString(),
  });

  setCardsInPoolForTesting([newWeakImage, oldRichImage]);
  recordMetricEvent(oldRichImage.id, 'impression');
  recordMetricEvent(newWeakImage.id, 'impression');
  // ADR-0017: comparable impression volume on both cards so the legacy
  // comparison tests engagement strength + age, not the Laplace prior. The
  // old card is a 30-day-old gem with strong DCR; the new card is weak.
  Object.assign(getMetricRecord(oldRichImage.id), {
    createdAt: new Date(NOW - 30 * DAY_MS).toISOString(),
    impressions: 100,
    completions: 50,
    goDeeper: 45,
    saves: 30,
    shares: 15,
    positiveFeedback: 20,
  });
  Object.assign(getMetricRecord(newWeakImage.id), {
    createdAt: new Date(NOW).toISOString(),
    impressions: 100,
    completions: 5,
    goDeeper: 3,
    saves: 1,
  });

  // Disable video quota and new arrivals shuffling for a pure anchor/quality comparison
  configureFeedConfig({ videoQuotaPerBatch: 0, flags: { evergreenDcrRanking: false } });
  const legacyRes = generateFeed({
    deviceId: 'evergreen_test_legacy',
    seenIds: [],
    seenTitles: [],
    limit: 2,
    batchSeed: 'evergreen-seed',
  });
  assert.equal(
    legacyRes.cards[0].id,
    'old-rich-image',
    'ADR-0017: gentle 0.3 legacy decay keeps the 30-day-old gem above the brand-new weak card'
  );

  configureFeedConfig({ videoQuotaPerBatch: 0, flags: { evergreenDcrRanking: true } });
  const evergreenRes = generateFeed({
    deviceId: 'evergreen_test_device',
    seenIds: [],
    seenTitles: [],
    limit: 2,
    batchSeed: 'evergreen-seed',
  });
  assert.equal(evergreenRes.cards.length, 2);
  assert.equal(evergreenRes.cards[0].id, 'old-rich-image', 'evergreen DCR ranking promotes older rich card');
  assert.equal(evergreenRes.cards[1].id, 'new-weak-image');
});
