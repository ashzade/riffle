/**
 * The bridge from the deck pipeline's published document (§8) to a card the app serves.
 *
 * The fixture is the real stage-8 document the pipeline produced for "The Chernobyl
 * disaster", byte for byte — one field excepted, and `publishedLike()` below says which and
 * why. Testing the mapping against the producer's own output rather than a hand-written
 * imitation is the point: a fixture I wrote to match my own parser proves nothing about the
 * 17,000 lines of Python that actually emit it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  MIN_DECK_CARDS,
  deckCardFromDocument,
  deckCardId,
  deckImportProblems,
  discoverDeckDocuments,
  flattenDeck,
  autoImportDeckDocuments,
  defaultDeckDirectory,
  importDeckDocuments,
  parseDeckDocument,
  orderDeckDocumentsByRecency,
} from '../server/deckPipeline/index.js';
import { planBuildLoop, startDeckBuildLoop } from '../server/deckPipeline/buildLoop.js';
import type { ChildProcess, SpawnOptions } from 'child_process';
import { cleanCard, getCardsInPool, queueLiveTopicUpgrade, setCardsInPoolForTesting } from '../server/contentPool.js';
import { ArchiveStore } from '../server/archiveStore.js';
import { MAX_FACTS } from '../server/textUtils.js';
import { transformCardToTopic } from '../src/services/feedService.js';
import type { ResolvedMedia } from '../server/mediaResolver.js';
import type { ImportOptions } from '../server/deckPipeline/index.js';
import { MIN_FACT_CARDS } from '../src/utils/topicDeck.js';

const FIXTURE = path.join(import.meta.dirname, 'riffleDeckDocument.json');
const raw = JSON.parse(fs.readFileSync(FIXTURE, 'utf-8')) as any;

/**
 * The fixture as committed is a review-queue document: `validation.passed` is false, because
 * the run that produced it was interrupted during the repair loop's verification re-judge and
 * §7.5 will not publish a repair the judge never re-read. That is the right call by the
 * pipeline, and the first test below asserts the bridge honours it.
 *
 * To exercise the accept path against real pipeline bytes, this flips that one flag. Nothing
 * else is touched — the cards, the ranges, the counts and the attribution are the pipeline's.
 */
function publishedLike(): any {
  return JSON.parse(
    JSON.stringify({ ...raw, validation: { ...raw.validation, passed: true, tracking: { ...raw.validation.tracking, outcome: 'published' } } })
  );
}

function load(value: unknown, filePath = FIXTURE) {
  const parsed = parseDeckDocument(value, filePath);
  if (!parsed.ok) throw new Error(`expected the document to parse, got: ${parsed.error}`);
  return parsed.document;
}

/**
 * Hermetic no-op resolver for tests that do not exercise hook media. The import
 * path resolves hook media through the real resolver by default (e10.1 parity),
 * and the real resolver reaches the network — so every pre-existing import call
 * injects this stub, mirroring the assess seam. Tests that pin resolver
 * behaviour inject their own stub instead (see the e10.1 section below).
 */
const noResolve: NonNullable<ImportOptions['resolveHook']> = async () => ({
  mediaType: 'text_dominant',
  mediaTier: 4,
  mediaSource: 'Wikipedia',
});

test('a document the pipeline did not publish is not importable', () => {
  const parsed = parseDeckDocument(raw, FIXTURE);
  assert.equal(parsed.ok, false);
  assert.match((parsed as any).error, /validation\.passed is not true/);
});

test('the pipeline’s real document parses, with every card and range intact', () => {
  const document = load(publishedLike());
  const flat = flattenDeck(document);
  assert.equal(document.title, raw.title);
  assert.equal(document.slug, 'chernobyl-disaster');
  assert.equal(document.language, 'en');
  assert.equal(flat.length, raw.validation.tracking.cards_final);
  assert.equal(flat[0].text, raw.chapters[0].cards[0].text);
  // Chapter 1 is the deck's own label for the opening section; the rest are article headings.
  assert.deepEqual(
    document.chapters.map((chapter) => chapter.cards.length),
    raw.chapters.map((chapter: any) => chapter.cards.length)
  );
  for (const card of flat) {
    assert.equal(card.range.length, 2);
    assert.ok(card.range[0] <= card.range[1]);
    assert.ok(card.text.trim().length > 0);
  }
});

test('a document that contradicts its own card count is refused', () => {
  const broken = publishedLike();
  broken.validation.tracking.cards_final = 999;
  const parsed = parseDeckDocument(broken, 'broken.json');
  assert.equal(parsed.ok, false);
  assert.match((parsed as any).error, /cards_final is 999 but the document holds 28/);
});

test('no attribution, no import', () => {
  const stripped = publishedLike();
  stripped.attribution = '   ';
  const parsed = parseDeckDocument(stripped, 'stripped.json');
  assert.equal(parsed.ok, false);
  assert.match((parsed as any).error, /attribution/);
});

test('a non-English deck is refused rather than served to an English-only app', () => {
  const german = publishedLike();
  german.language = 'de';
  const parsed = parseDeckDocument(german, 'de.json');
  assert.equal(parsed.ok, false);
  assert.match((parsed as any).error, /language "de" is not en/);
});

