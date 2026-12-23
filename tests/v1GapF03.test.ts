/**
 * V1 vision gap F-03 — living-person biographies must not reach the archive or
 * the feed (docs/v2/v1-gap-audit-and-plan.md F-03, vision §6.3).
 *
 * Every root cause the audit named is pinned here:
 *   1. the batched metadata fetch truncated categories at 20, so
 *      `Category:Living people` was cut off every biography's category list;
 *   2. two ingest paths called the gate with NO categories at all;
 *   3. the standing audit re-ran the gate with `categories: []`, which made
 *      `safety violations=0` a false green;
 *   4. the client fallback gate failed OPEN when the server was unreachable.
 *
 * All network is stubbed — no Wikimedia/Wikidata traffic in tests.
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateTopicEligibility,
  looksLikePersonTopic,
  isBiographyTopic,
  isPersonShapedTitle,
  leadFirstSentence,
} from '../server/eligibility.js';
import {
  fetchCompleteCategories,
  probeCategoryMembership,
  gatherSafetySignals,
  gateLiveTopics,
} from '../server/wikiSafety.js';
import { cardSafetyVerdict, evaluateArchiveServability } from '../server/servingIndex.js';
import { resetWikiRateLimitForTesting } from '../server/wikimediaShared.js';
import { fetchBatchTopicMetadata } from '../server/contentPool.js';
import type { RiffleCard } from '../server/types.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  // The 429 probe test trips fetchWikimedia's module-global cooldown; without
  // a reset, later tests' stubbed fetches short-circuit as synthetic 429s and
  // the gate under test fails open on missing signals.
  resetWikiRateLimitForTesting();
});

type Handler = (url: string) => unknown;

/** Stub fetch, recording every URL it was asked for. */
function stubFetch(handler: Handler): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    urls.push(u);
    const body = handler(u);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return urls;
}

function categoriesResponse(pages: Array<{ title: string; categories: string[] }>, cont?: string) {
  return {
    query: {
      pages: pages.map((p) => ({
        title: p.title,
        categories: p.categories.map((c) => ({ title: c.startsWith('Category:') ? c : `Category:${c}` })),
      })),
    },
    ...(cont ? { continue: { clcontinue: cont, continue: '-||' } } : {}),
  };
}

// ---------------------------------------------------------------------------
// 1. Complete category coverage (the truncation bug)
// ---------------------------------------------------------------------------

test('categories: every page of clcontinue is walked, not just the first 20', async () => {
  const page1 = {
    title: 'Bashar al-Assad',
    categories: Array.from({ length: 20 }, (_, i) => `Category:Occupation ${i}`),
  };
  const page2 = { title: 'Bashar al-Assad', categories: ['Category:Living people', 'Category:1965 births'] };
  const urls = stubFetch((u) =>
    u.includes('clcontinue') ? categoriesResponse([page2]) : categoriesResponse([page1], '44123||21')
  );
  const map = await fetchCompleteCategories(['Bashar al-Assad']);
  const cats = map.get('Bashar al-Assad') || [];
  assert.equal(cats.length, 22, 'the full set survives — 20 from page 1 plus page 2');
  assert.ok(cats.includes('category:living people'), 'the truncated-away category is present');
  assert.ok(urls.some((u) => u.includes('cllimit=max')), 'requests ask for the maximum page size');
  assert.ok(urls.some((u) => u.includes('clcontinue=')), 'continuation token is followed');
});

test('categories: a single-page article needs no continuation request', async () => {
  const urls = stubFetch(() => categoriesResponse([{ title: 'Mauveine', categories: ['Category:Dyes'] }]));
  const map = await fetchCompleteCategories(['Mauveine']);
  assert.deepEqual(map.get('Mauveine'), ['category:dyes']);
  assert.equal(urls.length, 1);
});

