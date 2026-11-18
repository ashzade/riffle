/**
 * Phase 6 — archive backfill, idempotency & backup snapshot.
 *
 *  - cardToDeckSlides: text-only cards stay mediaType 'none' end to end
 *    (global guardrail 4 — no forced fallback images)
 *  - upsertCards idempotency: re-ingesting a card under its stable id
 *    enriches the existing row, never mints a second topic
 *  - normalizeTopicKey: the title-dedupe key the backfill and the
 *    6h/pool refresh use to refuse double-harvesting the same article
 *    under different id schemes (the DYK bug, docs/v2/phase_6)
 *  - exportArchiveSnapshot / loadArchiveSnapshot round-trip: the JSON
 *    backup a fresh environment hydrates from (docs/v2/phase_6 task 1.3)
 *  - HTTP (opt-in, PHASE6_TEST_BASE): /api/share/topic returns
 *    { status: 'retired', topic } for a retired id, and chapter
 *    pagination streams in ascending index order
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

import {
  ArchiveStore,
  cardToDeckSlides,
  exportArchiveSnapshot,
  loadArchiveSnapshot,
} from '../server/archiveStore.js';
import { normalizeTopicKey } from '../server/textUtils.js';
import { DATA_DIR } from '../server/paths.js';
import type { RiffleCard } from '../server/types.js';

const BASE = process.env.PHASE6_TEST_BASE || '';

/** Synthetic card factory (in-memory mode — never touches Postgres). */
function makeCard(id: string, over: Partial<RiffleCard> = {}): RiffleCard {
  return {
    id,
    title: `Topic ${id}`,
    sourceUrl: `https://en.wikipedia.org/wiki/T_${id}`,
    mediaType: 'image',
    imageUrl: `https://example.com/${id}.jpg`,
    hookSection: { title: `Hook ${id}`, rawText: 'A '.repeat(30).trim() },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'HISTORICAL_MYSTERY',
    },
    facts: [
      {
        id: `${id}-f1`,
        title: `Fact one ${id}`,
        text: 'A fact about the topic, long enough to survive the floor.',
        focusTag: undefined,
        score: 80,
        labelSource: 'content',
        mediaType: 'text_dominant',
      },
    ],
    ...over,
  };
}

test('deck slides: text-only card stays mediaType "none" (no forced fallback image)', () => {
  const card = makeCard('text-only', {
    mediaType: 'text_dominant',
    imageUrl: undefined,
    videoUrl: undefined,
    youtubeVideoId: undefined,
  });
  const slides = cardToDeckSlides(card);
  assert.ok(slides.length >= 2, 'hook + at least one fact');
  for (const s of slides) {
    assert.equal(s.mediaType, 'none', `slide ${s.slideIndex} must be media-less`);
    assert.equal(s.mediaUrl, null);
  }
});

test('deck slides: verified media rides on the hook slide only', () => {
  const card = makeCard('with-img');
  const slides = cardToDeckSlides(card);
  const [hook, ...rest] = slides;
  assert.equal(hook.mediaType, 'image');
  assert.equal(hook.mediaUrl, 'https://example.com/with-img.jpg');
  for (const s of rest) assert.notEqual(s.mediaType, 'image');
});

test('upsert idempotency: same stable id re-ingest enriches, never duplicates', async () => {
  const store = new ArchiveStore(false);
  await store.upsertCards([makeCard('same-1', { topicQualityScore: 10 })]);
  await store.upsertCards([makeCard('same-1', { topicQualityScore: 55 })]);
  assert.equal(store.size, 1);
  assert.equal(store.getTopic('same-1')?.topic?.qualityScore, 55);
});

test('normalizeTopicKey: the dedupe key strips articles, case and punctuation', () => {
  // The DYK double-harvest: the same article ingested under two id schemes
  // ("wiki-dyk-<hash>" vs the stable id) is refused on the second pass by
  // this key, not by the id (docs/v2/phase_6).
  assert.equal(
    normalizeTopicKey('The Odessa Steppe Mystery'),
    normalizeTopicKey('odessa steppe mystery!!'),
  );
  assert.equal(normalizeTopicKey('A Rose By Any Other Name'), 'rosebyanyothername');
  assert.notEqual(
    normalizeTopicKey('Titanic'),
    normalizeTopicKey('RMS Titanic'),
  );
});

