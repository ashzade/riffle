/**
 * Generic / broad topic filter tests.
 *
 * Pins the shared pure rules (`src/utils/genericTopicFilter.ts`), the server
 * config override loader (`server/genericTopicFilter.ts`), and integration
 * across `scoreTopicQuality`, `evaluateArchiveServability`, and `generateFeed`.
 */

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-generic-topic-'));
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-generic-topic-logs-'));
process.env.DATA_DIR = dataDir;
process.env.LOG_DIR = logDir;
process.env.NODE_TEST_CONTEXT = '1';

const { evaluateGenericTopic, isGenericTopicTitle } = await import(
  '../src/utils/genericTopicFilter.js'
);
const { loadGenericTopicConfig, isServerGenericTopicExcluded } = await import(
  '../server/genericTopicFilter.js'
);
const { scoreTopicQuality } = await import('../src/utils/snippetPipeline.js');
const { getArchiveStore } = await import('../server/archiveStore.js');
const { evaluateArchiveServability, invalidateServingIndex } = await import(
  '../server/servingIndex.js'
);
const { setCardsInPoolForTesting } = await import('../server/contentPool.js');
const { generateFeed } = await import('../server/feedEngine.js');
const { MIN_FACTS } = await import('../server/textUtils.js');

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(logDir, { recursive: true, force: true });
});

function makePoolCard(id: string, title: string) {
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType: 'text_dominant' as const,
    hookSection: {
      title,
      rawText: `${title} is an archival topic with documented historical records.`,
    },
    facts: Array.from({ length: MIN_FACTS }, (_, i) => ({
      id: `${id}_f${i}`,
      title: `Fact ${i}`,
      text: `Verified archival fact number ${i} about ${title} preserved in historical records.`,
      mediaType: 'text_dominant' as const,
    })),
    metadata: {
      curationType: 'automatic' as const,
      slotIndex: 0,
      narrativeGroup: 'HISTORICAL_MYSTERY',
      parentCategory: 'Category:Historical mysteries',
      categories: [] as string[],
    },
    addedAt: '2026-01-01T00:00:00Z',
  };
}

function makeArchiveCard(id: string, title: string) {
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType: 'image' as const,
    hookSection: {
      title,
      rawText: `${title} was a notable subject documented in historical archives.`,
    },
    factSections: Array.from({ length: MIN_FACTS + 1 }, (_, i) => ({
      title: `Fact ${i}`,
      rawText: `Fact number ${i} about ${title}, long enough to pass every length gate in the pipeline.`,
    })),
    facts: Array.from({ length: MIN_FACTS + 1 }, (_, i) => ({
      id: `${id}_f${i}`,
      title: `Fact ${i}`,
      text: `Fact number ${i} about ${title}, long enough to pass every length gate in the pipeline.`,
      mediaType: 'text_dominant' as const,
    })),
    metadata: {
      curationType: 'automatic' as const,
      slotIndex: 0,
      narrativeGroup: 'CRIME_AND_DECEPTION',
      categories: ['category:deception'],
      safetyVerified: true,
      safetySignalsVersion: 2,
      hasImages: true,
      topicQualityScore: 80,
    },
    takeaways: ['One', 'Two', 'Three'],
  } as any;
}

test('excludes user-cited generic topics and spelling variants', () => {
  const blocked = [
    'History',
    'history',
    'The History',
    'Imposters',
    'imposter',
    'Impostors',
    'impostor',
    'Impersonator',
    'Impersonators',
    'Hermit',
    'Urban legend',
    'Urban legends',
    'Folklore',
    'Mythology',
    'Science',
    'Archaeology',
  ];
  for (const title of blocked) {
    assert.equal(isGenericTopicTitle(title), true, `expected "${title}" to be excluded`);
  }
});

test('derives category-head exclusions directly from DISCOVERY_CATEGORIES', () => {
  const categoryHeads = [
    'Historical mystery',
    'Historical mysteries',
    'Ghost ship',
    'Ghost ships',
    'Phantom island',
    'Common misconception',
    'Mass psychogenic illness',
    'Feral child',
    'Cargo cult',
    'Cryptid',
    'Confidence trick',
    'Art forgery',
    'Literary forgery',
    'Engineering failure',
    'Maritime disaster',
    'Meteorite',
    'Comet',
    'Internet meme',
    'Alternate reality game',
  ];
  for (const title of categoryHeads) {
    const verdict = evaluateGenericTopic(title);
    assert.equal(verdict.excluded, true, `expected category head "${title}" to be excluded`);
  }
});

test('excludes overview, index, namespace, and disambiguation patterns', () => {
  const patterns = [
    'History of Rome',
    'History of cryptography',
    'Outline of physics',
    'Glossary of archaeology',
    'Timeline of ancient Greece',
    'List of ghost ships',
    'Impostor (disambiguation)',
    'Portal:History',
    'Category:Impostors',
    'Ancient history',
    'World history',
  ];
  for (const title of patterns) {
    const verdict = evaluateGenericTopic(title);
    assert.equal(verdict.excluded, true, `expected pattern title "${title}" to be excluded`);
  }
});

