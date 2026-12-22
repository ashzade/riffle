import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { classifyUnsafeMedia, computeVisualScore } from '../server/mediaQualityFilters.js';
import { passHardGates } from '../server/mediaScoring.js';
import { generateFeed } from '../server/feedEngine.js';
import { cleanCard, setCardsInPoolForTesting } from '../server/contentPool.js';
import { clearMetricsStoreForTesting, recordMetricEvent } from '../server/metricsStore.js';
import { clearUserSignalsForTesting, recordUserSignal } from '../server/userSignals.js';
import { DEFAULT_FEED_CONFIG, resetFeedConfig, configureFeedConfig } from '../src/config/feedConfig.js';
import { formatFeedReasonLabel } from '../src/utils/categoryCadence.js';
import { enqueueTelemetryEvent } from '../server/telemetryQueue.js';
import { getAnalyticsDashboardMetrics } from '../server/analyticsStore.js';
import { getArchiveStore } from '../server/archiveStore.js';
import { sharePreviewMiddleware } from '../server/share.js';
import type { MediaCandidate, RiffleCard } from '../server/types.js';
import fs from 'fs';
import os from 'os';
import path from 'path';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function makeCandidate(overrides: Partial<MediaCandidate> = {}): MediaCandidate {
  return {
    source: 'wikimedia',
    tier: 4,
    kind: 'image',
    url: 'https://upload.wikimedia.org/wikipedia/commons/a/a1/Harbor_1912.jpg',
    keys: ['https://upload.wikimedia.org/wikipedia/commons/a/a1/Harbor_1912.jpg'],
    title: 'Harbor scene in 1912',
    description: 'Archival harbor photograph',
    categories: ['Historical photographs'],
    license: 'Public Domain',
    attribution: 'Wikimedia Commons · Public Domain',
    width: 1200,
    height: 800,
    features: { relevance: 0.9, quality: 0.9, visual: 0.85 },
    provenance: { query: 'harbor', rung: 1, rank: 1 },
    ...overrides,
  };
}

function makeFeedCard(
  id: string,
  opts: { group?: string; addedAt?: string; relatedTopics?: string[]; title?: string } = {}
): RiffleCard {
  const title = opts.title || `V1 Topic ${id}`;
  const group = opts.group || 'HISTORY_MYSTERY';
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType: 'image',
    imageUrl: `https://example.org/${id}.jpg`,
    hookSection: {
      title,
      rawText: `${title} is a documented historical discovery preserved in public archives around the region.`,
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: group,
      parentCategory: `Category:${group}`,
    },
    facts: [
      `${title} relied on bronze gearwork calibrated to track seasonal lunar cycles with remarkable mechanical precision.`,
      `Archival harbor manifests from Alexandria recorded ceramic amphorae shipped across Mediterranean trade routes.`,
      `Surveyors using iron transit levels mapped limestone aqueduct gradients across twenty-two kilometers of hillside.`,
      `Glassblowers in Murano mixed manganese dioxide into molten silica to eliminate greenish iron tinting.`,
      `Clockmakers adopted tempered blue steel hairsprings so maritime chronometers kept accurate longitude at sea.`,
    ].map((text, idx) => ({
      id: `${id}_fact_${idx + 1}`,
      title: `${title} detail ${idx + 1}`,
      text,
      focusTag: group,
    })),
    relatedTopics: opts.relatedTopics ?? [],
    addedAt: opts.addedAt,
  };
}

beforeEach(() => {
  resetFeedConfig();
  clearMetricsStoreForTesting();
  clearUserSignalsForTesting();
  setCardsInPoolForTesting([]);
});

