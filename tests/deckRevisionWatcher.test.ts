import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  parseWikipediaSource,
  isNewerRevision,
  fetchLatestWikipediaRevisions,
  checkDeckRevisions,
  loadStaleDeckQueue,
  planPendingRebuildBatch,
  markStaleDeckStatus,
} from '../server/deckPipeline/revisionWatcher.js';
import type { RiffleCard } from '../server/types.js';

function cardFixture(overrides: Partial<RiffleCard> & { sourceRevisionId?: string } = {}): RiffleCard {
  const { sourceRevisionId, id, title, sourceUrl, hookSection, metadata, facts } = overrides;
  return {
    id: id ?? 'card-1',
    title: title ?? 'Chernobyl disaster',
    sourceUrl: sourceUrl ?? 'https://en.wikipedia.org/wiki/Chernobyl_disaster',
    mediaType: 'text_dominant',
    hookSection: hookSection ?? { title: 'Overview', rawText: 'At 1:23 a.m. the reactor exploded.' },
    metadata: metadata ?? {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'SCIENTIFIC_PHENOMENON',
      deckProvenance: 'riffle-pipeline',
      sourceRevisionId,
    },
    facts: facts ?? [],
  };
}

function makeTempQueuePath(): { dir: string; queuePath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-rev-watch-'));
  return { dir, queuePath: path.join(dir, 'staleDecksQueue.json') };
}

test('parseWikipediaSource accepts valid HTTPS Wikipedia article URLs', () => {
  const parsed = parseWikipediaSource('https://en.wikipedia.org/wiki/Jesus_of_Nazareth');
  assert.deepEqual(parsed, {
    origin: 'https://en.wikipedia.org',
    title: 'Jesus of Nazareth',
    canonicalUrl: 'https://en.wikipedia.org/wiki/Jesus_of_Nazareth',
  });

  const simple = parseWikipediaSource('https://simple.wikipedia.org/wiki/Moon');
  assert.equal(simple?.origin, 'https://simple.wikipedia.org');
  assert.equal(simple?.title, 'Moon');
});

test('parseWikipediaSource rejects non-HTTPS, non-Wikipedia, credentialed, and non-article URLs', () => {
  assert.equal(parseWikipediaSource('http://en.wikipedia.org/wiki/Moon'), null);
  assert.equal(parseWikipediaSource('https://example.com/wiki/Moon'), null);
  assert.equal(parseWikipediaSource('https://en.wikipedia.org.evil.com/wiki/Moon'), null);
  assert.equal(parseWikipediaSource('https://user:pass@en.wikipedia.org/wiki/Moon'), null);
  assert.equal(parseWikipediaSource('https://en.wikipedia.org:8443/wiki/Moon'), null);
  assert.equal(parseWikipediaSource('https://en.wikipedia.org/w/index.php?oldid=123'), null);
  assert.equal(parseWikipediaSource('http://127.0.0.1/wiki/Moon'), null);
  assert.equal(parseWikipediaSource(undefined), null);
});

test('isNewerRevision only returns true for strictly newer numeric revision IDs', () => {
  assert.equal(isNewerRevision('100', '101'), true);
  assert.equal(isNewerRevision('1385265076', '1390639833'), true);
  assert.equal(isNewerRevision('100', '100'), false);
  assert.equal(isNewerRevision('101', '100'), false);
  assert.equal(isNewerRevision('abc', '101'), false);
  assert.equal(isNewerRevision(undefined, '101'), false);
});

test('fetchLatestWikipediaRevisions resolves normalized and redirected titles', async () => {
  let calledUrl = '';
  const mockFetch = (async (input: string | URL | Request) => {
    calledUrl = String(input);
    return new Response(
      JSON.stringify({
        query: {
          normalized: [{ from: 'moon landing', to: 'Moon landing' }],
          redirects: [{ from: 'Moon landing', to: 'Apollo 11' }],
          pages: [
            { title: 'Apollo 11', revisions: [{ revid: 999999 }] },
            { title: 'Missing Article', missing: true },
          ],
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const map = await fetchLatestWikipediaRevisions(
    'https://en.wikipedia.org',
    ['moon landing', 'Missing Article'],
    mockFetch
  );
  assert.ok(calledUrl.startsWith('https://en.wikipedia.org/w/api.php?'));
  assert.equal(map.get('moon landing'), '999999');
  assert.equal(map.has('Missing Article'), false);
});

test('checkDeckRevisions queues stale decks, respects dryRun, and resolves rebuilt decks', async () => {
  const { dir, queuePath } = makeTempQueuePath();
  try {
    const cards = [
      cardFixture({ id: 'c-stale', title: 'Chernobyl disaster', sourceUrl: 'https://en.wikipedia.org/wiki/Chernobyl_disaster', sourceRevisionId: '100' }),
      cardFixture({ id: 'c-fresh', title: 'Apollo 11', sourceUrl: 'https://en.wikipedia.org/wiki/Apollo_11', sourceRevisionId: '250' }),
      cardFixture({ id: 'c-unstamped', title: 'Mars', sourceUrl: 'https://en.wikipedia.org/wiki/Mars', sourceRevisionId: undefined }),
    ];

    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          query: {
            pages: [
              { title: 'Chernobyl disaster', revisions: [{ revid: 150 }] },
              { title: 'Apollo 11', revisions: [{ revid: 250 }] },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const dryReport = await checkDeckRevisions({ cards, queuePath, dryRun: true, fetcher: mockFetch });
    assert.equal(dryReport.checked, 2);
    assert.equal(dryReport.staleFound, 1);
    assert.equal(dryReport.upToDate, 1);
    assert.equal(dryReport.skipped, 1);
    assert.equal(fs.existsSync(queuePath), false, 'dryRun must not write the queue file');

    const report = await checkDeckRevisions({ cards, queuePath, fetcher: mockFetch });
    assert.equal(report.newlyQueued, 1);
    assert.equal(report.stale[0].currentRevisionId, '100');
    assert.equal(report.stale[0].latestRevisionId, '150');
    assert.equal(report.stale[0].status, 'pending');

    const batch = planPendingRebuildBatch({ queuePath, maxRebuilds: 1 });
    assert.equal(batch.length, 1);
    assert.equal(batch[0].cardId, 'c-stale');

    const updated = markStaleDeckStatus('c-stale', 'queued', { queuePath });
    assert.equal(updated?.status, 'queued');
    assert.equal(updated?.attempts, 1);

    // Simulate the rebuilt deck landing in the pool at revision 150.
    const rebuiltCards = [
      cardFixture({ id: 'c-stale-v2', title: 'Chernobyl disaster', sourceUrl: 'https://en.wikipedia.org/wiki/Chernobyl_disaster', sourceRevisionId: '150' }),
      cardFixture({ id: 'c-fresh', title: 'Apollo 11', sourceUrl: 'https://en.wikipedia.org/wiki/Apollo_11', sourceRevisionId: '250' }),
    ];
    const resolvedReport = await checkDeckRevisions({ cards: rebuiltCards, queuePath, fetcher: mockFetch });
    assert.equal(resolvedReport.resolved, 1);
    assert.equal(resolvedReport.staleFound, 0);

    const persisted = loadStaleDeckQueue(queuePath);
    assert.equal(persisted.items[0].status, 'rebuilt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
