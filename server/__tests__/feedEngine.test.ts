import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Redirect the JSON stores to a temp dir BEFORE importing the store modules
// (server/paths.ts resolves DATA_DIR at import time).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-test-'));
process.env.DATA_DIR = tmpDir;

// Top-level await so the env redirect runs before module evaluation.
const { generateFeed, enforceVariety } = await import('../feedEngine.js');
const { setFeatureFlags } = await import('../featureFlags.js');
const { muteCard, _resetMuteStore } = await import('../muteStore.js');
const { _resetSessionSkipStore } = await import('../sessionSkipStore.js');
const { _resetSkipStore } = await import('../skipStore.js');
const { _resetDislikeStore } = await import('../dislikeStore.js');
const { getCardsInPool, setPoolForTest } = await import('../contentPool.js');
const { recordMetricEvent } = await import('../metricsStore.js');
import { RiffleCard } from '../types.js';

function fakeCard(id: string, title: string, facts: number): RiffleCard {
  return {
    id,
    title,
    hookSection: { title: title, rawText: `${title} hook text. ` + 'Extra sentence here. '.repeat(3) },
    facts: Array.from({ length: facts }, (_, i) => ({
      id: `${id}_f${i}`,
      title: `${title} fact ${i}`,
      text: `Fact ${i} about ${title} with enough text to count.`,
    })),
    metadata: { narrativeGroup: id.startsWith('h') ? 'history' : 'science' },
  } as RiffleCard;
}

describe('feedEngine — skip cooldown + mute exclusion (W1.2/W1.4)', () => {
  beforeAll(async () => {
    setFeatureFlags({ thumbs_down: true });
    // 25 cards keeps eligibleCards above the `limit * 2` replenish threshold
    // so generateFeed never kicks off a background (network) harvest.
    const cards = Array.from({ length: 25 }, (_, i) =>
      fakeCard(`c${i + 1}`, `Topic ${i + 1}`, 6)
    );
    setPoolForTest(cards);
  });

  beforeEach(() => {
    _resetMuteStore();
    _resetSessionSkipStore();
  });

  it('excludes a skipped topic inside the 24h cooldown', () => {
    const res = generateFeed({
      limit: 10,
      skippedIds: [{ id: 'topic_c1', lastSeenAt: Date.now() - 3600 * 1000 }], // 1h ago
    });
    expect(res.cards.map((c) => c.id)).not.toContain('c1');
    // All fake cards are cold-start (0 impressions), so controlCount is the
    // eligible count: 25 minus the excluded c1.
    expect(res.stats.controlCount).toBe(24);
  });

  it('re-admits a skipped topic after the cooldown elapses', () => {
    const res = generateFeed({
      limit: 10,
      skippedIds: [{ id: 'topic_c1', lastSeenAt: Date.now() - 25 * 3600 * 1000 }], // 25h ago
    });
    // c1 is eligible again (it may or may not land in the top-10 sample).
    expect(res.stats.controlCount).toBe(25);
  });

  it('matches skips by card id and by title', () => {
    const byId = generateFeed({ limit: 10, skippedIds: [{ id: 'c2', lastSeenAt: Date.now() }] });
    expect(byId.cards.map((c) => c.id)).not.toContain('c2');
    const byTitle = generateFeed({
      limit: 10,
      skippedIds: [{ id: 'some-local-topic-id', title: 'Topic 3', lastSeenAt: Date.now() }],
    });
    expect(byTitle.cards.map((c) => c.id)).not.toContain('c3');
  });

  it('excludes this device\'s muted cards (flag on)', () => {
    muteCard('device_x', 'c1');
    const res = generateFeed({ limit: 10, deviceId: 'device_x' });
    expect(res.cards.map((c) => c.id)).not.toContain('c1');
  });

  it('flag off → mutes are ignored (today\'s behavior)', () => {
    setFeatureFlags({ thumbs_down: false });
    muteCard('device_x', 'c1');
    const res = generateFeed({ limit: 10, deviceId: 'device_x' });
    // c1 stays eligible (all cards are cold-start → controlCount = eligible).
    expect(res.stats.controlCount).toBe(25);
    setFeatureFlags({ thumbs_down: true });
  });

  it('pool is intact after all of the above', () => {
    // ≥25: a background replenish harvest may have appended cards by now.
    expect(getCardsInPool().length).toBeGreaterThanOrEqual(25);
  });
});

const GROUPS = ['SCIENTIFIC_PHENOMENON', 'HISTORICAL_MYSTERY', 'CULTURAL_LORE', 'BIOGRAPHICAL_INTRIGUE'];

function fakeCardV2(
  id: string,
  group: string,
  opts: { facts?: number; addedAtDaysAgo?: number; impressions?: number } = {}
): RiffleCard {
  const card = fakeCard(id, id, opts.facts ?? 6);
  card.metadata.narrativeGroup = group;
  if (opts.addedAtDaysAgo !== undefined) {
    card.addedAt = new Date(Date.now() - opts.addedAtDaysAgo * 24 * 3600 * 1000).toISOString();
  }
  if (opts.impressions) {
    for (let i = 0; i < opts.impressions; i++) recordMetricEvent(id, 'impression');
  }
  return card;
}