test('Media safety: suppresses graphic imagery, nudity, and non-subject icons while allowing flag topics', () => {
  assert.equal(
    classifyUnsafeMedia({
      url: 'https://example.org/corpse_photo.jpg',
      title: 'Corpse recovered from site',
    }),
    'graphic'
  );
  assert.equal(
    classifyUnsafeMedia({
      url: 'https://example.org/classical_statue.jpg',
      title: 'Sculpture with nudity in gallery',
    }),
    'graphic'
  );
  assert.equal(
    classifyUnsafeMedia({
      url: 'https://example.org/memorial_coffin.jpg',
      title: 'Wooden coffin carried in procession',
      sensitiveSubject: true,
    }),
    'graphic'
  );

  // Flag/coat of arms suppressed on regular topics, allowed when the topic itself is about flags
  assert.equal(
    classifyUnsafeMedia({
      url: 'https://example.org/Flag_of_Country.svg',
      title: 'File:Flag_of_Country.svg',
      topicTitle: 'Portsmouth Harbor',
    }),
    'non_subject'
  );
  assert.equal(
    classifyUnsafeMedia({
      url: 'https://example.org/Flag_of_Nepal.svg',
      title: 'File:Flag_of_Nepal.svg',
      topicTitle: 'Flag of Nepal',
    }),
    null
  );

  const visualBlocked = computeVisualScore({
    url: 'https://example.org/commons-logo.svg',
    filename: 'File:Commons-logo.svg',
    width: 1200,
    height: 800,
    topicTitle: 'Ancient Canal',
  });
  assert.equal(visualBlocked.passed, false);
  assert.ok(visualBlocked.reasons.includes('non_subject_icon'));

  const gateGraphic = passHardGates(
    makeCandidate({ url: 'https://example.org/gory_scene.jpg', title: 'Gory battlefield scene' })
  );
  assert.equal(gateGraphic.ok, false);
  assert.equal(gateGraphic.reason, 'blocked');

  const gateSafe = passHardGates(makeCandidate());
  assert.equal(gateSafe.ok, true);
});

test('Feed ordering: returning visitors see unseen topics published since lastVisitAt first (even >14d old)', () => {
  configureFeedConfig({ flags: { poolsVarietyAndResurfacing: true } });
  const now = Date.parse('2026-08-01T12:00:00Z');
  const lastVisitAt = now - 30 * DAY_MS;

  const pool: RiffleCard[] = [
    makeFeedCard('old_1', { group: 'SCIENCE', addedAt: new Date(now - 60 * DAY_MS).toISOString() }),
    makeFeedCard('old_2', { group: 'OCEANOGRAPHY', addedAt: new Date(now - 50 * DAY_MS).toISOString() }),
    makeFeedCard('old_3', { group: 'ENGINEERING', addedAt: new Date(now - 45 * DAY_MS).toISOString() }),
    // Published 20 days ago — older than 14 days, but newer than lastVisitAt (30 days ago)
    makeFeedCard('since_a', { group: 'ASTRONOMY', addedAt: new Date(now - 20 * DAY_MS).toISOString() }),
    makeFeedCard('since_b', { group: 'BOTANY', addedAt: new Date(now - 2 * DAY_MS).toISOString() }),
    makeFeedCard('since_c', { group: 'ART_CULTURE', addedAt: new Date(now - 1 * DAY_MS).toISOString() }),
  ];
  for (const c of pool) {
    recordMetricEvent(c.id, 'impression');
    recordMetricEvent(c.id, 'completion');
  }
  setCardsInPoolForTesting(pool);

  const res = generateFeed({ deviceId: 'dev_ret_v1', lastVisitAt, limit: 6, batchSeed: 'ret-1' }, now);
  assert.equal(res.cards.length, 6);
  const firstThreeIds = new Set(res.cards.slice(0, 3).map((c) => c.id));
  assert.deepEqual(firstThreeIds, new Set(['since_a', 'since_b', 'since_c']));
  assert.ok(res.cards.slice(0, 3).every((c) => c.metadata.feedPool === 'new_arrivals'));
  assert.ok(res.cards.slice(0, 3).every((c) => c.metadata.feedReason === 'New since your last visit'));
});