test('a deck under the app’s floor is refused before the gate runs', () => {
  const short = publishedLike();
  short.chapters = [{ title: 'Lead', image: null, cards: short.chapters[0].cards.slice(0, 3) }];
  short.validation.tracking = { cards_final: 3 };
  const document = load(short);
  const problems = deckImportProblems(document);
  assert.equal(problems.length, 1);
  assert.match(problems[0], new RegExp(String(MIN_FACT_CARDS)));
  assert.ok(MIN_DECK_CARDS > 3);
  assert.deepEqual(deckImportProblems(load(publishedLike())), []);
});

test('the teaser is the hook and every published card is the deck', () => {
  const document = load(publishedLike());
  const flat = flattenDeck(document);
  const card = deckCardFromDocument(document);

  // The app caps a hook at 45 words; the pipeline's teaser exists to satisfy that cap, and
  // card 1 keeps its second sentence only by staying in the deck. Neither surface loses text.
  assert.equal(card.hookSection.rawText, raw.teaser);
  assert.equal(card.deck!.length, flat.length);
  assert.equal(card.deck![0].text, flat[0].text);
  assert.equal(card.deck![card.deck!.length - 1].text, flat[flat.length - 1].text);
  assert.equal(card.facts.length, card.deck!.length, 'facts and deck cards stay index-aligned');

  for (const [index, deckCard] of card.deck!.entries()) {
    const source = flat[index];
    // §8 counts sentences from 1; DeckCard indexes arrays from 0.
    assert.equal(deckCard.sourceStart, source.range[0] - 1);
    assert.equal(deckCard.sourceEnd, source.range[1] - 1);
    // Published cards survived the judge and the repair loop.
    assert.equal(deckCard.passed, true);
    assert.deepEqual(deckCard.failReasons, []);
    assert.deepEqual(deckCard.repairs, []);
  }
});

test('the deck’s own sentences are carried when the article is beside it', () => {
  const document = load(publishedLike());
  const flat = flattenDeck(document);
  const sentences = Array.from({ length: 400 }, (_, i) => `Sentence ${i + 1}.`);
  const card = deckCardFromDocument(document, { articleSentences: sentences });
  const first = card.deck![0];
  assert.deepEqual(first.sentences, sentences.slice(first.sourceStart, first.sourceEnd + 1));

  // Without article.json the text is still the sentence list it claims to be.
  const alone = deckCardFromDocument(document);
  assert.deepEqual(alone.deck![0].sentences, [flat[0].text]);
});

test('media belongs to the chapter that opens it', () => {
  const document = load(publishedLike());
  const flat = flattenDeck(document);
  const card = deckCardFromDocument(document);
  const withMedia = card.facts.filter((fact) => fact.mediaUrl);
  // The document's chapters that carry an image, at the card that opens each one.
  const expected = flat.filter((entry) => entry.opensChapter && entry.image).length;
  assert.equal(expected, raw.chapters.filter((chapter: any) => chapter.image).length);
  assert.equal(withMedia.length, expected);
  assert.ok(expected > 0, 'the fixture should contain at least one chapter image');
  for (const fact of withMedia) {
    assert.equal(fact.mediaType, 'image');
    assert.ok(fact.mediaAttribution, 'a Commons image without attribution is not publishable');
  }
});

test('every image the document published reaches the reader', () => {
  const document = load(publishedLike());
  const flat = flattenDeck(document);
  const topic = transformCardToTopic(deckCardFromDocument(document));
  const images = flat.filter((entry) => entry.opensChapter && entry.image);
  // The app caps its fact list at 10; an image past that cap only survives because the deck
  // carries its own. If the fixture ever shrinks under the cap this test proves nothing.
  assert.ok(images.some((entry) => flat.indexOf(entry) >= 10), 'fixture needs an image past the fact cap');
  assert.equal(images.length, 5);
  for (const entry of images) {
    const slide = topic.cards.find((candidate) => candidate.extractText === entry.text);
    assert.ok(slide, `the slide for "${entry.text.slice(0, 40)}…" is not rendered`);
    assert.equal(slide.mediaUrl, entry.image!.url);
  }
});

test('the card is provenance-complete and survives the pool’s own admission rules', () => {
  const document = load(publishedLike());
  const card = deckCardFromDocument(document);
  assert.equal(card.title, raw.title);
  assert.equal(card.sourceUrl, raw.source_url);
  assert.equal(card.license, 'CC BY-SA 4.0');
  assert.equal(card.leadAttribution, raw.attribution);
  assert.equal(card.metadata.curationType, 'automatic');
  assert.equal(card.metadata.slotIndex, 0, 'anything else is evicted at the next pool load');
  assert.equal(card.metadata.sourceOrigin, 'verbatim-expanded');
  assert.equal(card.declaredCardCount, card.deck!.length + 1);
  assert.ok(card.wordCount! > 0 && card.estimatedReadSeconds! > 0);
  assert.ok(card.hookSection.rawText.length >= 50, 'isValidCard rejects a shorter hook');
});

test('the bridge stamps the source revision the deck was cut from', () => {
  // ADR-0005: the pool must be able to answer "which version of the article?" for every
  // pipeline-sourced card. The deck document carries it; the bridge copies it verbatim.
  const document = load(publishedLike());
  const card = deckCardFromDocument(document);
  assert.equal(card.metadata.sourceRevisionId, document.revision_id);
});

