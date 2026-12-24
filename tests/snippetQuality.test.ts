import test, { beforeEach, after } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

import {
  CURRENT_QUALITY_VERSION,
  stripDisambiguator,
  splitSentencesSafe,
  extractParagraphsFromMediaWikiHtml,
  truncateApodExplanation,
  resolveOpenerConservatively,
  hasFiniteVerb,
  evaluateStructuralGate,
  scoreCandidate,
  assignContentLabel,
  selectFactsWithMMR,
  scoreTopicQuality,
  buildIdfMap,
  computeNoveltyVsLead,
  DEFAULT_MIN_FACT_SCORE,
  ScoredCandidate,
} from '../src/utils/snippetPipeline.js';
import {
  rewriteLongSentence,
  splitIntoTargetBoundCards,
  modularizeTopicCards,
} from '../src/utils/sentenceChunk.js';
import { transformCardToTopic } from '../src/services/feedService.js';
import {
  curateArticleWithAi,
  verifyFactGrounding,
  isAiCurationEnabled,
  judgeDeckQualityWithAi,
} from '../server/aiCurator.js';
import {
  setCardsInPoolForTesting,
  runAsyncPoolCleanup,
  getCardsInPool,
} from '../server/contentPool.js';
import { buildPreNarratedCard } from '../server/preNarrated.js';
import {
  recordAnalyticsEvent,
  getFeedbackFeatureLog,
  getFeedbackQualityBreakdown,
} from '../server/analyticsStore.js';
import { RiffleCard } from '../server/types.js';
import {
  loadLabeledSnippets,
  evaluateLabeledDataset,
  fitScoringWeights,
  FIXED_ARTICLE_EVAL_SAMPLES,
  buildBaselineVsV2ArticleDecks,
} from '../server/evalQuality.js';

const origEnvFlag = process.env.ENABLE_AI_SNIPPET_CURATION;
const origEnvKey = process.env.GEMINI_API_KEY;

beforeEach(() => {
  setCardsInPoolForTesting([]);
  process.env.ENABLE_AI_SNIPPET_CURATION = origEnvFlag;
  process.env.GEMINI_API_KEY = origEnvKey;
});