test('snapshot round-trip: exportArchiveSnapshot → loadArchiveSnapshot', async () => {
  // Test DATA_DIR is /tmp/riffle-test-data (npm test), so this file never
  // touches the project's data/archive-snapshot.json.
  const snapFile = path.resolve(DATA_DIR, 'archive-snapshot.json');
  const hadExisting = fs.existsSync(snapFile);
  const existing = hadExisting ? fs.readFileSync(snapFile, 'utf-8') : null;
  try {
    const cards: RiffleCard[] = [
      makeCard('snap-1', { title: 'Snapshot Alpha' }),
      makeCard('snap-2', { title: 'Snapshot Beta' }),
    ];
    // Retired topics never make it into a snapshot (the caller filters;
    // we only ever export active cards).
    const file = await exportArchiveSnapshot(cards);
    assert.equal(file, snapFile);
    assert.ok(fs.existsSync(file));

    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.equal(raw.schema, 'riffle-archive-snapshot/v1');
    assert.equal(raw.count, 2);
    assert.deepEqual(
      raw.cards.map((c: RiffleCard) => c.id).sort(),
      ['snap-1', 'snap-2'],
    );

    const loaded = await loadArchiveSnapshot();
    assert.equal(loaded.length, 2);
    assert.ok(loaded.some((c) => c.id === 'snap-1' && c.title === 'Snapshot Alpha'));
    assert.ok(loaded.every((c) => c.hookSection?.rawText), 'cards hydrate with hook text');
  } finally {
    if (hadExisting && existing) fs.writeFileSync(snapFile, existing, 'utf-8');
    else if (fs.existsSync(snapFile)) fs.unlinkSync(snapFile);
  }
});

test(
  'HTTP: /api/share/topic returns { status: "retired" } for a retired id',
  { skip: !BASE ? 'set PHASE6_TEST_BASE=http://localhost:PORT to run HTTP checks' : false, timeout: 20000 },
  async () => {
    const { pool } = await import('../src/db/index.js');
    const r = await pool!.query(`SELECT id FROM topics WHERE retired_at IS NOT NULL LIMIT 1`);
    assert.ok(r.rows.length > 0, 'test DB must contain a retired topic');
    const res = await fetch(`${BASE}/api/share/topic?cardId=${encodeURIComponent(r.rows[0].id)}`);
    assert.equal(res.status, 200);
    const body: any = await res.json();
    assert.equal(body.status, 'retired');
    assert.ok(body.topic?.id, 'retired payload carries the topic');
  }
);

test(
  'HTTP: /api/topics/:id/chapters streams ordered chapter pages',
  { skip: !BASE ? 'set PHASE6_TEST_BASE=http://localhost:PORT to run HTTP checks' : false, timeout: 20000 },
  async () => {
    const { pool } = await import('../src/db/index.js');
    const r = await pool!.query(`
      SELECT t.id AS tid, COUNT(*) AS n
      FROM topics t JOIN topic_chapters ch ON ch.topic_id = t.id
      WHERE t.retired_at IS NULL
      GROUP BY t.id ORDER BY n DESC LIMIT 1
    `);
    assert.ok(r.rows.length > 0, 'test DB must contain a topic with chapters');
    const { tid, n } = r.rows[0] as { tid: string; n: string };
    const res = await fetch(`${BASE}/api/topics/${tid}/chapters?after=0&limit=10`);
    assert.equal(res.status, 200);
    const body: any = await res.json();
    assert.ok(Array.isArray(body.chapters));
    assert.equal(body.chapters.length, Math.min(10, Number(n)));
    const idxs = body.chapters.map((c: any) => c.chapterIndex);
    assert.deepEqual(idxs, [...idxs].sort((a, b) => a - b), 'chapters arrive in index order');
  }
);