test('Feed ordering: matched pool emits Related to / Because you explored reasons when personalized', () => {
  configureFeedConfig({ flags: { poolsVarietyAndResurfacing: true } });
  const now = Date.parse('2026-08-01T12:00:00Z');
  const categories = ['ASTRONOMY', 'OCEANOGRAPHY', 'BOTANY', 'ENGINEERING', 'GEOLOGY', 'ART_CULTURE'];
  const pool: RiffleCard[] = categories.map((group, idx) =>
    makeFeedCard(`m_${idx}`, {
      group,
      title: `Personalized Topic ${idx}`,
      relatedTopics: idx === 1 ? ['Personalized Topic 0'] : [],
      addedAt: new Date(now - 30 * DAY_MS).toISOString(),
    })
  );
  setCardsInPoolForTesting(pool);

  // Give m_0 engagement signals so alphaEff and personal relevance clear thresholds
  for (let i = 0; i < 6; i++) {
    recordUserSignal('dev_pers_v1', 'm_0', 'completion', now - (i + 1) * HOUR_MS);
  }
  recordUserSignal('dev_pers_v1', 'm_0', 'save', now - HOUR_MS);

  const res = generateFeed({ deviceId: 'dev_pers_v1', seenIds: ['m_0'], limit: 5, batchSeed: 'pers-1' }, now);
  const reasons = res.cards.map((c) => c.metadata.feedReason).filter(Boolean) as string[];
  assert.ok(
    reasons.some((r) => r.startsWith('Related to ') || r.startsWith('Because you explored ')),
    `expected personalized reason label, got: ${JSON.stringify(reasons)}`
  );
});

test('Feed reason formatting: converts raw enum strings into reader-facing labels', () => {
  assert.equal(formatFeedReasonLabel('Because you explored CULTURAL_LORE'), 'Because you explored Myths & Lore');
  assert.equal(
    formatFeedReasonLabel('Because you explored SCIENTIFIC_PHENOMENON'),
    'Because you explored Science Oddities',
  );
  assert.equal(formatFeedReasonLabel('Because you explored SCIENCE'), 'Because you explored Science');
  assert.equal(formatFeedReasonLabel('Because you explored Category:Cryptids'), 'Because you explored Cryptids');
  assert.equal(formatFeedReasonLabel('Something different'), 'Something different');
  assert.equal(formatFeedReasonLabel("Today's topic"), "Today's topic");
});

test('Feed ordering: Because you explored reason formats raw enum parentCategory values', () => {
  configureFeedConfig({ flags: { poolsVarietyAndResurfacing: true } });
  const now = Date.parse('2026-08-01T12:00:00Z');
  const pool: RiffleCard[] = [
    makeFeedCard('lore_0', {
      group: 'CULTURAL_LORE',
      title: 'Folklore Anchor',
      addedAt: new Date(now - 30 * DAY_MS).toISOString(),
    }),
    makeFeedCard('lore_1', {
      group: 'CULTURAL_LORE',
      title: 'Folklore Followup',
      addedAt: new Date(now - 30 * DAY_MS).toISOString(),
    }),
  ];
  // Simulate legacy cards where parentCategory holds the raw enum string.
  pool[0].metadata.parentCategory = 'CULTURAL_LORE';
  pool[1].metadata.parentCategory = 'CULTURAL_LORE';
  setCardsInPoolForTesting(pool);

  for (let i = 0; i < 6; i++) {
    recordUserSignal('dev_lore_v1', 'lore_0', 'completion', now - (i + 1) * HOUR_MS);
  }
  recordUserSignal('dev_lore_v1', 'lore_0', 'save', now - HOUR_MS);

  const res = generateFeed({ deviceId: 'dev_lore_v1', seenIds: ['lore_0'], limit: 2, batchSeed: 'lore-1' }, now);
  const exploredReasons = res.cards
    .map((c) => c.metadata.feedReason)
    .filter((r): r is string => Boolean(r && r.startsWith('Because you explored ')));
  assert.ok(exploredReasons.length > 0, `expected explored reason, got: ${JSON.stringify(res.cards.map((c) => c.metadata.feedReason))}`);
  assert.ok(exploredReasons.every((r) => !r.includes('CULTURAL_LORE')));
  assert.ok(exploredReasons.every((r) => r === 'Because you explored Myths & Lore'));
});