after(() => {
  setCardsInPoolForTesting([]);
  if (origEnvFlag === undefined) delete process.env.ENABLE_AI_SNIPPET_CURATION;
  else process.env.ENABLE_AI_SNIPPET_CURATION = origEnvFlag;
  if (origEnvKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = origEnvKey;
});

// ============================================================================
// 1. Permanent Regression Fixtures (Plan §4)
// ============================================================================

test('Regression 1: Carmen Sandiego "?"-title is never split, disambiguator stripped for title_echo, and never slot-labeled OUTCOME', () => {
  const title = 'Where in the World Is Carmen Sandiego? (game show)';
  assert.equal(stripDisambiguator(title), 'Where in the World Is Carmen Sandiego?');

  const prose =
    'Where in the World Is Carmen Sandiego? was created after a geographic literacy survey alarmed educators. ' +
    'Producers hired a cappella group Rockapella to serve as the show’s live house band and Greek chorus.';

  const sentences = splitSentencesSafe(prose, title);
  assert.equal(sentences.length, 2, 'Title "?" must not split sentence 1 prematurely');
  assert.ok(sentences[0].startsWith('Where in the World Is Carmen Sandiego? was created'));

  // Title echo check strips "(game show)" before comparing
  const echoGate = evaluateStructuralGate(
    'Where in the World Is Carmen Sandiego? is a game show.',
    title
  );
  assert.equal(echoGate.passed, false);
  assert.equal(echoGate.rejectReason, 'title_echo');

  // Even when a legacy card has positional arcStage='outcome', feedService / card labels must use content-derived labels or FACT (never slot-forced OUTCOME)
  const card: RiffleCard = {
    id: 'reg_carmen',
    title,
    mediaType: 'text_dominant',
    sourceUrl: 'https://en.wikipedia.org/wiki/Where_in_the_World_Is_Carmen_Sandiego%3F_(game_show)',
    hookSection: {
      title,
      rawText: 'Where in the World Is Carmen Sandiego? launched in 1991 to teach world geography through mystery.',
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'CULTURAL_LORE',
      parentCategory: 'Category:1990s television',
    },
    facts: [
      {
        id: 'reg_c_1',
        title: 'Origin detail',
        text: 'Producers created the geography show after a 1989 survey showed one in four adults could not find the Pacific Ocean.',
        focusTag: 'ORIGIN',
        arcStage: 'outcome',
      },
      {
        id: 'reg_c_2',
        title: 'Neutral detail',
        text: 'Greg Lee hosted the half-hour afternoon episodes alongside actress Lynne Thigpen as the Chief.',
        arcStage: 'outcome', // legacy positional stage — must NOT force OUTCOME
      },
      {
        id: 'reg_c_3',
        title: 'Fact 3',
        text: 'Contestants solved geographic clues from gumshoes stationed across international landmarks during each round.',
      },
      {
        id: 'reg_c_4',
        title: 'Fact 4',
        text: 'A companion television spin-off titled Where in Time Is Carmen Sandiego? premiered several years later.',
      },
      {
        id: 'reg_c_5',
        title: 'Fact 5',
        text: 'PBS broadcast the educational mystery program daily across more than three hundred public television stations.',
      },
    ],
  };

  const topic = transformCardToTopic(card);
  const statementCards = topic.cards.filter((c) => c.cardType === 'statement');
  assert.equal(statementCards[0].focusTag, 'ORIGIN');
  assert.equal(statementCards[1].focusTag, 'FACT');
  assert.ok(statementCards.every((c) => c.focusTag !== 'PRIMARY RECORD' && c.focusTag !== 'OUTCOME'));
});

test('Regression 2: APOD boilerplate is truncated and rejected, max 1-2 sentences kept, never slot-labeled PRIMARY RECORD', () => {
  const rawApod =
    'Twin jets erupting from newborn stars inside the Carina Nebula carve cavernous dust cliffs spanning more than 7 light-years. ' +
    'Infrared instruments pierce dense clouds to expose protostars hidden deep within the cosmic pillars. ' +
    'A third verbose trailing sentence adds redundant telescopic exposure notes from the observatory team. ' +
    "Tomorrow's picture: meteors through Orion. " +
    'Explore Your Universe: Random APOD Generator.';

  const truncated = truncateApodExplanation(rawApod);
  assert.ok(!truncated.safeText.includes("Tomorrow's picture"), 'APOD boilerplate marker must be truncated');
  assert.ok(!truncated.safeText.includes('Explore Your Universe'));
  assert.equal(truncated.truncatedBoilerplate, true);
  assert.ok(truncated.sentences.length <= 2, 'APOD must keep at most 1-2 explanation sentences');

  const markerGate = evaluateStructuralGate("Tomorrow's picture: meteors through Orion.", 'Carina Nebula');
  assert.equal(markerGate.passed, false);
  assert.equal(markerGate.rejectReason, 'boilerplate');

  // Topic transform defaults unassigned facts to FACT, never PRIMARY RECORD
  const apodCard: RiffleCard = {
    id: 'reg_apod',
    title: 'Carina Nebula',
    mediaType: 'text_dominant',
    sourceUrl: 'https://apod.nasa.gov/apod/astropix.html',
    hookSection: {
      title: 'Carina Nebula',
      rawText: 'Twin jets inside the Carina Nebula sculpt towering light-year dust cliffs in southern skies.',
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      sourceName: 'apod',
    },
    facts: [1, 2, 3, 4, 5].map((n) => ({
      id: `apod_f_${n}`,
      title: `Carina Nebula detail ${n}`,
      text: `Independent verified NASA infrared observation number ${n} revealing embedded newborn stars inside the Carina dust pillars.`,
    })),
  };
  const topic = transformCardToTopic(apodCard);
  const statements = topic.cards.filter((c) => c.cardType === 'statement');
  assert.ok(statements.every((s) => s.focusTag !== 'PRIMARY RECORD'));
});

test('Regression 3: Verbless participial fragment "Not reemerging until fourteenth-century Europe." is rejected and chunker avoids verbless splits', () => {
  const frag = 'Not reemerging until fourteenth-century Europe.';
  assert.equal(hasFiniteVerb(frag), false);
  const gate = evaluateStructuralGate(frag, 'Medieval Chess');
  assert.equal(gate.passed, false);
  assert.equal(gate.rejectReason, 'no_verb');

  const longSentence =
    'Ancient board variants spread slowly along Persian caravan routes before disappearing from northern monastic manuscripts for several centuries, not reemerging until fourteenth-century Europe.';
  const rewritten = rewriteLongSentence(longSentence, 160);
  assert.ok(
    rewritten.every((part) => !/not reemerging until/i.test(part) || hasFiniteVerb(part)),
    'rewriteLongSentence must never emit a verbless participial fragment'
  );

  const chunks = splitIntoTargetBoundCards(longSentence, 120, 180, 'Medieval Chess');
  assert.ok(chunks.every((c) => hasFiniteVerb(c)));

  const modularized = modularizeTopicCards([
    {
      id: 'f1',
      topicId: 't1',
      topicSlug: 'chess',
      topicDisplayName: 'Medieval Chess',
      cardType: 'statement',
      title: 'Chess history',
      focusTag: 'ORIGIN',
      extractText: longSentence,
      sourceUrl: 'https://en.wikipedia.org/wiki/Chess',
      citationsCount: 10,
      historicalRevisions: 100,
      globalDailyReaders: 1000,
      wikipediaClicks: 10,
      citationClicks: 5,
      dwellTimeSeconds: 1.5,
      attentionVelocity: 3.0,
      articleWordCount: 2000,
      internalLinksDegree: 20,
    },
  ]);
  assert.ok(modularized.every((c) => hasFiniteVerb(c.extractText)));
});

// ============================================================================
// 2. Structural Quality Gate Reject Reasons & Conservative Opener
// ============================================================================

test('Structural gate enforces all reject reasons deterministically', () => {
  assert.equal(
    evaluateStructuralGate('For other uses, see Antikythera (disambiguation).', 'Antikythera').rejectReason,
    'boilerplate'
  );
  assert.equal(
    evaluateStructuralGate('Too short sentence here.', 'Apollo 11').rejectReason,
    'too_short'
  );
  assert.equal(
    evaluateStructuralGate('Sutton Hoo is Sutton Hoo site.', 'Sutton Hoo (archaeology)').rejectReason,
    'title_echo'
  );
  assert.equal(
    evaluateStructuralGate('Spices, horses, silk, glassware, ivory, porcelain, and silver ingots.', 'Silk Road').rejectReason,
    'no_verb'
  );
  assert.equal(
    evaluateStructuralGate('Side one track length 3:04 album runtime 47:23 released on Apple Records.', 'Abbey Road').rejectReason,
    'metadata'
  );
  assert.equal(
    evaluateStructuralGate('He built the famous aluminum engine block in just six weeks.', 'Wright Flyer').rejectReason,
    'dangling_pronoun'
  );
  assert.equal(
    evaluateStructuralGate(
      'Archaeologists discovered 30 interlocking bronze gears inside the corroded shipwreck lump in 2005.',
      'Antikythera mechanism'
    ).passed,
    true
  );
});

test('Conservative opener prepends priorSentence when within bounds and drops unresolvable pronouns without guessing', () => {
  const prior = 'Ada Lovelace grew up without knowing her father, the poet Lord Byron.';
  const pronounSentence =
    'Her mother insisted on rigorous mathematics tutoring to suppress poetic tendencies.';

  const resolved = resolveOpenerConservatively(pronounSentence, prior);
  assert.ok(resolved.resolved);
  assert.ok(resolved.resolved!.startsWith('Ada Lovelace grew up'));
  assert.ok(resolved.resolved!.includes('Her mother insisted'));

  // Never invents guessed referent substitution like "Ada Lovelace was..." from "He was..."
  const orphan = resolveOpenerConservatively(
    'He was widely credited with inventing the precision marine chronometer in 1761.',
    undefined
  );
  assert.equal(orphan.resolved, null);
  assert.equal(orphan.rejectReason, 'dangling_pronoun');

  // If prior sentence also starts with unresolved pronoun or combined length overflows, reject cleanly
  const tooLongPrior =
    'A'.repeat(280) + ' this long introductory sentence precedes everything else here in the paragraph.';
  const overflow = resolveOpenerConservatively(pronounSentence, tooLongPrior);
  assert.equal(overflow.resolved, null);
  assert.equal(overflow.rejectReason, 'dangling_pronoun');
});

// ============================================================================
// 3. HTML-Structured Extraction & Non-Prose Filtering (Decision 2)
// ============================================================================

test('HTML extractor pulls <p> from prose sections and skips infobox, tables, lists, captions, navboxes, and excluded sections', () => {
  const html = `
    <div class="hatnote">For other uses, see Voyager.</div>
    <table class="infobox"><tr><td><p>Launched: September 5, 1977 inside infobox table.</p></td></tr></table>
    <p>Voyager 1 is a space probe launched by NASA to explore the outer Solar System.</p>
    <figure><figcaption><p>Artist concept inside figcaption that must be ignored cleanly.</p></figcaption></figure>
    <ul><li><p>List bullet inside ul that should not appear as a narrative paragraph.</p></li></ul>
    <h2><span class="mw-headline" id="Golden_Record">Golden Record</span></h2>
    <p>Engineers etched pulsar timing maps and hydrogen spin-flip diagrams onto gold-plated copper covers intended to last over a billion years. It also carries greetings in fifty-five human languages recorded on analog grooves.</p>
    <h2><span class="mw-headline" id="Track_listing">Track listing</span></h2>
    <p>Track listing paragraph describing runtime 88:12 that must be skipped entirely.</p>
    <h2><span class="mw-headline" id="References">References</span></h2>
    <p>NASA JPL Archive citation retrieved on 2020-04-12 from Archived original.</p>
    <div class="navbox"><p>NASA Solar System Exploration Missions template footer link list.</p></div>
  `;

  const candidates = extractParagraphsFromMediaWikiHtml(html, 'Voyager 1', 'wikipedia_html');
  const joined = candidates.map((c) => c.text).join(' ');

  assert.ok(!joined.includes('infobox table'), 'Infobox must be stripped');
  assert.ok(!joined.includes('figcaption'), 'Figcaption must be stripped');
  assert.ok(!joined.includes('List bullet'), 'List elements must be stripped');
  assert.ok(!joined.includes('Track listing paragraph'), 'Excluded section Track listing must be skipped');
  assert.ok(!joined.includes('NASA JPL Archive citation'), 'Excluded section References must be skipped');
  assert.ok(!joined.includes('template footer'), 'Navbox must be stripped');

  assert.ok(joined.includes('pulsar timing maps'));
  // Pronoun sentence inside the same <p> carries priorSentence context from the same paragraph
  const pronounCand = candidates.find((c) => c.text.startsWith('It also carries greetings'));
  assert.ok(pronounCand?.priorSentence?.includes('pulsar timing maps'));
});

// ============================================================================
// 4. Surprise Scoring, MMR Diversity & Topic Quality Score
// ============================================================================

test('Surprise scoring rewards causal/specific/novel facts and filters dry broadcast/definitional trivia; MMR avoids near-duplicates', () => {
  const lead = 'Where in the World Is Carmen Sandiego? is an American children television game show.';
  const goodFact = scoreCandidate(
    {
      text: 'Producers created the mystery game show after a 1989 National Geographic survey shocked educators by showing one in four American adults could not find the Pacific Ocean.',
      sectionTitle: 'Origin',
      paragraphIndex: 2,
      sourceKind: 'wikipedia_html',
    },
    lead,
    'Where in the World Is Carmen Sandiego? (game show)'
  );
  const dryBroadcast = scoreCandidate(
    {
      text: 'The series aired on PBS from September 30, 1991, through December 22, 1995, running for 5 seasons and 295 episodes.',
      sectionTitle: 'Broadcast',
      paragraphIndex: 3,
      sourceKind: 'wikipedia_html',
    },
    lead,
    'Where in the World Is Carmen Sandiego? (game show)'
  );

  assert.ok(goodFact.score > 3.0, `Expected strong positive score, got ${goodFact.score}`);
  assert.ok(dryBroadcast.score < 0, `Expected negative score for dry broadcast line, got ${dryBroadcast.score}`);

  // MMR drops near-duplicates of already-selected facts
  const nearDup: ScoredCandidate = {
    ...goodFact,
    text: 'Producers created the geography show after a 1989 National Geographic survey revealed one in four American adults could not find the Pacific Ocean on maps.',
    score: goodFact.score - 0.1,
  };
  const distinct = scoreCandidate(
    {
      text: 'Instead of studio applause tracks, a cappella vocalists Rockapella performed live harmonies for every geographic clue segment.',
      sectionTitle: 'Music',
      paragraphIndex: 4,
      sourceKind: 'wikipedia_html',
    },
    lead,
    'Where in the World Is Carmen Sandiego? (game show)'
  );

  const selected = selectFactsWithMMR([goodFact, nearDup, distinct, dryBroadcast], {
    maxFacts: 5,
    leadSummary: lead,
    articleTitle: 'Where in the World Is Carmen Sandiego? (game show)',
  });

  assert.equal(selected.length, 2, 'Should keep 2 distinct high-scoring facts and drop near-dup + dry broadcast');
  assert.equal(assignContentLabel(goodFact.text, 'Origin').label, 'ORIGIN');
});

test('Topic Quality Score skips low-yield game shows and stubs while passing deep featured articles', () => {
  const weak = scoreTopicQuality({
    title: 'Where in the World Is Carmen Sandiego? (game show)',
    lengthBytes: 4500,
    langLinksCount: 2,
    recentPageviews: 150,
  });
  assert.equal(weak.passed, false);

  const stub = scoreTopicQuality({
    title: 'Unknown Obscure Town',
    extract: 'Unknown Obscure Town is a stub about a hamlet.',
    lengthBytes: 1200,
  });
  assert.equal(stub.passed, false);

  const strong = scoreTopicQuality({
    title: 'Antikythera mechanism',
    isFeatured: true,
    lengthBytes: 58000,
    langLinksCount: 64,
    recentPageviews: 45000,
    sectionTitles: ['Discovery', 'Mechanism', 'Controversy'],
  });
  assert.equal(strong.passed, true);
  assert.ok(strong.score >= 70);
});

// ============================================================================
// 5. Server AI Curator Grounding & Fallbacks (Decision 8)
// ============================================================================

test('AI curator enforces strict grounding (unsourced numbers/entities/overlap) and safely falls back on errors, 429s, skip, or missing config', async () => {
  // Missing flag / key -> disabled cleanly
  delete process.env.GEMINI_API_KEY;
  process.env.ENABLE_AI_SNIPPET_CURATION = 'false';
  assert.equal(isAiCurationEnabled(), false);

  const source =
    'X-ray tomography in 2005 revealed 30 meshing bronze gears inside the corroded lump found off Antikythera.';
  assert.equal(
    verifyFactGrounding(source, source, 'Antikythera mechanism').grounded,
    true
  );

  // Paraphrased rewrite -> rejected under ADR-0022 verbatim rule
  const paraphrase = verifyFactGrounding(
    'CT imaging in 2005 uncovered 30 interlocking bronze gears inside the corroded Antikythera fragment.',
    source,
    'Antikythera mechanism'
  );
  assert.equal(paraphrase.grounded, false);
  assert.equal(paraphrase.reason, 'non_verbatim');

  // Hallucinated number (35 instead of 30) -> rejected
  const badNum = verifyFactGrounding(
    'X-ray tomography in 2005 revealed 35 meshing bronze gears inside the corroded lump found off Antikythera.',
    source,
    'Antikythera mechanism'
  );
  assert.equal(badNum.grounded, false);
  assert.equal(badNum.reason, 'non_verbatim');

  // Hallucinated entity (Archimedes not in source) -> rejected
  const badEnt = verifyFactGrounding(
    'X-ray tomography in 2005 showed Archimedes built 30 meshing bronze gears inside the corroded lump found off Antikythera.',
    source,
    'Antikythera mechanism'
  );
  assert.equal(badEnt.grounded, false);
  assert.equal(badEnt.reason, 'non_verbatim');

  // Pronoun-free mid-scene context jump (Fountain of Youth screenshot) -> rejected
  const utnRewrite =
    'Utnapishtim could only reveal the secret of a plant called The-Old-Man-Will-Be-Made-Young, which grows beneath the sea and supposedly restores youth.';
  const badContext = verifyFactGrounding(utnRewrite, utnRewrite, 'Fountain of Youth');
  assert.equal(badContext.grounded, false);
  assert.ok(
    badContext.reason?.startsWith('missing_context_jump'),
    `expected missing_context_jump, got ${badContext.reason}`
  );
  // Same passage preceded by a name-free clause still fails
  const leadUtn = `According to legend, ${utnRewrite}`;
  const badLeadClause = verifyFactGrounding(leadUtn, leadUtn, 'Fountain of Youth');
  assert.equal(badLeadClause.grounded, false);
  assert.ok(badLeadClause.reason?.startsWith('missing_context_jump'));
  // Standalone structural gate also rejects bare mid-scene jump
  assert.equal(evaluateStructuralGate(utnRewrite, 'Fountain of Youth').passed, false);
  // Including the Gilgamesh framing sentence clears the check
  assert.equal(
    evaluateStructuralGate(
      `In the Epic of Gilgamesh, Gilgamesh seeks immortality after the death of Enkidu. ${utnRewrite}`,
      'Fountain of Youth'
    ).passed,
    true
  );

  // Build 6 shortlisted candidates
  const candidates: ScoredCandidate[] = [
    'X-ray tomography in 2005 revealed 30 meshing bronze gears inside the corroded lump discovered off Antikythera.',
    'Divers recovered the ancient bronze shipwreck fragments at 45 meters depth during spring sponge diving in 1900.',
    'Differential pin-and-slot gear trains modeled the Moon irregular elliptical orbital speed centuries before Kepler.',
    'Inscriptions on the inner calendar dial tracked the four-year cycle of the ancient Olympic Games accurately.',
    'Corrosion split the original wooden case into 82 surviving fragments currently housed in Athens museum vaults.',
    'Modern planetarium builders constructed working brass replicas proving the geared eclipse predictor functioned smoothly.',
  ].map((text) =>
    scoreCandidate(
      { text, sectionTitle: 'Discovery', paragraphIndex: 1, sourceKind: 'wikipedia_html' },
      'Lead summary',
      'Antikythera mechanism'
    )
  );

  // Disabled env -> fallback without calling adapter
  const disabledRes = await curateArticleWithAi({
    articleTitle: 'Antikythera mechanism',
    leadSummary: 'Ancient analog computer.',
    candidates,
  });
  assert.equal(disabledRes.usedLlm, false);

  // 429 is terminal: no retry budget burned, cooldown opens (quotaCooldownMs: 0
  // keeps this from leaking a live cooldown into the tests below).
  let attempts429 = 0;
  const res429 = await curateArticleWithAi(
    { articleTitle: 'Antikythera mechanism', leadSummary: 'Ancient analog computer.', candidates },
    {
      forceEnable: true,
      maxRetries: 1,
      baseBackoffMs: 5,
      quotaCooldownMs: 0,
      adapter: {
        async generateJson() {
          attempts429 += 1;
          const err = new Error('429 Resource Exhausted') as Error & { status: number };
          err.status = 429;
          throw err;
        },
      },
    }
  );
  assert.equal(attempts429, 1);
  assert.equal(res429.usedLlm, false);
  assert.ok(res429.fallbackReason?.startsWith('llm_error'));

  // skip: true -> surfaces skippedByLlm
  const skipRes = await curateArticleWithAi(
    { articleTitle: 'Antikythera mechanism', leadSummary: 'Ancient analog computer.', candidates },
    {
      forceEnable: true,
      adapter: {
        async generateJson() {
          return JSON.stringify({ skip: true, skipReason: 'mostly_broadcast_trivia', facts: [] });
        },
      },
    }
  );
  assert.equal(skipRes.skippedByLlm, true);
  assert.equal(skipRes.usedLlm, false);

  // Ungrounded LLM outputs -> rejected -> fewer than 5 grounded -> falls back cleanly
  const ungroundedRes = await curateArticleWithAi(
    { articleTitle: 'Antikythera mechanism', leadSummary: 'Ancient analog computer.', candidates },
    {
      forceEnable: true,
      adapter: {
        async generateJson() {
          return JSON.stringify({
            skip: false,
            facts: [
              {
                sourceCandidateIndex: 0,
                label: 'DISCOVERY',
                text: 'X-ray tomography in 2005 revealed 99 bronze gears built by Leonardo.',
              },
            ],
          });
        },
      },
    }
  );
  assert.equal(ungroundedRes.usedLlm, false);
  assert.ok(ungroundedRes.rejectedByGrounding.length >= 1);
  assert.ok(ungroundedRes.fallbackReason?.startsWith('insufficient_grounded_facts'));
});

// ============================================================================
// 6. Versioned Asynchronous Pool Cleanup (Decision 11)
// ============================================================================

test('runAsyncPoolCleanup skips up-to-date topics, prunes bad facts, and drops topics below 5 facts', async () => {
  const upToDateCard: RiffleCard = {
    id: 'v2_card',
    title: 'Voynich manuscript',
    mediaType: 'text_dominant',
    sourceUrl: 'https://en.wikipedia.org/wiki/Voynich_manuscript',
    qualityVersion: CURRENT_QUALITY_VERSION,
    hookSection: {
      title: 'Voynich manuscript',
      rawText: 'The Voynich manuscript is a fifteenth-century illustrated codex written in an unknown script.',
    },
    metadata: { curationType: 'automatic', slotIndex: 0 },
    facts: [1, 2, 3, 4, 5].map((n) => ({
      id: `v2_f_${n}`,
      title: `Detail ${n}`,
      text: `Independent radiocarbon test number ${n} established early fifteenth-century vellum origins in northern Italy.`,
      focusTag: 'DISCOVERY',
    })),
  };

  // Legacy topic that starts with 6 facts, 2 of which are bad -> drops below 5 -> topic dropped
  const legacyDoomedCard: RiffleCard = {
    id: 'v1_doomed',
    title: 'Meteor Shower over Orion',
    mediaType: 'text_dominant',
    sourceUrl: 'https://apod.nasa.gov/apod/astropix.html',
    hookSection: {
      title: 'Meteor Shower over Orion',
      rawText: 'Composite long-exposure photography reveals Perseid meteor trails crossing Orion above mountain ridges.',
    },
    metadata: { curationType: 'automatic', slotIndex: 0, sourceName: 'apod' },
    facts: [
      { id: 'd1', title: 'F1', text: 'Bright Perseid dust grains vaporized rapidly upon hitting Earth upper atmosphere at night.' },
      { id: 'd2', title: 'F2', text: 'Long exposures aligned dozens of frames collected across six dark hours above alpine peaks.' },
      { id: 'd3', title: 'F3', text: 'Green oxygen emission glows briefly along ionized meteor wakes trailing toward Taurus.' },
      { id: 'd4', title: 'F4', text: 'Not reemerging until fourteenth-century Europe.' }, // no_verb -> pruned
      { id: 'd5', title: 'F5', text: "Tomorrow's picture: meteors through Orion." }, // boilerplate -> pruned
      { id: 'd6', title: 'F6', text: 'Too short.' }, // too_short -> pruned
    ],
  };

  // Legacy topic with 6 facts where 1 bad fact is pruned and 5 remain -> upgraded to v2
  const legacyRecoverableCard: RiffleCard = {
    id: 'v1_recoverable',
    title: 'Sutton Hoo',
    mediaType: 'text_dominant',
    sourceUrl: 'https://en.wikipedia.org/wiki/Sutton_Hoo',
    hookSection: {
      title: 'Sutton Hoo',
      rawText: 'Sutton Hoo holds two early medieval Anglo-Saxon burial cemeteries uncovered in Suffolk.',
    },
    metadata: { curationType: 'automatic', slotIndex: 0 },
    facts: [
      { id: 'r1', title: 'F1', text: 'Acidic Suffolk soil dissolved wooden ship planks while leaving iron rivets intact in place.' },
      { id: 'r2', title: 'F2', text: 'Archaeologists uncovered Byzantine silver bowls beside ornate garnet gold shoulder clasps.' },
      { id: 'r3', title: 'F3', text: 'Edith Pretty commissioned amateur archaeologist Basil Brown to excavate the grassy mounds.' },
      { id: 'r4', title: 'F4', text: 'Excavators raced against approaching wartime blackouts during the summer of 1939.' },
      { id: 'r5', title: 'F5', text: 'Iron crest fragments were painstakingly reassembled into the famous masked ceremonial helmet.' },
      { id: 'r6', title: 'F6', text: 'Not reemerging until fourteenth-century Europe.' }, // pruned
    ],
  };

  setCardsInPoolForTesting([upToDateCard, legacyDoomedCard, legacyRecoverableCard]);
  const stats = await runAsyncPoolCleanup({ persist: false });

  assert.equal(stats.skippedUpToDate, 1);
  assert.equal(stats.inspected, 2);
  assert.equal(stats.droppedTopics, 1);
  assert.equal(stats.upgraded, 1);
  assert.equal(stats.prunedFacts, 4);
  assert.equal(stats.rejectCounts.no_verb, 2);
  assert.equal(stats.rejectCounts.boilerplate, 1);
  assert.equal(stats.rejectCounts.too_short, 1);

  const pool = getCardsInPool();
  assert.equal(pool.length, 2);
  const upgraded = pool.find((c) => c.id === 'v1_recoverable');
  assert.equal(upgraded?.qualityVersion, CURRENT_QUALITY_VERSION);
  assert.equal(upgraded?.facts.length, 5);
  assert.ok(upgraded?.facts.every((f) => f.focusTag && f.focusTag !== 'PRIMARY RECORD'));
});

// ============================================================================
// 7. Offline Evaluation Dataset & precision@k (Decision 10)
// ============================================================================

/**
 * The labeled corpus is an eval *fixture*, so it lives with the tests.
 *
 * It used to be read from `data/eval/`, which `2dfeb73` ("Untrack runtime data/ and logs/") turned
 * into gitignored environment-specific state. The dataset was never regenerated, so this test was
 * green on any machine that had ever run the app and died `ENOENT` on a fresh clone — which is what
 * CI saw. A test cannot depend on a file the repository does not carry.
 */
const LABELED_CORPUS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/labeledSnippets.json'
);