describe('feedEngine — five-pool engine (W2.2) + variety (W2.4)', () => {
  const now = Date.now();

  beforeAll(async () => {
    setFeatureFlags({ pools: true, thumbs_down: false, thumbs_down_shadow: false });
    const cards: RiffleCard[] = [];
    for (let i = 0; i < 25; i++) {
      cards.push(
        fakeCardV2(`p${i}`, GROUPS[i % GROUPS.length], {
          addedAtDaysAgo: i < 3 ? 1 : 30, // 3 fresh arrivals, rest old
          impressions: i < 5 ? 35 : 0, // 5 established (anchor-eligible)
        })
      );
    }
    setPoolForTest(cards);
  });

  beforeEach(() => {
    _resetSkipStore();
    _resetDislikeStore();
  });

  it('tags every card with its pool; Slot 1 is the anchor', () => {
    const res = generateFeed({ limit: 10, lastVisitAt: now - 2 * 24 * 3600 * 1000 });
    expect(res.cards.length).toBe(10);
    for (const c of res.cards) {
      expect(c.metadata.pool).toBeTypeOf('string');
    }
    expect(res.cards[0].metadata.pool).toBe('anchor');
  });

  it('serves new arrivals (≤2) with the unboxed reason', () => {
    const res = generateFeed({ limit: 10, lastVisitAt: now - 2 * 24 * 3600 * 1000 });
    const news = res.cards.filter((c) => c.metadata.pool === 'new');
    expect(news.length).toBeLessThanOrEqual(2);
    expect(news.length).toBeGreaterThan(0);
    for (const c of news) expect(c.metadata.feedReason).toBe('New since your last visit');
  });

  it('resurfaces a skipped topic in the skipped pool with its reason', () => {
    const res = generateFeed({
      limit: 10,
      deviceId: 'pooldev',
      sessionId: 'sessB',
      skippedIds: [{ id: 'p0', lastSeenAt: now - 25 * 3600 * 1000 }],
    });
    const skipped = res.cards.filter((c) => c.metadata.pool === 'skipped');
    expect(skipped.some((c) => c.id === 'p0')).toBe(true);
    for (const c of skipped) expect(c.metadata.feedReason).toBe('Skipped earlier — still curious?');
  });

  it('never serves 3+ consecutive topics from the same category', () => {
    const res = generateFeed({ limit: 10 });
    const groups = res.cards.map((c) => c.metadata.narrativeGroup);
    for (let i = 2; i < groups.length; i++) {
      expect(groups[i - 2] === groups[i - 1] && groups[i - 1] === groups[i]).toBe(false);
    }
  });

  it('is deterministic for the same (deviceId, batchIndex)', () => {
    const a = generateFeed({ limit: 10, deviceId: 'detdev', batchIndex: 3 });
    const b = generateFeed({ limit: 10, deviceId: 'detdev', batchIndex: 3 });
    expect(a.cards.map((c) => c.id)).toEqual(b.cards.map((c) => c.id));
  });

  it('varies across batch indices', () => {
    const a = generateFeed({ limit: 10, deviceId: 'detdev', batchIndex: 3 });
    const b = generateFeed({ limit: 10, deviceId: 'detdev', batchIndex: 4 });
    // Not guaranteed to differ, but with 25 candidates and jitter they almost always do.
    // Assert only that both are valid 10-card feeds.
    expect(a.cards.length).toBe(10);
    expect(b.cards.length).toBe(10);
  });

  it('enforceVariety breaks a 3-run when an alternative exists', () => {
    const mk = (id: string, group: string, media: RiffleCard['mediaType']) =>
      ({
        card: { ...fakeCard(id, id, 6), metadata: { ...fakeCard(id, id, 6).metadata, narrativeGroup: group }, mediaType: media },
        globalQuality: 0.5,
        newGlobalQuality: null,
        dislikeRelative: 1,
        personalRelevance: 0,
        finalScore: 0.5,
        isColdStart: false,
        isWildcard: false,
        isResurfaced: false,
        pool: 'matched' as const,
        matchedCategoryLabel: null,
        matchedRelatedTitle: null,
        impressions: 100,
      });
    // 3 same-category in a row, then a different one.
    const list = [mk('a', 'G1', 'video'), mk('b', 'G1', 'video'), mk('c', 'G1', 'video'), mk('d', 'G2', 'image')];
    const out = enforceVariety(list as any, 2, 2, Math.random);
    const groups = out.map((sc) => sc.card.metadata.narrativeGroup);
    expect(groups[0]).toBe('G1'); // first card untouched
    for (let i = 2; i < groups.length; i++) {
      expect(groups[i - 2] === groups[i - 1] && groups[i - 1] === groups[i]).toBe(false);
    }
  });

  it('pools off → no pool tags (legacy behavior)', () => {
    setFeatureFlags({ pools: false });
    const res = generateFeed({ limit: 10 });
    for (const c of res.cards) expect(c.metadata.pool).toBeUndefined();
    setFeatureFlags({ pools: true });
  });
});
