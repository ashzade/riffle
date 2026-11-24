#!/usr/bin/env node
/**
 * Deck end-to-end smoke: the seam no unit test covers.
 *
 * tests/deckPipeline.test.ts pins the card builder and the import against documents it
 * writes to a temp directory. tests/safetySweep.test.ts pins which cards the safety gate
 * re-checks. Neither proves that a document the Python pipeline really produces survives
 * the app: the import CLI as shipped, the pool file on disk, a real boot (archive
 * hydration, the safety sweep, the deck import loop) and the HTTP route the web app reads
 * chapters from.
 *
 * It runs against a scratch DATA_DIR and exits non-zero on the first thing that is not
 * what the bridge promises. Needs network: publishing runs the real safety gate over the
 * topic, which is the difference between this and a fixture test. Run it after changing
 * the pipeline's output shape or anything in server/deckPipeline/, not on every commit.
 *
 *   npm run deck:e2e
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'tests', 'riffleDeckPublished.json');

const results = [];
const check = (label, ok, detail = '') => {
  results.push({ label, ok });
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${detail ? `\n         ${detail}` : ''}`);
  return ok;
};

const run = (args, env) =>
  spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 240_000 });

const document = JSON.parse(readFileSync(FIXTURE, 'utf8'));
// Derived from the document, not remembered: if the bridge's id scheme changes, this driver
// notices, which is the point of running it.
const expectedId = createHash('sha256')
  .update(`riffle-deck:${document.source_url}:${document.revision_id}`)
  .digest('hex');
const authored = document.chapters.flatMap((c) => (c.cards || []).map((card) => card.text ?? card.cloze));
const authoredTexts = new Set(authored);

const scratch = mkdtempSync(path.join(tmpdir(), 'riffle-deck-e2e-'));
// A scratch DATA_DIR is seeded from the repo's data/*.json snapshots, which would hand this
// run a pool that already contains the deck under test. Writing the file first is how you ask
// for a genuinely empty pool.
writeFileSync(path.join(scratch, 'contentPool.json'), '[]');
const dirs = { DATA_DIR: scratch, LOG_DIR: path.join(scratch, 'logs'), RIFFLE_AI_CURATE: '0' };
const poolFile = path.join(scratch, 'contentPool.json');
const poolCards = () => {
  const pool = JSON.parse(readFileSync(poolFile, 'utf8'));
  return Array.isArray(pool) ? pool : (pool.cards ?? []);
};

let server = null;
const stopServer = () => {
  if (!server) return;
  server.kill('SIGTERM');
  server = null;
};
process.on('exit', stopServer);

try {
  if (!existsSync(FIXTURE)) {
    throw new Error(`${FIXTURE} is missing — it is a committed copy of a real stage-8 document`);
  }
  console.log(`document: ${document.title} · ${authored.length} authored cards · revision ${document.revision_id}`);

  // ── 1. the shipped CLI, against an empty pool ────────────────────────────────────────
  console.log('\n[1] scripts/deck-import.ts into an empty pool');
  const first = run(['--import', 'tsx', 'scripts/deck-import.ts', FIXTURE], dirs);
  const firstOut = `${first.stdout || ''}${first.stderr || ''}`;
  check('the import CLI exits 0', first.status === 0, `status=${first.status}\n${firstOut.split('\n').filter((l) => /refused|skipped|!/.test(l)).slice(0, 4).join('\n')}`);
  check('it reports the deck as imported', /imported\s+Chernobyl disaster/.test(firstOut), firstOut.split('\n').find((l) => /imported/.test(l)) || 'no "imported" line');

  const cards = poolCards();
  const deck = cards.find((c) => c.id === expectedId);
  check('the pool file holds a card at the id the bridge derives from the document', !!deck, `pool ids: ${cards.map((c) => c.id.slice(0, 8)).join(', ')}`);
  check(
    `that card carries the whole deck (${authored.length} slides)`,
    (deck?.facts?.length ?? -1) === authored.length,
    `facts=${deck?.facts?.length}`
  );
  check(
    'it is marked as pipeline content, with a content fingerprint',
    deck?.metadata?.deckProvenance === 'riffle-pipeline' && /^[0-9a-f]{64}$/.test(String(deck?.metadata?.deckContentHash)),
    `provenance=${deck?.metadata?.deckProvenance} hash=${String(deck?.metadata?.deckContentHash).slice(0, 12)}`
  );
  check(
    'every slide kept its authored text',
    (deck?.facts || []).every((f) => authoredTexts.has(f.text)),
    `${(deck?.facts || []).filter((f) => authoredTexts.has(f.text)).length}/${deck?.facts?.length} facts match the document`
  );

  // ── 2. the same document a second time ───────────────────────────────────────────────
  console.log('\n[2] re-importing it');
  const again = run(['--import', 'tsx', 'scripts/deck-import.ts', FIXTURE], dirs);
  check('it is recognized as already published, and nothing is rewritten', /already in the pool, unchanged/.test(again.stdout || ''), (again.stdout || '').split('\n').find((l) => /unchanged/.test(l)) || '');
  check('the pool did not grow', poolCards().length === cards.length, `${cards.length} -> ${poolCards().length}`);

  // ── 3. a deck the app truncated, repaired by the next pass ───────────────────────────
  console.log('\n[3] a pool card that holds part of the deck (the shipped snapshot was in this state)');
  const broken = poolCards().map((c) => (c.id === expectedId ? { ...c, facts: c.facts.slice(0, 10) } : c));
  writeFileSync(poolFile, JSON.stringify(broken));
  const repair = run(['--import', 'tsx', 'scripts/deck-import.ts', FIXTURE], dirs);
  const repairOut = repair.stdout || '';
  check('it is rebuilt rather than declared unchanged', /rebuilding it/.test(`${repairOut}${repair.stderr || ''}`), repairOut.split('\n').find((l) => /rebuilding/.test(l))?.trim() || '');
  check('and the pool holds the whole deck again', poolCards().find((c) => c.id === expectedId)?.facts?.length === authored.length, `facts=${poolCards().find((c) => c.id === expectedId)?.facts?.length}`);

  // ── 4. a real boot, then what a reader actually gets ─────────────────────────────────
  console.log('\n[4] booting the app against that DATA_DIR');
  const port = 41000 + Math.floor(Math.random() * 900);
  const logFile = path.join(scratch, 'server.log');
  const logFd = openSync(logFile, 'w');
  server = spawn(process.execPath, ['--import', 'tsx', 'server.ts', '--port', String(port)], {
    cwd: ROOT,
    env: { ...process.env, ...dirs },
    stdio: ['ignore', logFd, logFd],
  });
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      up = (await fetch(`http://127.0.0.1:${port}/healthz`)).ok;
    } catch {
      /* not listening yet */
    }
  }
  check('/healthz answers', up, up ? `port ${port}` : `the server never came up — ${logFile}`);
  if (!up) throw new Error('server did not start; not asserting against nothing');

  // The feed is what the reader sees. This is the reload the app does on every start, so it is
  // where a deck that looks whole on disk gets quietly trimmed on the way into memory.
  const feed = await (
    await fetch(`http://127.0.0.1:${port}/api/feed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ curationType: 'automatic', seenIds: [], seenTitles: [], limit: 50, deviceId: 'deck-e2e' }),
    })
  ).json();
  const servedCard = (feed.cards || []).find((c) => c.id === expectedId);
  check('POST /api/feed serves the deck card', !!servedCard, `${feed.cards?.length} cards served; ids ${(feed.cards || []).map((c) => String(c.id).slice(0, 8)).join(', ')}`);
  check(
    `the reader gets all ${authored.length} authored slides`,
    (servedCard?.facts?.length ?? -1) === authored.length,
    `facts=${servedCard?.facts?.length}`
  );
  check(
    'and they are the pipeline\'s texts, not the app\'s extraction',
    (servedCard?.facts || []).every((f) => authoredTexts.has(f.text)),
    `${(servedCard?.facts || []).filter((f) => authoredTexts.has(f.text)).length}/${servedCard?.facts?.length ?? 0} match the document`
  );

  // "Dive deeper" pages the article past the deck (docs/v2/phase_4 task 4): it is a continuation
  // of the topic, not the deck, so the only promise here is that the route answers and reports
  // whether anything is left.
  const chapters = await (
    await fetch(`http://127.0.0.1:${port}/api/topics/${expectedId}/chapters?afterIndex=-1&limit=40`)
  ).json();
  check(
    'GET /api/topics/:id/chapters answers for the dive-deeper path',
    Array.isArray(chapters.chapters) && typeof chapters.hasMore === 'boolean',
    `${chapters.chapters?.length ?? 0} chapters, hasMore=${chapters.hasMore}`
  );

  // ── 5. the boot machinery left the deck alone ────────────────────────────────────────
  console.log('\n[5] after a full boot (hydration, safety sweep, deck import loop)');
  const after = poolCards().find((c) => c.id === expectedId);
  check('the deck card is still in the pool', !!after);
  check(
    'it is still pipeline content, whole, and still verified',
    after?.metadata?.deckProvenance === 'riffle-pipeline' &&
      after?.facts?.length === authored.length &&
      after?.metadata?.safetyVerified === true,
    `provenance=${after?.metadata?.deckProvenance} facts=${after?.facts?.length} verified=${after?.metadata?.safetyVerified}`
  );

  // ── 6. the request budget survives what the client actually does ──────────────────
  // A deck is 30 slides, and the client's live discovery fans out: a proxied Wikimedia call per
  // candidate, a media resolution per card with an empty slot, an eligibility batch per chunk of
  // candidates, a telemetry flush or two. All of that used to sit in one 30-per-minute bucket with
  // /api/feed, so a pass spent the reader's feed budget and the feed answered "Too many requests"
  // with nothing wrong. Replaying the shape is the only way to catch the wiring, not the numbers.
  console.log('\n[6] one discovery pass\'s worth of requests, then the feed again');
  // No `url` parameter: the limiter runs first and the route then answers 400, so this walks the
  // bucket without asking Wikipedia for anything. A shared 30-per-minute feed bucket would show up
  // here as a 429 instead of a 400, which is exactly the bug.
  const wikiUrl = `http://127.0.0.1:${port}/api/wikimedia`;
  const wikis = [];
  for (let i = 0; i < 35; i++) wikis.push((await fetch(wikiUrl)).status);
  check('35 calls to /api/wikimedia are all allowed by the limiter', wikis.every((s) => s === 400), `${wikis.filter((s) => s !== 400).length} refused: ${[...new Set(wikis)].join(',')}`);

  const gate = await fetch(`http://127.0.0.1:${port}/api/topics/eligibility`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topics: [{ title: 'Ada Lovelace', text: 'Ada Lovelace was an English mathematician.' }] }),
  });
  const gateBody = await gate.json().catch(() => ({}));
  // The browser holds no admin key. Behind requireAdminAuth this answered 503 to every real
  // request, the client read that as "the gate is unavailable", failed closed, and served nothing.
  check('POST /api/topics/eligibility answers the browser without an admin key', gate.status === 200, `HTTP ${gate.status}: ${JSON.stringify(gateBody).slice(0, 120)}`);
  check('and it returns a verdict for the title it was asked about', Array.isArray(gateBody.results) && gateBody.results.length === 1, JSON.stringify(gateBody).slice(0, 160));

  const feedAgain = await fetch(`http://127.0.0.1:${port}/api/feed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ curationType: 'automatic', seenIds: [], seenTitles: [], limit: 10, deviceId: 'deck-e2e' }),
  });
  const feedAgainBody = await feedAgain.json().catch(() => ({}));
  check(
    'the feed still answers, and still serves the deck',
    feedAgain.ok && (feedAgainBody.cards || []).some((c) => c.id === expectedId),
    `HTTP ${feedAgain.status}, ${feedAgainBody.cards?.length ?? 0} cards`
  );
} catch (err) {
  check('the run completed', false, err?.message || String(err));
} finally {
  stopServer();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length === 0) {
    rmSync(scratch, { recursive: true, force: true });
  } else {
    // A failed run is the only time this scratch tree is interesting; keep it and say where.
    console.log(`scratch kept for inspection: ${scratch}`);
    console.log(`  pool: ${poolFile}\n  server log: ${path.join(scratch, 'server.log')}`);
  }
  process.exit(failed.length === 0 ? 0 : 1);
}
