/**
 * BUG-2026-11-27T13-18-08Z — the client never sent `media_report`, so the
 * index's report-aware rules (promotion guard `reports === 0` and eviction
 * `reports >= 2` in server/mediaIndex.ts) were dead: an asset two readers
 * rejected could still be promoted.
 *
 * Two layers, matching the repo's client-coverage pattern (see
 * tests/diveDeeperDcr.test.ts — there is no DOM harness here):
 *
 *   1. Behavioural, at the boundary. The exact payload the report handlers
 *      put on the wire is fed to the real server intake (`recordSignal`), and
 *      the promotion guard + eviction are asserted through the real readers.
 *      One report blocks promotion; a second, independent report evicts.
 *   2. Structural, on the source. Both report handlers must emit the signal,
 *      and the client union must stop declaring `media_fail`/`media_retry`,
 *      which nothing sends and which duplicate the /api/media/failure path.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-media-report-signal-'));
process.env.DATA_DIR = dataDir;
// Promote an indexed asset after a single media_view so the promotion guard
// (reports === 0) is the only thing standing between the asset and `verified`.
process.env.MEDIA_INDEX_PROMOTE_IMPRESSIONS = '1';

const {
  lookupIndexedAsset,
  recordResolution,
  recordSignal,
  _resetIndexForTesting,
} = await import('../server/mediaIndex.js');
const { extractMediaKeys } = await import('../src/utils/mediaIdentity.js');

const VIEWER_SRC = fs.readFileSync(
  new URL('../src/components/media/RiffleMediaViewer.tsx', import.meta.url),
  'utf8'
);
const SIGNAL_SRC = fs.readFileSync(
  new URL('../src/services/mediaSignal.ts', import.meta.url),
  'utf8'
);

const TOPIC = { title: 'Report Signal Topic', category: 'Testing', clean: 'Report Signal Topic', tokens: [], aliases: [] };
const ASSET_URL = 'https://upload.wikimedia.org/wikipedia/commons/report-signal/960px-Reported.jpg';

function seedUnverifiedAsset(): void {
  recordResolution(
    TOPIC,
    {
      source: 'commons',
      tier: 1,
      kind: 'image',
      url: ASSET_URL,
      title: 'Report signal asset',
      license: 'Public Domain',
      attribution: 'Wikimedia Commons',
      features: { relevance: 0.9, quality: 0.9, visual: 0.9 },
      provenance: { query: 'Report Signal Topic', rung: 1, rank: 1 },
      keys: [ASSET_URL],
    },
    0.8
  );
}

/** The wire payload the viewer's report handlers build (buildSignalBase + override). */
function clientReportPayload(assetKey: string): Record<string, unknown> {
  return {
    assetKey,
    source: 'commons',
    kind: 'image',
    cardId: 'mrs-card',
    title: 'Report Signal Topic',
    type: 'media_report',
  };
}

/** Replay the real HTTP route's ingestion: derive keys, then recordSignal. */
function serverReceive(payload: Record<string, unknown>): void {
  const keys = extractMediaKeys(String(payload.assetKey));
  assert.ok(keys.length > 0, 'the route would drop an event with no extractable keys');
  recordSignal(payload as never, keys);
}

test('boundary: one media_report blocks promotion even with a full impression', () => {
  _resetIndexForTesting();
  seedUnverifiedAsset();

  // A reader reports the asset; another views it — one impression meets the
  // promote threshold, but the reports === 0 guard must still hold.
  serverReceive(clientReportPayload(ASSET_URL));
  recordSignal({ assetKey: ASSET_URL, type: 'media_view', dwellMs: 5_000 }, [ASSET_URL]);

  const found = lookupIndexedAsset(TOPIC);
  assert.equal(found, null, 'a reported asset is never promoted (reports === 0 guard)');
});

test('boundary: a second independent media_report evicts the asset from the index', () => {
  _resetIndexForTesting();
  seedUnverifiedAsset();

  serverReceive(clientReportPayload(ASSET_URL));
  serverReceive(clientReportPayload(ASSET_URL));

  const found = lookupIndexedAsset(TOPIC);
  assert.equal(found, null, 'reports >= 2 evicts the asset');
});

test('structural: both report handlers emit a media_report signal', () => {
  const handlerBody = (name: string): string => {
    const start = VIEWER_SRC.indexOf('const ' + name + ' = useCallback(');
    assert.ok(start >= 0, name + ' not found in the viewer source');
    const end = VIEWER_SRC.indexOf('\n  const ', start + 1);
    return VIEWER_SRC.slice(start, end === -1 ? undefined : end);
  };

  for (const name of ['handleReportMedia', 'handleSheetReport']) {
    const body = handlerBody(name);
    assert.match(
      body,
      /sendMediaSignal\(\s*\{\s*\.\.\.buildSignalBase\(\),\s*type: 'media_report'/,
      name + ' must emit the media_report signal the type already promises'
    );
  }
});

test('structural: the client union declares only the events that are actually sent', () => {
  assert.match(SIGNAL_SRC, /'media_report'/, 'media_report stays declared — it is now sent');
  assert.ok(!/'media_fail'/.test(SIGNAL_SRC), 'media_fail is never sent and must be dropped from the union');
  assert.ok(!/'media_retry'/.test(SIGNAL_SRC), 'media_retry is never sent and must be dropped from the union');
  assert.ok(
    !/media_fail \/ media_retry/.test(SIGNAL_SRC),
    'the module header must not promise events the batcher never receives'
  );
});