test('precision@k evaluation runs on ~200-item labeled dataset and outperforms naive baseline', () => {
  const dataset = loadLabeledSnippets(LABELED_CORPUS);
  assert.ok(dataset.length >= 180, `Expected ~200 labeled snippets, found ${dataset.length}`);

  const summary = evaluateLabeledDataset(dataset);
  assert.ok(summary.gateRejectPrecisionOnBad >= 0.9, 'Rejected snippets should almost exclusively be bad');
  assert.equal(summary.gateFalsePositiveInteresting, 0, 'Gate should not reject valid interesting snippets');
  assert.ok(
    summary.precisionAtK[10].strictInteresting >= 0.85,
    `Expected P@10 >= 0.85, got ${summary.precisionAtK[10].strictInteresting}`
  );
  assert.ok(
    summary.precisionAtK[20].strictInteresting >= 0.85,
    `Expected P@20 >= 0.85, got ${summary.precisionAtK[20].strictInteresting}`
  );
  assert.ok(
    summary.precisionAtK[20].strictInteresting > summary.baselinePrecisionAtK[20].strictInteresting
  );

  const fitted = fitScoringWeights(dataset);
  assert.ok(fitted.after.precisionAtK[20].strictInteresting >= fitted.before.precisionAtK[20].strictInteresting);
});