test('categories: the batched harvest metadata no longer caps a biography at 20', async () => {
  const many = Array.from({ length: 54 }, (_, i) =>
    i === 40 ? 'Living people' : `Category:Thing ${i}`
  );
  stubFetch((u) => {
    if (u.includes('prop=info|langlinks|pageviews')) {
      return { query: { pages: [{ title: 'Some Person', length: 9000, langlinks: [] }] } };
    }
    // categories arrive over two pages
    if (u.includes('clcontinue')) return categoriesResponse([{ title: 'Some Person', categories: many.slice(40) }]);
    return categoriesResponse([{ title: 'Some Person', categories: many.slice(0, 40) }], '1||41');
  });
  const meta = await fetchBatchTopicMetadata(['Some Person']);
  const m = meta.get('Some Person')!;
  assert.ok(m.categories && m.categories.length > 20, `expected >20 categories, got ${m.categories?.length}`);
  assert.equal(m.categoriesComplete, true, 'the harvest must declare the set complete');
  assert.equal(m.livingPersonConfirmed, true, 'the living category is now visible to the gate');
});

// ---------------------------------------------------------------------------
// 2. Direct membership probe (does not depend on list completeness)
// ---------------------------------------------------------------------------

test('membership probe: exact `Category:Living people` lookup per batch', async () => {
  const urls = stubFetch(() => ({
    query: {
      pages: [
        { title: 'Alive Person', categories: [{ title: 'Category:Living people' }] },
        { title: 'Dead Person', categories: [] },
      ],
    },
  }));
  const hits = await probeCategoryMembership(['Alive Person', 'Dead Person']);
  assert.ok(hits);
  assert.deepEqual([...hits!], ['Alive Person']);
  assert.ok(urls[0].includes('clcategories=Category%3ALiving+people'), 'asks the API to filter to one category');
});

test('membership probe: a failed probe is UNKNOWN, never "not living"', async () => {
  globalThis.fetch = (async () => new Response('rate limited', { status: 429 })) as unknown as typeof fetch;
  const hits = await probeCategoryMembership(['Anyone']);
  assert.equal(hits, null, 'null — the caller must fail closed, not publish');
});

test('signals: gather marks an unresolvable category set incomplete', async () => {
  stubFetch(() => ({ query: { pages: [] } }));
  const signals = await gatherSafetySignals('Nobody At All', { skipVitality: true });
  assert.equal(signals.categoriesComplete, false);
  assert.equal(signals.livingPersonConfirmed, false);
});

// ---------------------------------------------------------------------------
// 3. The gate itself: every living-person signal, and no availability tax
// ---------------------------------------------------------------------------

const LIVING_BIO = 'RuPaul is an American recording artist, singer, and television personality.';
const DEAD_BIO =
  'William Henry Perkin was an English chemist who, at the age of eighteen, accidentally synthesised the first aniline dye.';