test('the card id is keyed to the source revision', () => {
  const document = load(publishedLike());
  assert.equal(deckCardId(document), deckCardId(document));
  const newer = { ...document, revision_id: '1122334455' };
  assert.notEqual(deckCardId(document), deckCardId(newer));
});

test('the app renders the whole published deck, in order', () => {
  const document = load(publishedLike());
  const flat = flattenDeck(document);
  const topic = transformCardToTopic(deckCardFromDocument(document));

  // Nothing eaten, nothing re-cut: the hook plus every card the pipeline published.
  assert.equal(topic.cards.length, flat.length + 1);
  assert.ok(topic.cards.length - 1 >= MIN_FACT_CARDS, 'below the floor the deck is ignored entirely');
  assert.deepEqual(
    topic.cards.slice(1).map((statement) => statement.extractText),
    flat.map((entry) => entry.text)
  );
  assert.equal(topic.cards[0].cardType, 'narrative');
  assert.equal(topic.cards[0].extractText, raw.teaser);
  assert.equal(topic.displayName, raw.title);
  assert.equal(topic.category, 'Wiki');
  assert.equal(topic.declaredCardCount, topic.cards.length + 1, 'hook + deck + summary, as the app counts');
});

test('without the provenance marker the app eats the deck, which is why it exists', () => {
  const document = load(publishedLike());
  const flat = flattenDeck(document);
  const card = deckCardFromDocument(document);
  const unmarked = { ...card, metadata: { ...card.metadata, deckProvenance: undefined } };
  const topic = transformCardToTopic(unmarked);
  // The app's own chunker + §C checks drop published cards. If this ever renders the whole
  // deck, the marker is doing nothing and the exemption should go.
  assert.ok(
    topic.cards.length < flat.length + 1,
    `expected the app's filtering to drop cards, got ${topic.cards.length} of ${flat.length + 1}`
  );
});

test('the safety gate decides, and its signals ride on the card', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-import-'));
  const filePath = path.join(dir, 'published', 'deck.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(publishedLike()));
  setCardsInPoolForTesting([]);

  const blocked = await importDeckDocuments([filePath], {
    assess: async () => ({ ok: false, reasons: ['biography: living person'], signals: {} as any }),
  });
  assert.equal(blocked.imported.length, 0);
  assert.match(blocked.refused[0].reasons[0], /living person/);
  assert.equal(getCardsInPool().length, 0);

  const categories = ['articles with hCard microformats', '1986 disasters'];
  const allowed = await importDeckDocuments([filePath], {
    resolveHook: noResolve,
    assess: async () => ({
      ok: true,
      reasons: [],
      signals: { categories, categoriesComplete: true, livingPersonConfirmed: false, birthYear: null, deathYear: null, personEntity: false, vitalityVerified: true },
    }),
  });
  assert.equal(allowed.imported.length, 1);
  assert.equal(allowed.added, 1);
  const [imported] = getCardsInPool();
  assert.equal(imported.metadata.categories, categories, 'serving re-checks must not need the network');
  assert.equal(imported.metadata.safetyVerified, true);
  assert.equal(imported.metadata.safetySignalsVersion, (await import('../server/eligibility.js')).SAFETY_SIGNALS_VERSION);

  // Re-importing a deck the pool already holds changes nothing, and costs nothing: no gate
  // call, no write. This is what lets an automated pass run on a timer.
  let gateCalls = 0;
  const counting = async () => {
    gateCalls++;
    return { ok: true, reasons: [], signals: {} as any };
  };
  const again = await importDeckDocuments([filePath], { assess: counting });
  assert.equal(again.unchanged, 1);
  assert.equal(again.added, 0);
  assert.equal(gateCalls, 0, 'an unchanged deck must not be re-gated');
  assert.equal(getCardsInPool().length, 1);

  // The fingerprint is of the deck's content, not the file: same revision, different cards is
  // a different deck, and the import takes the older card's slot.
  const reCut = publishedLike();
  reCut.chapters[0].cards[0].text = `${reCut.chapters[0].cards[0].text} (re-cut)`;
  fs.writeFileSync(filePath, JSON.stringify(reCut));
  const replaced = await importDeckDocuments([filePath], { assess: counting, resolveHook: noResolve });
  assert.equal(gateCalls, 1, 'a deck whose text changed has to be gated again');
  assert.equal(replaced.replaced, 1);
  assert.equal(replaced.unchanged, 0);
  assert.equal(getCardsInPool().length, 1);
  assert.match(getCardsInPool()[0].deck![0].text, /re-cut\)$/, 'the pool holds the re-cut deck');
});

// ---------------------------------------------------------------------------
// e10.1 hook media parity — the imported hook sources media through the same
// scored resolver as every other card, never the chapter-0 lead image stamp.
// resolveHook is injected for tests, and because the real resolver reaches the
// network (mirrors the assess seam).
// ---------------------------------------------------------------------------