test('Hook bounding: cleanCard enforces <=45-word complete-sentence cap', () => {
  const longHook = [
    'The ancient observatory stood atop the windswept limestone ridge for over four centuries while astronomers tracked planetary conjunctions across the northern horizon.',
    'Scholars traveled from distant port cities with brass astrolabes and hand-copied star tables to verify each seasonal equinox measurement before winter storms arrived.',
    'Today its surviving stone quadrants remain aligned with the solstice sunrise in remarkable preservation.',
  ].join(' ');
  const card = makeFeedCard('hook_cap', { group: 'ASTRONOMY' });
  card.hookSection.rawText = longHook;
  const cleaned = cleanCard(card);
  assert.ok(cleaned !== null);
  const words = cleaned.hookSection.rawText.trim().split(/\s+/);
  assert.ok(words.length <= 45, `expected <=45 words, got ${words.length}`);
  assert.match(cleaned.hookSection.rawText.trim(), /[.!?]$/);
});

test('Analytics V1: tracks TTFC, first-visit first-topic deck open rate, topics/session, and returning sessions/week', () => {
  const day1 = Date.parse('2026-09-01T10:00:00Z');
  const day3 = Date.parse('2026-09-03T10:00:00Z');
  const before = getAnalyticsDashboardMetrics(day3);

  // First-time visitor opens app, sees first topic with 420ms TTFC, and swipes into deck
  enqueueTelemetryEvent({
    deviceId: 'v1_first_visitor',
    cardId: 'c_first',
    topicId: 't_first',
    eventType: 'TOPIC_VIEW',
    timestamp: new Date(day1).toISOString(),
    metadata: { ttfcMs: 420, isFirstVisit: true, isFirstTopic: true },
  });
  enqueueTelemetryEvent({
    deviceId: 'v1_first_visitor',
    cardId: 'c_first',
    topicId: 't_first',
    eventType: 'DECK_OPENED',
    timestamp: new Date(day1 + 5000).toISOString(),
    metadata: { isFirstVisit: true, isFirstTopic: true },
  });
  // Returning device across two UTC days
  enqueueTelemetryEvent({
    deviceId: 'v1_returning_dev',
    cardId: 'c_r1',
    topicId: 't_r1',
    eventType: 'TOPIC_VIEW',
    timestamp: new Date(day1).toISOString(),
    metadata: { ttfcMs: 680, isFirstVisit: false, isFirstTopic: true },
  });
  enqueueTelemetryEvent({
    deviceId: 'v1_returning_dev',
    cardId: 'c_r2',
    topicId: 't_r2',
    eventType: 'TOPIC_VIEW',
    timestamp: new Date(day3).toISOString(),
    metadata: { isFirstVisit: false, isFirstTopic: false },
  });
  enqueueTelemetryEvent({
    deviceId: 'v1_returning_dev',
    cardId: 'c_r3',
    topicId: 't_r3',
    eventType: 'TOPIC_VIEW',
    timestamp: new Date(day3 + 1000).toISOString(),
    metadata: { isFirstVisit: false, isFirstTopic: false },
  });

  const after = getAnalyticsDashboardMetrics(day3);
  assert.ok(after.ttfc.count >= before.ttfc.count + 2);
  assert.ok(after.ttfc.p50Ms > 0);
  assert.ok(after.ttfc.p95Ms >= after.ttfc.p50Ms);
  assert.equal(
    after.funnel.firstVisitFirstTopicImpressions - before.funnel.firstVisitFirstTopicImpressions,
    1
  );
  assert.equal(
    after.funnel.firstVisitFirstTopicDeckOpened - before.funnel.firstVisitFirstTopicDeckOpened,
    1
  );
  assert.ok(after.funnel.firstVisitDeckOpenRate > 0);
  assert.ok(after.rates.topicsPerSessionAvg >= 1);
  assert.ok(after.rates.topicsPerSessionMedian >= 1);
  assert.ok(after.rates.returningDevicesCount >= before.rates.returningDevicesCount + 1);
  assert.ok(after.rates.sessionsPerWeek > 0);
});