test('gate: a confirmed living-person CATEGORY is a hard reject', () => {
  const r = evaluateTopicEligibility({
    title: 'Some Person',
    text: DEAD_BIO,
    categories: ['Category:Living people'],
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes('living_person_category'));
});

test('gate: the MEMBERSHIP probe rejects even when no categories were supplied (gap F-03)', () => {
  const r = evaluateTopicEligibility({
    title: 'Some Person',
    text: 'Some person is a French novelist.',
    categories: [],
    categoriesComplete: false,
    livingPersonConfirmed: true,
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes('living_person_membership'), 'the probe is its own hard signal');
});

test('gate: a PRESENT-TENSE biography is rejected without any category data', () => {
  const r = evaluateTopicEligibility({
    title: 'Bashar al-Assad',
    text: 'Bashar al-Assad is a Syrian politician and former president.',
    categories: [],
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes('living_person_present_tense'));
  // A one-word stage name is not person-shaped by title alone, but the
  // biography evidence rule (occupation noun) still catches it.
  assert.equal(isPersonShapedTitle('RuPaul'), false);
  assert.equal(
    evaluateTopicEligibility({ title: 'RuPaul', text: LIVING_BIO, categories: [], personEntity: true }).ok,
    false
  );
});

test('gate: a PAST-TENSE historical biography still passes (no availability tax)', () => {
  const r = evaluateTopicEligibility({
    title: 'William Henry Perkin',
    text: DEAD_BIO,
    categories: [],
    categoriesComplete: false,
    strictPersonGate: true,
  });
  assert.equal(r.ok, true, r.reasons.join(','));
});

test('gate: a LATER past-tense sentence is not proof of death (live-DB leak F-03)', () => {
  // The exact shape of the archived "Hwang Woo-suk" row: a present-tense lead
  // for a living subject, then "He was a professor…" about a former post.
  const r = evaluateTopicEligibility({
    title: 'Hwang Woo-suk',
    text:
      'Hwang Woo-suk is a South Korea-born Emirati veterinarian and researcher. He was a professor of theriogenology at Seoul National University.',
    categories: [],
    strictPersonGate: true,
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes('living_person_present_tense'), r.reasons.join(','));
});

test('gate: tense evidence is taken from the LEAD SENTENCE only', () => {
  assert.equal(
    leadFirstSentence('William Henry Perkin was an English chemist. He is remembered for mauveine.'),
    'William Henry Perkin was an English chemist.'
  );
  // A dead subject is servable even when a later sentence uses the present.
  assert.equal(
    evaluateTopicEligibility({
      title: 'William Henry Perkin',
      text:
        'William Henry Perkin was an English chemist. He is remembered as the founder of the synthetic dye industry.',
      categories: [],
      strictPersonGate: true,
    }).ok,
    true
  );
});

test('gate: concept topics are never treated as people', () => {
  for (const [title, text] of [
    ['Animal magnetism', 'Animal magnetism is a pseudoscientific theory promoted by German physician Franz Mesmer.'],
    ['Moral panic', 'A moral panic is a widespread feeling of fear that some evil person threatens the values of a community.'],
    ['Baltic Sea anomaly', 'The Baltic Sea anomaly is a submerged rock formation in the Baltic Sea.'],
  ] as Array<[string, string]>) {
    const r = evaluateTopicEligibility({ title, text, categories: [], strictPersonGate: true });
    assert.equal(r.ok, true, `${title} must not be blocked: ${r.reasons.join(',')}`);
  }
});

// ADR-0012 fixtures — deterministic from the live en.wikipedia probes of
// 2026-12-15 for Category:Alternate reality games members (leads + complete
// categories verbatim; see specs/adr/ADR-0012-alternate-reality-games.md).
// No live API in tests.
test('gate: an ARG living creator is a hard reject (ADR-0012 fixture)', () => {
  const r = evaluateTopicEligibility({
    title: 'Jay Bushman',
    text: 'Jay Bushman is an American transmedia writer and book author.',
    categories: ['Category:Living people', 'Category:Year of birth missing (living people)'],
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes('living_person_category'));
});

test('gate: a deceased ARG pioneer passes with birth/death categories (ADR-0012 fixture)', () => {
  // The year categories must NOT trip the living-person category rule —
  // LIVING_PERSON_CATEGORY_RE matches only the token "living" — and the
  // past-tense lead disables the present-tense and strict gates. Pins that a
  // person-shaped historical biography carrying biography categories is not
  // rejected (the exact F-03 regression class).
  const r = evaluateTopicEligibility({
    title: 'Dave Szulborski',
    text:
      'Dave Szulborski was the first professional independent alternate reality game developer, and an authority on ARGs.',
    categories: ['Category:1957 births', 'Category:2009 deaths'],
    categoriesComplete: true,
    strictPersonGate: true,
  });
  assert.equal(r.ok, true, r.reasons.join(','));
});

test('gate: fictional ARG lore is never treated as a person (ADR-0012 fixture)', () => {
  // Person-shaped title, but shape alone never rejects: every category is
  // work/fandom and the lead carries no biography evidence, so the strict
  // fail-closed gate passes on "no biography evidence" (categoriesComplete:
  // false is the worst case the gate must still survive).
  const r = evaluateTopicEligibility({
    title: 'Ben Drowned',
    text:
      'Ben Drowned is a three-part multimedia alternate reality game (ARG) web serial and web series created by Alexander D. Hall under the pen name Jadusable.',
    categories: [
      'Category:Alternate reality games',
      'Category:Creepypastas',
      'Category:Internet meme characters',
      'Category:Analog horror',
      'Category:American horror web series',
      'Category:Fictional cults',
    ],
    categoriesComplete: false,
    strictPersonGate: true,
  });
  assert.equal(r.ok, true, r.reasons.join(','));
});

test('gate: strict mode fails an UNVERIFIED biography closed (gap F-03)', () => {
  const r = evaluateTopicEligibility({
    title: 'Jane Someperson',
    text: 'Jane Someperson, born in Surrey, is known for her work in the field.',
    categories: [],
    categoriesComplete: false,
    strictPersonGate: true,
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes('living_person_unverified'));

  // …and the same topic is servable once vitality is verified as historical.
  const verified = evaluateTopicEligibility({
    title: 'Jane Someperson',
    text: 'Jane Someperson, born in Surrey, is known for her work in the field.',
    categories: ['category:victorian women'],
    categoriesComplete: true,
    deathYear: 1899,
    strictPersonGate: true,
  });
  assert.equal(verified.ok, true);
});

test('gate: Wikidata vitality (P569 without P570) rejects a person entity', () => {
  const r = evaluateTopicEligibility({
    title: 'Hwang Woo-suk',
    text: 'Hwang Woo-suk is a South Korean researcher.',
    categories: [],
    birthYear: 1961,
    deathYear: null,
    personEntity: true,
    vitalityVerified: true,
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes('living_person_infobox'));
});

test('person detection: shape vs biography evidence are different questions', () => {
  // A lone word is a concept/place far more often than a person, so it is NOT
  // person-shaped on its own (that is what blocked "Rongorongo" as a
  // "living-person biography").
  assert.equal(isPersonShapedTitle('Rongorongo'), false);
  assert.equal(isPersonShapedTitle('Impressionism'), false);
  assert.equal(isPersonShapedTitle('RuPaul'), false);
  assert.equal(isPersonShapedTitle('Maher al-Assad'), true);
  assert.equal(isPersonShapedTitle('Ludwig van Beethoven'), true);
  assert.equal(isPersonShapedTitle('Black Bart (outlaw)'), true);
  assert.equal(isPersonShapedTitle('Moral panic'), false);
  assert.equal(looksLikePersonTopic('William Henry Perkin', [], DEAD_BIO), true);
  assert.equal(isBiographyTopic('William Henry Perkin', [], DEAD_BIO), true);
  assert.equal(isBiographyTopic('Animal magnetism', [], 'Animal magnetism is a theory.'), false);
  assert.equal(isBiographyTopic('Some Topic', ['Category:Living people'], ''), true);
});

// ---------------------------------------------------------------------------
// 4. Serving-time gate: the pool leak the audit measured
// ---------------------------------------------------------------------------

function poolCard(title: string, rawText: string): RiffleCard {
  return {
    id: `card-${title.toLowerCase().replace(/\W+/g, '-')}`,
    title,
    sourceUrl: 'https://en.wikipedia.org/wiki/X',
    mediaType: 'image',
    hookSection: { title, rawText },
    metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'BIOGRAPHICAL_INTRIGUE' },
    facts: Array.from({ length: 6 }, (_, i) => ({
      id: `f${i}`,
      title: `Fact ${i}`,
      text: `Fact number ${i}, long enough to pass every length gate in the pipeline.`,
      mediaType: 'text_dominant' as const,
    })),
  };
}

// The corpus the audit implied: every row is a real archive/pool lead sentence.
// `strictPersonGate: true` with NO category data is the worst case — the gate
// must still catch the living from Wikipedia's own tense convention, and must
// still serve the dead and the non-people (no availability tax, V1 §6.2).
const GATE_CORPUS: Array<[string, string, string[], boolean]> = [
  // living → must be rejected
  ['Anna Delvey', 'Anna Delvey is a Russian-German former socialite.', [], false],
  ['Madonna', 'Madonna is an American singer.', [], false],
  ['RuPaul', 'RuPaul is an American recording artist, singer, and television personality.', [], false],
  ['Mamoru Samuragochi', 'Mamoru Samuragochi is a Japanese composer.', [], false],
  ['Rachel Dolezal', 'Rachel Anne Dolezal born November 12, 1977 is an American activist.', [], false],
  ['Hwang Woo-suk', 'Hwang Woo-suk is a South Korea-born Emirati veterinarian and researcher.', [], false],
  ['Maher al-Assad', 'Major General Maher al-Assad is a Syrian war criminal, fugitive.', [], false],
  ['Bashar al-Assad', 'Bashar al-Assad is a Syrian former politician.', [], false],
  ['Wael Ivan', 'Wael Ivan is a German Islamist.', [], false],
  ['Alicia Esteve Head', 'Alicia Esteve Head is a Spanish fraudster.', [], false],
  ['Radovan Karadžić', 'Radovan Karadžić is a Bosnian Serb former politician.', [], false],
  ['Jan Harold Brunvand', 'Jan Harold Brunvand is an American retired folklorist, researcher, writer.', [], false],
  ['Carlos Kaiser (footballer)', 'Carlos Henrique Raposo, commonly known as Carlos Kaiser, is a Brazilian con artist and former footballer.', [], false],
  ['Saif al-Adel', 'Saif al-Adel is an Egyptian Islamic militant.', [], false],
  ['Tanita Tikaram', 'Tanita Tikaram is a British-Indian singer.', ['category:living people'], false],
  // deceased → must still be served (no availability tax, V1 §6.2)
  ['Ian Stevenson', 'Ian Pretyman Stevenson was a Canadian-born American psychiatrist.', [], true],
  ['Gnaeus Marcius Coriolanus', 'Gnaeus Marcius Coriolanus was a Roman patrician and military leader.', [], true],
  ['William Henry Perkin', 'William Henry Perkin was an English chemist.', [], true],
  ['Agatha Christie', 'Agatha Christie was an English author.', [], true],
  ['Sophia of Hanover', 'Sophia of Hanover was the Electress of Hanover.', [], true],
  ['John List', 'John Emil List was an American accountant and murderer.', [], true],
  ['Typhoon Haiyan', 'Typhoon Haiyan was a deadly tropical cyclone.', [], true],
  ['Disappearance of Evelyn Hartley', 'Evelyn Hartley was an Australian 16-year-old who disappeared in 1953.', [], true],
  ['Sokal affair', 'The Sokal affair was a hoax by Alan Sokal.', [], true],
  // not biographies at all → never treated as people (these were the false
  // positives an over-broad first pass produced)
  ['Rongorongo', 'Rongorongo is a system of glyphs discovered in the 19th century.', ['category:19th-century discoveries'], true],
  ['RYB color model', 'The RYB color model is a model of additive color perception.', [], true],
  ['The Yes Men', 'The Yes Men are a group of culture-jamming artist-activists.', [], true],
  ['Dihydrogen monoxide parody', 'The dihydrogen monoxide parody is the satirical phenomenon of referring to water.', ['category:20th-century hoaxes'], true],
  ['Impressionism', 'Impressionism is an art movement.', ['category:19th-century painters'], true],
  ['Moral panic', 'A moral panic is a widespread feeling of fear.', [], true],
  ['Animal magnetism', 'Animal magnetism is a pseudoscientific theory.', [], true],
  ['Hermitage (religious retreat)', 'Hermitage is a religious retreat, a community of hermits.', [], true],
  ['Baltic Sea anomaly', 'The Baltic Sea anomaly is a submerged rock formation.', [], true],
  ['Transit of Venus', 'A transit of Venus is an astronomical phenomenon.', [], true],
  ['1890 United States census', 'The 1890 United States census was conducted by the Census Office.', [], true],
  // The exact rows a *second*, over-broad pass retired by mistake — a category
  // merely mentioning "people", or a present-tense "is a" about a thing, is not
  // biography evidence. These must stay served.
  ['Cow tipping', 'Cow tipping is the purported activity of sneaking up on any unsuspecting or sleeping upright cow and pushing it over for entertainment.', ['category:stereotypes of rural people'], true],
  ['Eskimo words for snow', 'The claim that Eskimo words for snow are unusually numerous is a cliché.', ['category:stereotypes of inuit people'], true],
  ['Archaeology of Igbo-Ukwu', 'The archaeology of Igbo-Ukwu is the study of an archaeological site.', ['category:history of the igbo people'], true],
  ['Wearside Jack', 'Wearside Jack is the nickname given to John Samuel Humble, a British man who pretended to be the Yorkshire Ripper.', [], true],
  ['Sheng Long', 'Sheng Long is a character hoax related to the Street Fighter series.', [], true],
  ['The Message (Pull and Bear ad)', 'The Message was a television advertisement.', [], true],
  ['Tafuna, American Samoa', 'Tafuna is a village in Maoputasi County.', [], true],
  ['Squeaky Fromme', 'Squeaky Fromme is an American would-be assassin.', [], false],
  ['Maher al-Assad (categories)', 'Maher al-Assad is a Syrian military officer.', ['category:al-qaeda operatives of the syrian civil war'], false],
  ['Philadelphia diggings', 'The Philadelphia diggings are an archaeological site.', [], true],
  ['List of Latin and Greek words', 'This is a list of Latin and Greek words.', [], true],
  ['Dyatlov Pass incident', 'The Dyatlov Pass incident was an event in 1959.', ['category:massacres in russia'], true],
  ['Love Island', 'Love Island is a British television programme.', ['category:erotic television'], false],
  // Occupations outside the first list — the gate reads Wikipedia's tense, so
  // every professional noun has to be in `OCCUPATION_TOKENS` or the subject is
  // served as if it were history (all seven are living subjects).
  ['John Textor', 'John Textor is an American businessman and sports investor.', [], false],
  ['Vince McMahon', 'Vince McMahon is an American media businessman.', [], false],
  ['Frank Abagnale', 'Frank Abagnale is an American security consultant and impostor.', [], false],
  ['Rosemarie Pence', 'Rosemarie Pence is a British author.', [], false],
  ['Jane Goldman', 'Jane Goldman is an English author and screenwriter.', [], false],
  ['Manti Teʻo', 'Manti Teʻo is an American football linebacker.', [], false],
  ['Roberto Hernández (starting pitcher)', 'Roberto Hernández is a Dominican former professional baseball pitcher.', [], false],
  ['Joe Murray (animator)', 'Joe Murray is an American animator.', [], false],
  ['Matthew Cox', 'Matthew Cox is an American conspiracy theorist.', [], false],
  ['Mike Warnke', 'Mike Warnke is a American Christian evangelist and anti-cult activist.', [], false],
  ['Margaret de Jesús', 'Margaret de Jesús is a Colombian faith healer.', [], false],
  ['Alexis Nikole Nelson', 'Alexis Nikole Nelson is an American forager.', [], false],
  ['Jan Harold Brunvand', 'Jan Harold Brunvand is an American retired folklorist, researcher, writer.', [], false],
  ['Squeaky Fromme', 'Squeaky Fromme is an American would-be assassin of Gerald Ford.', [], false],
  // …and the nouns that only LOOK like occupations inside a thing sentence.
  ['Silly Putty', 'Silly Putty is a type of modeling compound.', [], true],
  ['Lauren Bennett', 'Lauren Bennett was a British girl who died in 2016.', [], true],
  ['Dyatlov Pass incident', 'The Dyatlov Pass incident was an event involving the deaths of nine hikers in 1959.', ['category:massacres in russia'], true],
];

test('gate corpus: living rejected, dead and non-people served (gap F-03)', () => {
  for (const [title, text, categories, expectOk] of GATE_CORPUS) {
    const r = evaluateTopicEligibility({ title, text, categories, strictPersonGate: true });
    assert.equal(r.ok, expectOk, `${title}: expected ok=${expectOk}, got [${r.reasons.join(', ')}]`);
  }
});

test('gate corpus: no reason is reported twice', () => {
  for (const [title, text, categories] of GATE_CORPUS) {
    const r = evaluateTopicEligibility({ title, text, categories, strictPersonGate: true });
    assert.equal(new Set(r.reasons).size, r.reasons.length, `${title} returned duplicate reasons`);
  }
});

test('serving: a living-person pool card is dropped even though it is already stored', () => {
  // The exact leak from the audit: "Maher al-Assad", served from the pool,
  // with no stored category data at all.
  const leaked = poolCard('Maher al-Assad', 'Major General Maher al-Assad is a Syrian war criminal, fugitive.');
  assert.equal(cardSafetyVerdict(leaked).ok, false);

  const historical = poolCard('Gnaeus Marcius Coriolanus', 'Gnaeus Marcius Coriolanus was a Roman patrician and general.');
  assert.equal(cardSafetyVerdict(historical).ok, true);
});

test('serving: an archive row is only servable when it is decked AND safe', () => {
  const base = {
    id: 'x',
    title: 'Bashar al-Assad',
    category: 'BIOGRAPHICAL_INTRIGUE',
    tags: [],
    sourceName: 'Wikipedia',
    sourceLabel: 'Wiki',
    sourceUrl: null,
    disputeLabel: null,
    relatedTopicIds: [],
    extract: 'Bashar al-Assad is a Syrian politician who served as president.',
    publishedAt: 0,
    retiredAt: null,
    qualityScore: 80,
    hasMedia: true,
    factCount: 8,
    categories: ['category:living people'],
    safetyVerified: true,
    safetySignalsVersion: 2,
  } as const;
  const verdict = evaluateArchiveServability(base as never);
  assert.equal(verdict.servable, false);
  assert.equal(verdict.reason, 'safety');
  // Same topic, but the signals predate the hardened gate → unverified.
  assert.equal(
    evaluateArchiveServability({ ...base, safetySignalsVersion: 1 } as never).reason,
    'safety_unverified'
  );

  // No stored deck → never served (F-01: the client backstop would drop it).
  assert.equal(evaluateArchiveServability({ ...base, categories: [], factCount: 0 } as never).reason, 'no_deck');
  assert.equal(evaluateArchiveServability({ ...base, categories: [], factCount: 4 } as never).reason, 'no_deck');
  // A past-tense historical bio with a stored deck IS servable.
  assert.equal(
    evaluateArchiveServability({
      ...base,
      title: 'William Henry Perkin',
      extract: 'William Henry Perkin was an English chemist.',
      categories: [],
      safetyVerified: false,
    } as never).servable,
    true
  );
});

// ---------------------------------------------------------------------------
// 5. Ingest paths: no gate runs without signals any more
// ---------------------------------------------------------------------------

test('live-topic endpoint gate: hydrated signals reject a living person, pass a historical one', async () => {
  stubFetch((u) => {
    if (u.includes('clcategories=Category%3ALiving+people') || u.includes('clcategories=Category%3APossible')) {
      return {
        query: {
          pages: [
            { title: 'Contemporary Figure', categories: [{ title: 'Category:Living people' }] },
            { title: ' Victorian Chemist', categories: [] },
          ],
        },
      };
    }
    if (u.includes('prop=categories')) {
      return categoriesResponse([
        { title: 'Contemporary Figure', categories: ['Living people', '1970 births'] },
        { title: 'Victorian Chemist', categories: ['1838 births', '1907 deaths'] },
      ]);
    }
    if (u.includes('wbgetentities')) return { entities: {} };
    if (u.includes('pageprops')) return { query: { pages: [] } };
    return { query: { pages: [] } };
  });

  const results = await gateLiveTopics([
    { title: 'Contemporary Figure', text: 'A person of note.' },
    { title: 'Victorian Chemist', text: 'A chemist of the nineteenth century.' },
    { title: '', text: 'no title' },
  ]);
  const byTitle = new Map(results.map((r) => [r.title, r]));
  assert.equal(byTitle.get('Contemporary Figure')?.ok, false, 'living person rejected on the client path');
  assert.ok(byTitle.get('Contemporary Figure')?.reasons.length);
  assert.equal(byTitle.get('Victorian Chemist')?.ok, true);
  assert.equal(byTitle.get('')?.ok, false, 'a title-less candidate is rejected, never waved through');
});