test('import stamps the resolver winner onto the hook, including a video result', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-hookwin-'));
  const filePath = path.join(dir, 'published', 'deck.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(publishedLike()));
  setCardsInPoolForTesting([]);

  const videoWin: ResolvedMedia = {
    mediaType: 'video',
    mediaTier: 2,
    mediaSource: 'commons',
    videoUrl: 'https://upload.wikimedia.org/wikipedia/commons/test/hook.mp4',
    videoThumbnailUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/test/poster.jpg',
    attribution: 'IAEA Imagebank · CC BY 4.0',
  };
  const calls: Array<{ contextText?: string; seedCount: number }> = [];
  const resolveHook = async (_title: string, _category: string, _isTextDominant: boolean, _fallback: string | undefined, _context: string | undefined, opts: any = {}) => {
    calls.push({ contextText: opts?.contextText, seedCount: opts?.seedCandidates?.length ?? 0 });
    return videoWin;
  };

  const report = await importDeckDocuments([filePath], {
    assess: async () => ({ ok: true, reasons: [], signals: {} as any }),
    resolveHook: resolveHook as any,
  });
  assert.equal(report.imported.length, 1);
  assert.equal(calls.length, 1, 'the resolver runs once per imported document');

  const [hook] = getCardsInPool();
  assert.equal(hook.mediaType, 'video');
  assert.equal(hook.videoUrl, videoWin.videoUrl);
  assert.equal(hook.videoThumbnailUrl, videoWin.videoThumbnailUrl);
  assert.equal(hook.imageUrl, videoWin.videoThumbnailUrl, 'the hook image slot holds the poster');
  assert.equal(hook.leadAttribution, videoWin.attribution, 'the resolver attribution stamps the hook');
});

test('an empty resolver leaves the hook text-dominant with no imageUrl', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-hookempty-'));
  const filePath = path.join(dir, 'published', 'deck.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(publishedLike()));
  setCardsInPoolForTesting([]);

  const emptyWin: ResolvedMedia = { mediaType: 'text_dominant', mediaTier: 4, mediaSource: 'Wikipedia' };
  const report = await importDeckDocuments([filePath], {
    assess: async () => ({ ok: true, reasons: [], signals: {} as any }),
    resolveHook: (async () => emptyWin) as any,
  });
  assert.equal(report.imported.length, 1);

  const [hook] = getCardsInPool();
  assert.equal(hook.mediaType, 'text_dominant');
  assert.equal(hook.imageUrl, undefined, 'the chapter-0 lead image must never be stamped onto the hook');
  assert.equal(hook.videoUrl, undefined);
});

test('dryRun performs zero resolution', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-hookdry-'));
  const filePath = path.join(dir, 'published', 'deck.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(publishedLike()));
  setCardsInPoolForTesting([]);

  let resolverCalls = 0;
  const report = await importDeckDocuments([filePath], {
    assess: async () => ({ ok: true, reasons: [], signals: {} as any }),
    resolveHook: (async () => {
      resolverCalls++;
      return { mediaType: 'text_dominant', mediaTier: 4, mediaSource: 'Wikipedia' } as ResolvedMedia;
    }) as any,
    dryRun: true,
  });
  assert.equal(report.imported.length, 1);
  assert.equal(resolverCalls, 0, 'a dry run must not spend resolver budget');
});