test('allows specific, engaging stories even when they mention broad words', () => {
  const allowed = [
    'The Antikythera Mechanism',
    'The Voynich Manuscript',
    'New South Greenland',
    'The 1908 Tunguska Event',
    'The Kola Superdeep Borehole',
    'Hypatia of Alexandria',
    'Mansa Musa’s 1324 Caravan',
    'The Roman Empire Auction',
    'Ada Lovelace & The Analytical Engine',
    'Ibn Battuta’s 73,000-Mile Odyssey',
    'Sarah Wilson (impostor)',
    'Polybius (urban legend)',
    'The Great Impostor',
    'North Pond Hermit',
    'Mary Celeste',
    'Frank Abagnale',
    'Bonsai Kitten',
    'Fountain of Youth',
    'Bigfoot',
    'Loch Ness Monster',
    'Rongorongo',
    'Mauveine',
    'Panspermia',
    'Triskaidekaphobia',
  ];
  for (const title of allowed) {
    assert.equal(isGenericTopicTitle(title), false, `expected specific topic "${title}" to be allowed`);
  }
});

test('scoreTopicQuality rejects generic titles even with strong Wikipedia signals', () => {
  for (const title of ['History', 'Imposters', 'Impostor', 'History of science']) {
    const res = scoreTopicQuality({
      title,
      isFeatured: true,
      lengthBytes: 120_000,
      langLinksCount: 90,
      recentPageviews: 100_000,
    });
    assert.equal(res.passed, false, `scoreTopicQuality must reject "${title}"`);
    assert.ok(res.reasons.includes('generic_broad_topic'));
  }

  const overridden = scoreTopicQuality({
    title: 'History',
    isFeatured: true,
    lengthBytes: 120_000,
    skipGenericFilter: true,
  });
  assert.equal(overridden.passed, true, 'skipGenericFilter lets config-allowlisted titles through');
});

test('server config supports custom blockedTitles and allowedTitles with graceful fallback', () => {
  const cfgPath = path.join(dataDir, 'genericTopicConfig.json');
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      blockedTitles: ['Obscure Broad Term'],
      allowedTitles: ['Impostors'],
    })
  );
  const cfg = loadGenericTopicConfig();
  assert.equal(isServerGenericTopicExcluded('Obscure Broad Term', cfg), true);
  assert.equal(isServerGenericTopicExcluded('Impostors', cfg), false);
  assert.equal(isServerGenericTopicExcluded('History', cfg), true);

  // Malformed JSON falls back to defaults without throwing.
  fs.writeFileSync(cfgPath, '{not valid json');
  // Bump mtime explicitly in case writes land in the same filesystem tick.
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(cfgPath, future, future);
  const fallback = loadGenericTopicConfig();
  assert.deepEqual(fallback, { blockedTitles: [], allowedTitles: [] });
  fs.rmSync(cfgPath, { force: true });
});

test('evaluateArchiveServability excludes generic archive topics', () => {
  invalidateServingIndex();
  const store = getArchiveStore();
  (store as any).byId.clear();
  (store as any).memorySlides.clear();
  (store as any).metadataById.clear();

  store.seedArchiveForTesting([
    makeArchiveCard('arc-history', 'History'),
    makeArchiveCard('arc-impostor', 'Impostor'),
    makeArchiveCard('arc-mary', 'Mary Celeste'),
  ]);

  const histRow = store.getActiveTopics().find((t) => t.title === 'History')!;
  const impRow = store.getActiveTopics().find((t) => t.title === 'Impostor')!;
  const maryRow = store.getActiveTopics().find((t) => t.title === 'Mary Celeste')!;

  assert.equal(evaluateArchiveServability(histRow).servable, false);
  assert.equal(evaluateArchiveServability(histRow).reason, 'generic_topic');
  assert.equal(evaluateArchiveServability(impRow).servable, false);
  assert.equal(evaluateArchiveServability(impRow).reason, 'generic_topic');
  assert.equal(evaluateArchiveServability(maryRow).servable, true);
});

test('generateFeed filters out generic topics from the feed pool', () => {
  invalidateServingIndex();
  const store = getArchiveStore();
  (store as any).byId.clear();
  (store as any).memorySlides.clear();
  (store as any).metadataById.clear();

  setCardsInPoolForTesting([
    makePoolCard('p-history', 'History'),
    makePoolCard('p-imposters', 'Imposters'),
    makePoolCard('p-impersonator', 'Impersonator'),
    makePoolCard('p-antikythera', 'The Antikythera Mechanism'),
  ]);

  const res = generateFeed({ limit: 10, batchSeed: 'generic-test' });
  const titles = res.cards.map((c) => c.title);
  assert.deepEqual(titles, ['The Antikythera Mechanism']);

  setCardsInPoolForTesting([]);
});