// ============================================================================
// 8. Structural Gate Edge Cases, TF-IDF Novelty, Analytics, Judge & APOD/DYK
// ============================================================================

test('Structural gate catches all edge cases across all 7 reject reasons', () => {
  assert.equal(
    evaluateStructuralGate('Astrophysics Browse: explore thousands of cosmic images.', 'Carina Nebula').rejectReason,
    'boilerplate'
  );
  assert.equal(
    evaluateStructuralGate('Too short.', 'Apollo 11').rejectReason,
    'too_short'
  );
  assert.equal(
    evaluateStructuralGate(`${'Bronze astronomical gearwork discoveries '.repeat(13)}ended.`, 'Antikythera').rejectReason,
    'too_long'
  );
  assert.equal(
    evaluateStructuralGate('The Magic School Bus is a television series.', 'The Magic School Bus').rejectReason,
    'title_echo'
  );
  assert.equal(
    evaluateStructuralGate(
      "Where in the World Is Carmen Sandiego? is an American children's television game show.",
      'Where in the World Is Carmen Sandiego? (game show)'
    ).rejectReason,
    'title_echo'
  );
  assert.equal(
    evaluateStructuralGate(
      'Each warrior sporting distinct facial features, armor plates, and topknots.',
      'Terracotta Army'
    ).rejectReason,
    'no_verb'
  );
  assert.equal(
    evaluateStructuralGate('Hut 8 | Bombe machine | Enigma cipher | Bletchley Park', 'Bletchley Park').rejectReason,
    'metadata'
  );
  assert.equal(
    evaluateStructuralGate('However, later researchers questioned the earlier date estimates.', 'Sutton Hoo').rejectReason,
    'dangling_pronoun'
  );
});