test('a pool card missing the revision stamp is rebuilt once, then fast-pathed', async () => {
  // ADR-0005's subtle case: `deckContentHash` excludes revision_id, so a card imported before
  // the stamp existed matches the fast path forever and never gets stamped. A missing
  // sourceRevisionId is a fast-path miss: the card goes back through the gate and is rebuilt
  // with the stamp — exactly once, because the rebuilt card matches from then on.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-stamp-'));
  const filePath = path.join(dir, 'published', 'deck.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(publishedLike()));

  const stamped = deckCardFromDocument(load(publishedLike()));
  const unstamped = { ...stamped, metadata: { ...stamped.metadata, sourceRevisionId: undefined } };
  setCardsInPoolForTesting([unstamped]);

  let gateCalls = 0;
  const assess = async () => {
    gateCalls++;
    return { ok: true, reasons: [], signals: {} as any };
  };

  const first = await importDeckDocuments([filePath], { assess, resolveHook: noResolve });
  assert.equal(first.unchanged, 0, 'a matching hash alone must not fast-path an unstamped card');
  assert.equal(gateCalls, 1);
  assert.equal(getCardsInPool()[0].metadata.sourceRevisionId, publishedLike().revision_id, 'and it comes out stamped');

  const second = await importDeckDocuments([filePath], { assess });
  assert.equal(second.unchanged, 1);
  assert.equal(gateCalls, 1, 'the stamp makes the card fast-pathable, so no second rebuild');
});

test('a fingerprint match on a truncated card rebuilds it instead of protecting it', async () => {
  // The state the shipped pool snapshot is actually in: a Chernobyl card holding 10 of the deck's
  // slides. Its `deckContentHash` matches the document, so the unchanged fast path called it
  // current — forever, because the hash describes the document and not what the builder made from
  // it. A fingerprint that cannot be repaired by a re-import is guarding a broken card.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-truncated-'));
  const filePath = path.join(dir, 'published', 'deck.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(publishedLike()));

  const whole = deckCardFromDocument(load(publishedLike()));
  setCardsInPoolForTesting([{ ...whole, facts: whole.facts.slice(0, 10) }]);

  let gateCalls = 0;
  const report = await importDeckDocuments([filePath], {
    resolveHook: noResolve,
    assess: async () => {
      gateCalls++;
      return { ok: true, reasons: [], signals: {} as any };
    },
  });

  assert.equal(report.unchanged, 0, 'a card that is not the deck is not unchanged');
  assert.equal(gateCalls, 1, 'and it goes back through the gate on the way in');
  assert.equal(report.replaced, 1);
  assert.equal(getCardsInPool()[0].facts.length, whole.facts.length, 'the pool holds the whole deck again');
  assert.match(report.warnings.join(' '), /of \d+ slides — rebuilding it/, 'and the run says why');
});

test('pool cleanup keeps a curated deck whole; it used to trim it to the app cap', () => {
  // The load path ran the app's 5–10 fact structure over every card in the pool, deck or not:
  // 30 authored slides came out as 10, while contentPool.json still held 30. A deck is only
  // curated until the next restart.
  const document = load(publishedLike());
  const authored = flattenDeck(document).length;
  const card = deckCardFromDocument(document);

  const cleaned = cleanCard(structuredClone(card));
  assert.ok(cleaned, 'the 5-fact floor does not reject a deck');
  assert.equal(cleaned.facts.length, authored, 'every authored slide survives a pool reload');
  assert.equal(cleaned.declaredCardCount, authored + 2, 'hook + deck + takeaways, as the client counts');
  assert.equal(new Set(cleaned.facts.map((f) => f.text)).size, authored, 'and none of them collapsed into each other');

  // The exemption keys on provenance alone. The same slides without the marker are an ordinary
  // card, and the app's structure still applies to those.
  const unmarked = { ...structuredClone(card), metadata: { ...card.metadata, deckProvenance: undefined } };
  const trimmed = cleanCard(unmarked);
  assert.ok(trimmed, 'the unmarked card is still a card');
  assert.ok(
    trimmed.facts.length <= MAX_FACTS && trimmed.facts.length < authored,
    `expected ≤ ${MAX_FACTS} of ${authored} slides for an unmarked card, got ${trimmed.facts.length}`
  );
});

test('a deck takes the slot of the uncurated card for its title, unless told not to', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-supersede-'));
  const filePath = path.join(dir, 'published', 'deck.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(publishedLike()));
  const publish = async (options = {}) =>
    importDeckDocuments([filePath], {
      assess: async () => ({ ok: true, reasons: [], signals: {} as any }),
      resolveHook: noResolve,
      ...options,
    });

  const document = load(publishedLike());
  // The app's own version of the same topic: same title and id, mechanically chunked deck,
  // no provenance. This is the state the pool is in for every topic the harvest reached first.
  const full = deckCardFromDocument(document);
  const uncurated = {
    ...full,
    deck: full.deck?.slice(0, 1),
    facts: full.facts.slice(0, 1),
    metadata: { ...full.metadata },
  };
  // What the app's own harvest leaves behind for this title: same id (both derive it from the
  // article), no provenance and no deck fingerprint, because it was never a deck.
  delete (uncurated.metadata as any).deckProvenance;
  delete (uncurated.metadata as any).deckContentHash;

  setCardsInPoolForTesting([uncurated]);
  const superseded = await publish();
  assert.equal(superseded.replaced, 1, 'the curated deck supersedes the uncurated card by default');
  assert.equal(getCardsInPool().length, 1, 'and does not leave a duplicate topic behind');
  assert.equal(getCardsInPool()[0].metadata.deckProvenance, 'riffle-pipeline');
  assert.ok((getCardsInPool()[0].deck?.length ?? 0) > 1, 'the served deck is the pipeline\'s');

  setCardsInPoolForTesting([uncurated]);
  const untouched = await publish({ addOnly: true });
  assert.equal(untouched.replaced, 0);
  assert.equal(untouched.added, 0, 'add-only imports neither');
  assert.equal(getCardsInPool()[0].metadata.deckProvenance, undefined, 'live traffic is left alone');
});

test('a live upgrade does not evict a curated deck', () => {
  // The upgrader fires on a card below the current quality version — which is exactly how a
  // deck imported before a version bump looks. Without the lock it would re-harvest the article
  // and overwrite 30 authored cards with sentence extraction, silently and while serving.
  const deck = deckCardFromDocument(load(publishedLike()));
  setCardsInPoolForTesting([{ ...deck, qualityVersion: 0 }]);

  const attempt = queueLiveTopicUpgrade(deck.title, 'History');
  assert.equal(attempt.queued, false);
  assert.equal(attempt.reason, 'pipeline_deck');
  assert.equal(getCardsInPool()[0].metadata.deckProvenance, 'riffle-pipeline');
});

test('a dry run checks everything and writes nothing', async () => {
  setCardsInPoolForTesting([]);
  const report = await importDeckDocuments([FIXTURE], {
    assess: async () => ({ ok: true, reasons: [], signals: {} as any }),
  });
  assert.equal(report.imported.length, 0, 'the committed fixture is a review-queue document');
  assert.match(report.refused[0].reasons[0], /validation\.passed/);
  assert.equal(getCardsInPool().length, 0);
});

test('discovery finds published documents and ignores pipeline internals', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-discover-'));
  fs.mkdirSync(path.join(dir, 'published'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'decks', 'some-deck'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'published', 'a.json'), JSON.stringify(publishedLike()));
  fs.writeFileSync(path.join(dir, 'decks', 'some-deck', 'deck.repaired.json'), '{}');
  fs.writeFileSync(path.join(dir, 'decks', 'some-deck', 'review-queue.json'), '{}');

  assert.deepEqual(discoverDeckDocuments(dir), [path.join(dir, 'published', 'a.json')]);
  assert.deepEqual(discoverDeckDocuments(path.join(dir, 'published', 'a.json')), [path.join(dir, 'published', 'a.json')]);
  assert.deepEqual(discoverDeckDocuments(path.join(dir, 'nope')), []);
});

/** Write `n` distinguishable published documents into <dir>/published. */
function deckDirectory(count = 1): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-auto-'));
  const published = path.join(dir, 'published');
  fs.mkdirSync(published, { recursive: true });
  for (let index = 0; index < count; index++) {
    const doc = publishedLike();
    doc.slug = `deck-${index}`;
    doc.title = `Deck ${index}`;
    doc.source_url = `https://en.wikipedia.org/wiki/Deck_${index}`;
    doc.revision_id = `${1000 + index}`;
    const file = path.join(published, `deck-${index}.json`);
    fs.writeFileSync(file, JSON.stringify(doc));
    // Recency is authored, not incidental. Writing files back to back can land them inside one
    // mtime tick on a fast runner, and a capped pass then kept an arbitrary two of the three
    // (what CI saw, on ext4, where directory order is not creation order either).
    const mtime = new Date(1_700_000_000_000 + index * 60_000);
    fs.utimesSync(file, mtime, mtime);
  }
  return dir;
}