test('Analytics V1: tracks per-view MEDIA_LOAD_FAILED (image & video) and MISSING_MEDIA_IMPRESSION guardrails', () => {
  const day = Date.parse('2026-09-05T12:00:00Z');
  const before = getAnalyticsDashboardMetrics(day);

  for (let i = 0; i < 4; i++) {
    enqueueTelemetryEvent({
      deviceId: 'dev_guard_1',
      cardId: `cg_${i}`,
      topicId: `tg_${i}`,
      eventType: 'TOPIC_VIEW',
      timestamp: new Date(day + i * 100).toISOString(),
    });
  }
  enqueueTelemetryEvent({
    deviceId: 'dev_guard_1',
    cardId: 'cg_0',
    topicId: 'tg_0',
    eventType: 'MEDIA_LOAD_FAILED',
    metadata: { mediaKind: 'image', reason: 'img_error' },
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_guard_1',
    cardId: 'cg_1',
    topicId: 'tg_1',
    eventType: 'MEDIA_LOAD_FAILED',
    metadata: { mediaKind: 'video', reason: 'youtube_player_error' },
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_guard_1',
    cardId: 'cg_2',
    topicId: 'tg_2',
    eventType: 'MISSING_MEDIA_IMPRESSION',
    metadata: { slideIndex: 0 },
  });

  const after = getAnalyticsDashboardMetrics(day);
  assert.equal(after.qualityGuardrails.brokenImagesTotal - before.qualityGuardrails.brokenImagesTotal, 1);
  assert.equal(after.qualityGuardrails.brokenVideosTotal - before.qualityGuardrails.brokenVideosTotal, 1);
  assert.equal(after.qualityGuardrails.missingMediaTotal - before.qualityGuardrails.missingMediaTotal, 1);
  assert.ok(after.qualityGuardrails.brokenImagesPer1kViews > 0);
  assert.ok(after.qualityGuardrails.brokenVideosPer1kViews > 0);
  assert.ok(after.qualityGuardrails.missingMediaPer1kViews > 0);
  assert.ok(after.qualityGuardrails.brokenMediaPer1kViews > 0);
});

test('Config defaults: introCadenceAndHelpGesture and freshFeedCache default to true', () => {
  assert.equal(DEFAULT_FEED_CONFIG.flags.introCadenceAndHelpGesture, true);
  assert.equal(DEFAULT_FEED_CONFIG.flags.freshFeedCache, true);
});

test('Share OG middleware: injects OG tags for retired archive topics and passes through cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-og-'));
  const htmlPath = path.join(tmpDir, 'index.html');
  fs.writeFileSync(
    htmlPath,
    '<!doctype html><html><head><title>Riffle</title><meta name="description" content="d" /><meta property="og:title" content="Riffle" /><meta property="og:description" content="d" /><meta property="og:type" content="website" /><meta property="og:url" content="https://riffle.app/" /><meta name="twitter:card" content="summary" /></head><body></body></html>',
    'utf-8'
  );

  try {
    const store = getArchiveStore();
    const retiredCard = makeFeedCard('og_retired_test', { title: 'Lost Observatory of Ulugh Beg' });
    store.seedArchiveForTesting([retiredCard]);
    await store.retireTopic('og_retired_test');

    const mw = sharePreviewMiddleware(htmlPath, true);
    let sentHtml = '';
    let nextCalled = false;
    await mw(
      {
        method: 'GET',
        query: { t: 'og_retired_test' },
        headers: { accept: 'text/html' },
        protocol: 'https',
        get: (h: string) => (h.toLowerCase() === 'host' ? 'riffle.app' : ''),
      } as any,
      {
        type() {
          return this;
        },
        send(body: string) {
          sentHtml = body;
          return this;
        },
      } as any,
      () => {
        nextCalled = true;
      }
    );

    assert.equal(nextCalled, false);
    assert.ok(sentHtml.includes('This Riffle story has been retired'));
    assert.ok(sentHtml.includes('This topic is no longer available'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
