/**
 * initContentPool / buildSeedCards coverage (server/contentPool.ts ~803-929,
 * ~1700-1845). Network-free via a globalThis.fetch stub dispatched by URL,
 * mirroring tests/contentPoolSeams.test.ts and
 * tests/contentPoolWikipediaCardCoverage.test.ts: throwaway DATA_DIR +
 * LIVE_UPGRADE_DRAIN=0 + AI env scrubbed BEFORE the dynamic import.
 *
 * Note on "empty DATA_DIR, all fetches failing": the hand-written seed topics
 * carry lead images, so resolveMediaForCard falls back to those locally —
 * the pool is seeded from local data, not left empty. The test below pins
 * that actual behaviour (no throw, file persisted) rather than an empty pool.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-pool-init-'));
process.env.DATA_DIR = dataDir;
process.env.LIVE_UPGRADE_DRAIN = '0';
process.env.ENABLE_AI_SNIPPET_CURATION = '';
delete process.env.GEMINI_API_KEY;
delete process.env.AI_CURATION_LOCAL_URL;
delete process.env.SQL_HOST;
delete process.env.AI_CURATION_SKIP_ON_FAILURE;

const { initContentPool, getCardsInPool, getPoolStats, shouldPersistSeedCards, DATA_DIR } =
  await import('../server/contentPool.js');

const POOL_FILE = path.join(DATA_DIR, 'contentPool.json');

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Generic canned MediaWiki responses: any title gets a summary + parse body. */
function installFetchStub(mode: 'canned' | 'fail' | 'count-throw') {
  const original = globalThis.fetch;
  const calls: string[] = [];
  const stub = async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    if (mode !== 'canned') throw new Error('stubbed network failure');
    const u = new URL(url);
    const title = decodeURIComponent(u.pathname.split('/').pop() || 'Topic').replace(/_/g, ' ');
    if (u.pathname.includes('/api/rest_v1/page/summary/')) {
      return jsonResponse({
        title,
        extract: `${title} is a notable subject with a long documented history spanning many centuries of scholarship and public interest.`,
        thumbnail: { source: `https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/${encodeURIComponent(title)}.jpg/640px-${encodeURIComponent(title)}.jpg` },
        originalimage: { source: `https://upload.wikimedia.org/wikipedia/commons/1/11/${encodeURIComponent(title)}.jpg` },
        content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}` } },
      });
    }
    if (u.pathname.includes('/w/api.php')) {
      if (u.searchParams.get('action') === 'query') {
        if (u.searchParams.get('prop')?.includes('categories')) {
          return jsonResponse({ query: { pages: [{ title, categories: [{ title: 'Category:Notable topics' }] }] } });
        }
        return jsonResponse({ query: { pages: [{ title }] } });
      }
      if (u.searchParams.get('action') === 'parse') {
        return jsonResponse({ parse: { wikitext: { '*': `[[${title}]] is notable. See [[Related Topic]].` }, text: { '*': `<p>${title} has a long history.</p>` } } });
      }
    }
    return jsonResponse({ error: 'unstubbed' }, 404);
  };
  globalThis.fetch = stub as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function scrubAiEnv(): void {
  process.env.ENABLE_AI_SNIPPET_CURATION = '';
  delete process.env.GEMINI_API_KEY;
  delete process.env.AI_CURATION_LOCAL_URL;
}

test('first-run init builds seed cards and persists them to DATA_DIR', async () => {
  // server/paths.ts seeds committed data/ snapshots (incl. contentPool.json)
  // into any external DATA_DIR on import, so a checkout carrying data/ starts
  // non-empty. Clear the seeded file so this test measures first-run build,
  // not the snapshot.
  fs.rmSync(POOL_FILE, { force: true });
  assert.equal(fs.existsSync(POOL_FILE), false, 'precondition: fresh DATA_DIR');
  scrubAiEnv();
  const stub = installFetchStub('canned');
  try {
    await initContentPool();
  } finally { stub.restore(); }
  const cards = getCardsInPool();
  assert.ok(cards.length > 0, `seed cards built, got ${cards.length}`);
  assert.ok(stub.calls.length > 0, 'seed media resolution hit the (stubbed) network');
  assert.ok(fs.existsSync(POOL_FILE), 'pool persisted');
  const persisted = JSON.parse(fs.readFileSync(POOL_FILE, 'utf-8'));
  assert.ok(Array.isArray(persisted) && persisted.length === cards.length, 'persisted file matches in-memory pool');
  assert.ok(persisted.every((c: { id: string; facts: unknown[] }) => c.id && Array.isArray(c.facts) && c.facts.length >= 5), 'all persisted cards meet the 5-fact floor');
  const stats = getPoolStats();
  assert.equal(stats.totalCards, cards.length);
  assert.ok(Object.values(stats.byNarrativeGroup).reduce((a, b) => a + b, 0) === cards.length);
});

test('second init loads the persisted pool without refetching', async () => {
  const before = getPoolStats().totalCards;
  assert.ok(before > 0);
  scrubAiEnv();
  const stub = installFetchStub('count-throw');
  try {
    await initContentPool();
  } finally { stub.restore(); }
  assert.equal(stub.calls.length, 0, `persisted seeds short-circuit media resolution, got ${stub.calls.length} fetches`);
  assert.equal(getPoolStats().totalCards, before, 'pool unchanged on reload');
  assert.ok(fs.existsSync(POOL_FILE));
});

test('empty DATA_DIR with all fetches failing does not throw and still persists seed cards', async () => {
  fs.rmSync(POOL_FILE, { force: true });
  scrubAiEnv();
  const stub = installFetchStub('fail');
  try {
    await initContentPool(); // must not reject
  } finally { stub.restore(); }
  assert.ok(stub.calls.length > 0, 'resolution was attempted');
  assert.ok(fs.existsSync(POOL_FILE), 'pool file still written');
  assert.ok(Array.isArray(JSON.parse(fs.readFileSync(POOL_FILE, 'utf-8'))));
  // Seeds fall back to their hand-written lead images, so the pool is
  // non-empty even with zero successful network calls.
  assert.ok(getCardsInPool().length > 0);
});

test('shouldPersistSeedCards env branch: LLM-only + SQL_HOST suppresses seed archiving only', () => {
  delete process.env.AI_CURATION_SKIP_ON_FAILURE;
  delete process.env.SQL_HOST;
  assert.equal(shouldPersistSeedCards(), true, 'default: persist');
  process.env.AI_CURATION_SKIP_ON_FAILURE = 'true';
  assert.equal(shouldPersistSeedCards(), true, 'flag alone (no SQL_HOST) still persists');
  process.env.SQL_HOST = 'db.example.com';
  assert.equal(shouldPersistSeedCards(), false, 'flag + SQL_HOST suppresses seed persistence');
  process.env.AI_CURATION_SKIP_ON_FAILURE = 'false';
  assert.equal(shouldPersistSeedCards(), true, 'flag off persists even with SQL_HOST');
  delete process.env.AI_CURATION_SKIP_ON_FAILURE;
  delete process.env.SQL_HOST;
});

test('init with LLM-only persistence suppressed still serves seeds locally', async () => {
  process.env.AI_CURATION_SKIP_ON_FAILURE = 'true';
  process.env.SQL_HOST = 'db.example.com';
  try {
    scrubAiEnv();
    const stub = installFetchStub('count-throw');
    try { await initContentPool(); } finally { stub.restore(); }
    assert.ok(getCardsInPool().length > 0, 'seeds kept in the local pool');
    assert.ok(fs.existsSync(POOL_FILE), 'local pool file still written');
  } finally {
    delete process.env.AI_CURATION_SKIP_ON_FAILURE;
    delete process.env.SQL_HOST;
  }
});