test('the automatic pass imports a deck once, then has nothing to do', async () => {
  const root = deckDirectory(1);
  let gateCalls = 0;
  const assess = async () => {
    gateCalls++;
    return { ok: true, reasons: [], signals: {} as any };
  };
  setCardsInPoolForTesting([]);

  const first = await autoImportDeckDocuments({ root, assess, resolveHook: noResolve });
  assert.equal(first.added, 1, 'a published deck reaches the pool with no one running a CLI');
  assert.equal(gateCalls, 1);
  const cardId = getCardsInPool()[0].id;

  // The boot pass and the timer pass are the same call; the second one is where a naive
  // implementation would spend a Wikidata round trip per deck, per minute, forever.
  const second = await autoImportDeckDocuments({ root, assess });
  assert.equal(second.added, 0);
  assert.equal(second.unchanged, 1);
  assert.equal(gateCalls, 1, 'an unchanged deck must not be re-gated');
  assert.equal(getCardsInPool()[0].id, cardId, 'and the card is left alone');
});

test('a deck published after the server started is picked up by the next pass', async () => {
  const root = deckDirectory(1);
  setCardsInPoolForTesting([]);
  await autoImportDeckDocuments({ root, assess: async () => ({ ok: true, reasons: [], signals: {} as any }), resolveHook: noResolve });

  const extra = publishedLike();
  extra.slug = 'deck-late';
  extra.title = 'Deck Late';
  extra.source_url = 'https://en.wikipedia.org/wiki/Deck_Late';
  extra.revision_id = '2000';
  fs.writeFileSync(path.join(root, 'published', 'deck-late.json'), JSON.stringify(extra));

  const pass = await autoImportDeckDocuments({ root, assess: async () => ({ ok: true, reasons: [], signals: {} as any }), resolveHook: noResolve });
  assert.equal(pass.added, 1);
  assert.equal(pass.unchanged, 1);
  assert.equal(getCardsInPool().length, 2);
});

test('a capped pass does not depend on the order the filesystem happens to list', () => {
  // The regression CI caught. Three decks written in one loop can share an mtime, and a sort with
  // only that key then leaves the tie to readdir: APFS returns creation order, ext4 hash order, so
  // "which two of the three decks get imported" differed by machine. Ties must go to the path.
  const stamp = 1_700_000_000_000;
  const files = ['/decks/published/deck-2.json', '/decks/published/deck-0.json', '/decks/published/deck-1.json'];
  assert.deepEqual(
    orderDeckDocumentsByRecency(files, () => stamp),
    ['/decks/published/deck-0.json', '/decks/published/deck-1.json', '/decks/published/deck-2.json'],
    'identical mtimes import in path order, whatever order they were listed in'
  );
  // A real difference in recency still wins over the name, which is the whole point of the sort.
  assert.deepEqual(
    orderDeckDocumentsByRecency(files, (file) => (file.endsWith('deck-1.json') ? stamp + 1 : stamp)),
    ['/decks/published/deck-1.json', '/decks/published/deck-0.json', '/decks/published/deck-2.json']
  );
});

test('a pass is capped, newest first, so a golden run cannot spend the boot', async () => {
  const root = deckDirectory(3);
  setCardsInPoolForTesting([]);
  const pass = await autoImportDeckDocuments({
    root,
    limit: 2,
    resolveHook: noResolve,
    assess: async () => ({ ok: true, reasons: [], signals: {} as any }),
  });
  assert.equal(pass.added, 2);
  const titles = getCardsInPool().map((card) => card.title).sort();
  assert.deepEqual(titles, ['Deck 1', 'Deck 2'], 'the oldest document waits for the next pass');
});