test('TF-IDF novelty scoring downweights lead restatements and rewards rare-term novel discoveries', () => {
  const title = 'Antikythera mechanism';
  const lead = 'The Antikythera mechanism is an ancient Greek bronze astronomical calculator recovered from a shipwreck.';
  const sharedDoc = 'Ancient Greek bronze ships carried astronomical cargo across Mediterranean trade routes.';
  const rareDoc = 'X-ray tomography in 2005 revealed 30 interlocking bronze gears capable of predicting solar eclipses.';

  const idfMap = buildIdfMap([lead, sharedDoc, rareDoc], title);
  const noveltyShared = computeNoveltyVsLead(sharedDoc, lead, title, idfMap);
  const noveltyRare = computeNoveltyVsLead(rareDoc, lead, title, idfMap);

  assert.ok(
    noveltyRare > noveltyShared,
    `Expected rare-term candidate novelty (${noveltyRare}) > shared-term (${noveltyShared})`
  );
});

test('analyticsStore logs quality features with thumbs up/down and attaches dislike reasons', () => {
  const beforeLen = getFeedbackFeatureLog().length;

  recordAnalyticsEvent({
    deviceId: 'test_device_v2',
    cardId: 'card_antikythera_1',
    topicId: 'topic_antikythera',
    eventType: 'MORE_LIKE_THIS',
    metadata: {
      score: 6.4,
      focusTag: 'DISCOVERY',
      labelSource: 'content',
      sourceLabel: 'Wiki',
      pool: 'explore',
      qualityVersion: CURRENT_QUALITY_VERSION,
      cardType: 'statement',
    },
  });

  recordAnalyticsEvent({
    deviceId: 'test_device_v2',
    cardId: 'card_weak_2',
    topicId: 'topic_weak',
    eventType: 'LESS_LIKE_THIS',
    metadata: {
      score: 1.3,
      focusTag: 'FACT',
      labelSource: 'default',
      sourceLabel: 'NASA',
      pool: 'explore',
      qualityVersion: 1,
      cardType: 'statement',
    },
  });

  recordAnalyticsEvent({
    deviceId: 'test_device_v2',
    cardId: 'card_weak_2',
    topicId: 'topic_weak',
    eventType: 'DISLIKE_REASON',
    metadata: { reason: 'low_quality' },
  });

  const log = getFeedbackFeatureLog();
  assert.equal(log.length, beforeLen + 2);
  const lastDown = log[log.length - 1];
  assert.equal(lastDown.vote, 'down');
  assert.equal(lastDown.score, 1.3);
  assert.equal(lastDown.labelSource, 'default');
  assert.equal(lastDown.sourceLabel, 'NASA');
  assert.equal(lastDown.qualityVersion, 1);
  assert.equal(lastDown.dislikeReason, 'low_quality');

  const breakdown = getFeedbackQualityBreakdown();
  assert.ok(breakdown.totalVotes >= 2);
  assert.ok(breakdown.byQualityVersion[`v${CURRENT_QUALITY_VERSION}`].up >= 1);
  assert.ok(breakdown.byQualityVersion['v1'].down >= 1);
  assert.ok(breakdown.byLabel['DISCOVERY'].up >= 1);
});