test('no deck directory is not an error', async () => {
  const missing = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-nobeards-')), 'published');
  const notes: string[] = [];
  const pass = await autoImportDeckDocuments({ root: missing, log: (message) => notes.push(message) });
  assert.equal(pass.added, 0);
  assert.equal(pass.refused.length, 0);
  assert.match(notes.join(' '), /no deck directory/);
  assert.ok(path.isAbsolute(defaultDeckDirectory()));
});

// --- the build loop: `npm run dev` also runs the curator -----------------------------------

/** A child process the tests can watch without starting one. */
function fakeChild() {
  const events: Record<string, Array<(arg?: unknown) => void>> = {};
  const child = {
    killed: false,
    kill: () => {
      child.killed = true;
      return true;
    },
    on: (name: string, fn: (arg?: unknown) => void) => {
      (events[name] = events[name] || []).push(fn);
    },
    emit: (name: string, ...args: unknown[]) => (events[name] || []).forEach((fn) => fn(...(args as [unknown]))),
  };
  return child as unknown as ChildProcess & { emit: (name: string, ...args: unknown[]) => void };
}

/** A pipeline checkout the plan can find, at the layout `scripts/setup-riffle-pipeline.sh` makes. */
function fakePipeline(): { bin: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-loop-'));
  const pipelineDir = path.join(dir, 'riffle-pipeline');
  const bin = path.join(pipelineDir, '.venv', 'bin', 'riffle');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(bin, 0o755);
  return { bin, dir: pipelineDir };
}

test('the loop starts when there is a pipeline and a key, and says why when there is not', () => {
  const { bin, dir } = fakePipeline();
  const base = { GEMINI_API_KEY: 'k', RIFFLE_BIN: bin, RIFFLE_PIPELINE_DIR: dir };

  const go = planBuildLoop(base as NodeJS.ProcessEnv);
  assert.equal(go.enabled, true, go.reason);
  assert.deepEqual(go.args.slice(0, 2), ['loop', '--forever']);
  assert.ok(go.args.includes('--max-topics'), 'a pass is bounded, because a deck is ~140 model calls');
  assert.ok(go.args.includes('--interval-minutes'));

  // Production does not run an unattended publisher it was never asked to run.
  const prod = planBuildLoop({ ...base, NODE_ENV: 'production' } as NodeJS.ProcessEnv);
  assert.equal(prod.enabled, false);
  assert.match(prod.reason, /production/);
  assert.equal(planBuildLoop({ ...base, NODE_ENV: 'production', RIFFLE_LOOP: '1' } as NodeJS.ProcessEnv).enabled, true);

  // A box with no key would spend a whole pass discovering stage 3 cannot write.
  const noKey = planBuildLoop({ RIFFLE_BIN: bin, RIFFLE_PIPELINE_DIR: dir } as NodeJS.ProcessEnv);
  assert.equal(noKey.enabled, false);
  assert.match(noKey.reason, /GEMINI_API_KEY/);

  // And a missing pipeline is the one case where the answer is an instruction.
  const noBin = planBuildLoop({ GEMINI_API_KEY: 'k', RIFFLE_BIN: path.join(dir, 'nope') } as NodeJS.ProcessEnv);
  assert.equal(noBin.enabled, false);
  assert.match(noBin.reason, /pipeline/);
});

test('the pool the loop scores is the configured one, and so is the directory it publishes to', () => {
  const { bin, dir } = fakePipeline();
  const plan = planBuildLoop({
    GEMINI_API_KEY: 'k',
    RIFFLE_BIN: bin,
    RIFFLE_PIPELINE_DIR: dir,
    RIFFLE_LOOP_MAX_TOPICS: '5',
    RIFFLE_LOOP_POOL_SIZE: '40',
    RIFFLE_LOOP_INTERVAL_MINUTES: '5',
    RIFFLE_LOOP_SOURCES: 'good',
  } as NodeJS.ProcessEnv);
  const args = plan.args.join(' ');
  assert.match(args, /--max-topics 5/);
  assert.match(args, /--pool-size 40/);
  assert.match(args, /--interval-minutes 5/);
  assert.match(args, /--source good/);
  assert.ok(!args.includes('--published-dir'), 'by default the directory the pipeline is configured for');
});

test('the child is started once, tied to this process, and not relaunched when it dies', () => {
  const { bin, dir } = fakePipeline();
  const started: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
  const child = fakeChild();
  const handle = startDeckBuildLoop({ GEMINI_API_KEY: 'k', RIFFLE_BIN: bin, RIFFLE_PIPELINE_DIR: dir } as NodeJS.ProcessEnv,
    (command, args, options) => {
      started.push({ command, args, options });
      return child as unknown as ChildProcess;
    });

  assert.equal(started.length, 1);
  assert.equal(started[0].command, bin);
  assert.equal(started[0].options.cwd, dir);
  assert.equal(started[0].options.stdio, 'inherit', 'its pass lines belong in the dev log');

  handle.stop();
  assert.equal(child.killed, true, 'a loop that outlived the server would keep publishing');

  // A failed pass already said why in its own log; relaunching it would pay for the same failure.
  child.emit('exit', 1);
  assert.equal(started.length, 1);
});

test('a disabled loop starts nothing and logs its reason', () => {
  const { bin, dir } = fakePipeline();
  let calls = 0;
  const handle = startDeckBuildLoop({ RIFFLE_LOOP: '0', GEMINI_API_KEY: 'k', RIFFLE_BIN: bin, RIFFLE_PIPELINE_DIR: dir } as NodeJS.ProcessEnv,
    () => {
      calls += 1;
      return fakeChild() as unknown as ChildProcess;
    });
  assert.equal(calls, 0);
  assert.equal(handle.child, null);
  handle.stop();
});

test('--force imports a review-queue deck and says that is what it did', async () => {
  setCardsInPoolForTesting([]);
  const report = await importDeckDocuments([FIXTURE], {
    force: true,
    resolveHook: noResolve,
    assess: async () => ({ ok: true, reasons: [], signals: {} as any }),
  });
  assert.equal(report.imported.length, 1, 'the committed fixture is a review-queue document, which force can look at');
  assert.equal(report.warnings.length, 1, 'and the reason it is not publishable has to be said out loud');
  assert.match(report.warnings[0], /validation\.passed is not true/);
  assert.match(report.warnings[0], /--force/);
  assert.equal(getCardsInPool().length, 1);
});

test('the automatic pass cannot force: a review-queue deck never reaches the pool by itself', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-auto-force-'));
  fs.mkdirSync(path.join(dir, 'published'), { recursive: true });
  // The fixture as committed, verdict and all — not publishedLike().
  fs.writeFileSync(path.join(dir, 'published', 'chernobyl-disaster.json'), JSON.stringify(raw));
  setCardsInPoolForTesting([]);

  const pass = await autoImportDeckDocuments({
    root: dir,
    assess: async () => ({ ok: true, reasons: [], signals: {} as any }),
  });
  assert.equal(pass.imported.length, 0);
  assert.match(pass.refused[0].reasons[0], /validation\.passed/);
  assert.equal(pass.warnings.length, 0);
  assert.equal(getCardsInPool().length, 0);
});

test('force buys you the verdict, nothing else', () => {
  // Attribution is what a reader has to credit the source with; a document without it is not a
  // document, and no flag makes it one.
  const noCredit = publishedLike();
  delete noCredit.attribution;
  const parsed = parseDeckDocument(noCredit, FIXTURE, { allowUnvalidated: true });
  assert.equal(parsed.ok, false);
  assert.match((parsed as any).error, /attribution/);
});

test('a file with no validation block never went through stage 8', () => {
  const noVerdict = JSON.parse(JSON.stringify(raw));
  delete noVerdict.validation;
  const parsed = parseDeckDocument(noVerdict, FIXTURE, { allowUnvalidated: true });
  assert.equal(parsed.ok, false);
  assert.match((parsed as any).error, /validation/);
});

test('importDeckDocuments records the resolved document path for both dry-run and live imports', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-import-path-'));
  const docPath = path.join(dir, 'chernobyl-disaster.json');
  fs.writeFileSync(docPath, JSON.stringify(publishedLike()));
  setCardsInPoolForTesting([]);

  const dry = await importDeckDocuments([docPath], {
    dryRun: true,
    skipSafetyGate: true,
  });
  assert.equal(dry.imported.length, 1);
  assert.equal(dry.imported[0].path, path.resolve(docPath));

  const live = await importDeckDocuments([docPath], {
    skipSafetyGate: true,
    resolveHook: noResolve,
  });
  assert.equal(live.imported.length, 1);
  assert.equal(live.imported[0].path, path.resolve(docPath));
});

test('ArchiveStore preserves deckProvenance and deckContentHash across upsertCards and getTopicCardPayload', async () => {
  const card = deckCardFromDocument(publishedLike());
  assert.equal(card.metadata?.deckProvenance, 'riffle-pipeline');
  assert.ok(card.metadata?.deckContentHash);

  const store = new ArchiveStore(false);
  await store.upsertCards([card]);
  const rebuilt = await store.getTopicCardPayload(card.id);
  assert.ok(rebuilt, 'archived deck should rebuild cleanly');
  assert.equal(rebuilt!.metadata?.deckProvenance, 'riffle-pipeline');
  assert.equal(rebuilt!.metadata?.deckContentHash, card.metadata?.deckContentHash);
  // ADR-0005: the source revision rides the existing metadata jsonb — no new archive column.
  assert.ok(card.metadata?.sourceRevisionId);
  assert.equal(rebuilt!.metadata?.sourceRevisionId, card.metadata?.sourceRevisionId);
});

test('the resolver youtubeStart window rides the hook card through to the topic (e11s01-8)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-import-'));
  const filePath = path.join(dir, 'published', 'deck.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(publishedLike()));
  setCardsInPoolForTesting([]);

  const allowed = await importDeckDocuments([filePath], {
    resolveHook: async () => ({
      mediaType: 'video' as const,
      mediaTier: 3 as const,
      mediaSource: 'YouTube (Creative Commons)',
      youtubeVideoId: 'ytstart00001',
      youtubeStart: 120,
    }),
    skipSafetyGate: true,
  });
  assert.equal(allowed.imported.length, 1);
  const [imported] = getCardsInPool();
  assert.equal(imported.youtubeStart, 120, 'deck pipeline must copy youtubeStart off the resolver result');
  assert.equal(transformCardToTopic(imported).youtubeStart, 120, 'feed mapping must carry youtubeStart to the client');
});