test('Fixed multi-article baseline vs v2 decks filter noise and support judgeDeckQualityWithAi', async () => {
  const sample = FIXED_ARTICLE_EVAL_SAMPLES[0];
  const comp = buildBaselineVsV2ArticleDecks(sample);

  assert.ok(comp.v2Facts.length >= 4, 'v2 pipeline should extract high-signal prose facts');
  assert.ok(comp.v2Facts.every((f) => !/ISBN|Weight:|Archived from|Not reemerging/i.test(f)));

  const verdict = await judgeDeckQualityWithAi(
    comp.title,
    comp.v2Facts,
    comp.baselineFacts,
    {
      async generateJson() {
        return JSON.stringify({
          winner: 'A',
          reasoning: 'Deck A excludes infobox metadata and verbless fragments while highlighting concrete discoveries.',
        });
      },
    }
  );
  assert.equal(verdict?.winner, 'A');
  assert.ok(verdict?.reasoning.includes('Deck A'));
});

test('buildPreNarratedCard enforces APOD boilerplate truncation, DEFAULT_MIN_FACT_SCORE, and 5-fact floor', () => {
  // APOD truncated to 1-2 sentences cannot reach the 5-fact floor -> rejected rather than padded
  const apodRejected = buildPreNarratedCard({
    id: 'apod-test-1',
    title: 'Carina Nebula',
    sourceUrl: 'https://apod.nasa.gov/apod/ap261110.html',
    narrative:
      'Explanation: Twin jets erupting from newborn stars inside the Carina Nebula carve cavernous dust cliffs spanning more than 7 light-years. ' +
      'Infrared instruments pierce dense clouds to expose protostars hidden deep within the cosmic pillars. ' +
      "Tomorrow's picture: meteors through Orion.",
    group: 'SCIENTIFIC_PHENOMENON',
    mediaUrl: 'https://science.nasa.gov/wp-content/uploads/2026/11/carina.jpg',
    mediaWidth: 1600,
    mediaHeight: 900,
    mediaSource: 'NASA APOD',
    attribution: 'NASA APOD (Public Domain)',
    sourceName: 'apod',
    sourceLabel: 'NASA APOD',
  });
  assert.equal(apodRejected, null);

  // Wikipedia DYK with >= 5 rich HTML candidates passes gate + DEFAULT_MIN_FACT_SCORE + 5-fact floor
  const dykCard = buildPreNarratedCard({
    id: 'wiki-dyk-test-1',
    title: 'Sutton Hoo',
    sourceUrl: 'https://en.wikipedia.org/wiki/Sutton_Hoo',
    narrative:
      'Sutton Hoo is the site of two early medieval cemeteries near Woodbridge in Suffolk excavated in 1939. ' +
      'Excavators uncovered an undisturbed seventh-century Anglo-Saxon ship burial filled with gold and Byzantine silver.',
    hookOverride:
      'Did you know — that Edith Pretty hired amateur excavator Basil Brown in 1939 to uncover an intact Anglo-Saxon ship burial?',
    group: 'HISTORICAL_MYSTERY',
    mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/test_sutton_hoo.jpg',
    mediaWidth: 1200,
    mediaHeight: 900,
    mediaSource: 'Wikipedia',
    attribution: 'Wikipedia (Did you know)',
    sourceName: 'wiki-dyk',
    sourceLabel: 'Wikipedia DYK',
    extraCandidates: [
      {
        text: 'Acidic Suffolk soil dissolved the oak ship hull planks completely, yet left hundreds of iron rivets aligned in a ghostly vessel imprint.',
        sectionTitle: 'Discovery',
        paragraphIndex: 1,
        sourceKind: 'dyk',
      },
      {
        text: 'Because museum curators feared imminent German air raids in 1939, workers packed the newly excavated gold treasures into London Underground tunnels.',
        sectionTitle: 'Legacy',
        paragraphIndex: 2,
        sourceKind: 'dyk',
      },
      {
        text: 'Among the grave goods, archaeologists recovered forty Byzantine silver spoons alongside ornate cloisonne garnet shoulder clasps.',
        sectionTitle: 'Findings',
        paragraphIndex: 3,
        sourceKind: 'dyk',
      },
      {
        text: 'Chemical testing of bitter pine tar sealed inside a bronze vessel revealed unexpected Mediterranean trade connections reaching Britain.',
        sectionTitle: 'Analysis',
        paragraphIndex: 4,
        sourceKind: 'dyk',
      },
      {
        text: 'Although nineteenth-century antiquarians looted neighboring mounds, the largest burial chamber survived untouched beneath a hidden hollow.',
        sectionTitle: 'Mystery',
        paragraphIndex: 5,
        sourceKind: 'dyk',
      },
    ],
  });

  assert.ok(dykCard, 'DYK card with 5+ gated high-surprise facts must pass');
  assert.equal(dykCard!.qualityVersion, CURRENT_QUALITY_VERSION);
  assert.ok(dykCard!.facts.length >= 5);
  assert.ok(dykCard!.facts.every((f) => (f.score ?? 0) >= DEFAULT_MIN_FACT_SCORE));
});

