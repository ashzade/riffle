import test from 'node:test';
import assert from 'node:assert/strict';
import {
  curateArticleWithAi,
  validateArcOrder,
  validateHookCandidate,
  validateNarrativeContext,
  isVerbatimMatch,
  isAiCurationInCooldown,
  _setAiCurationCooldownUntilMs,
  CURATION_RESPONSE_SCHEMA,
  type AiGenerateAdapter,
  type ScoredCandidate,
} from '../server/aiCurator.js';
import { buildActAwareShortlist, AI_CURATION_MAX_SHORTLIST } from '../src/utils/snippetPipeline.js';
import { validateLlmFacts } from '../server/contentPool.js';
import { MAX_FACTS } from '../server/textUtils.js';

const FEATURES: ScoredCandidate['features'] = {
  meaningfulSpecific: 1, causalContrast: 0, anomalyDiscovery: 1, hookSection: 1,
  curatedSource: 0, noveltyVsLead: 0.5, definitionalOpener: 0, dateOnlyOrBirthDeath: 0,
  broadcastProduction: 0, leadRestatement: 0, nameListPenalty: 0, dryKeywordDampener: 0,
};

const TEXTS = [
  'The lighthouse was built in 1950 on the rocky coast of the northern harbor.',
  'The harbor town grew around the lighthouse in 1960 with a small fishing fleet.',
  'The lighthouse keeper discovered a strange signal in 1969 during a storm.',
  'Rescuers reached the lighthouse in 1970 and found the signal source at last.',
  'The signal became a famous maritime mystery in 1980 and was written into textbooks.',
  'Today the lighthouse still guides ships and preserves the story in 1990 tours.',
];
const CANDIDATES: ScoredCandidate[] = TEXTS.map((text, i) => ({
  text, score: 5 + i, label: 'FACT', labelSource: 'default',
  sectionTitle: 'History', sourceKind: 'wikipedia_html', features: FEATURES, sourceOrder: i,
}));
const INPUT = { articleTitle: 'Test Lighthouse', leadSummary: 'A remote beacon built above northern cliffs.', candidates: CANDIDATES };

function payload(stages: unknown[], includeHook = false) {
  return JSON.stringify({
    skip: false,
    ...(includeHook ? { hook: { sourceCandidateIndex: 0 } } : {}),
    facts: TEXTS.map((_text, i) => ({
      sourceCandidateIndex: i, label: 'FACT', arcStage: stages[i],
    })),
  });
}
const VALID = ['background', 'background', 'event', 'event', 'outcome', 'outcome'];
const INVALID = ['outcome', 'background', 'event', 'event', 'outcome', 'outcome'];

function sequenceAdapter(responses: string[], calls: { n: number; prompts: string[]; schemas: unknown[] }): AiGenerateAdapter {
  return {
    async generateJson(args) {
      calls.n += 1;
      calls.prompts.push(args.prompt);
      calls.schemas.push(args.responseSchema);
      return responses[Math.min(calls.n - 1, responses.length - 1)];
    },
  };
}
async function run(responses: string[], input = INPUT) {
  const calls = { n: 0, prompts: [] as string[], schemas: [] as unknown[] };
  const res = await curateArticleWithAi(input, {
    forceEnable: true, maxRetries: 0, quotaCooldownMs: 0, adapter: sequenceAdapter(responses, calls),
  });
  return { res, calls };
}

test('validateArcOrder accepts a valid complete 3-act arc', () => {
  assert.equal(validateArcOrder(TEXTS.map((text, i) => ({ text, arcStage: VALID[i] }))), null);
});

test('validateArcOrder rejects outcome before event (rank decrease)', () => {
  assert.match(validateArcOrder([{ text: 'x', arcStage: 'background' }, { text: 'y', arcStage: 'outcome' }, { text: 'z', arcStage: 'event' }])!, /decreases/);
});

test('validateArcOrder requires all three acts (background, event, outcome)', () => {
  assert.match(validateArcOrder([{ text: 'x', arcStage: 'event' }, { text: 'y', arcStage: 'outcome' }])!, /Act I/);
  assert.match(validateArcOrder([{ text: 'x', arcStage: 'background' }, { text: 'y', arcStage: 'outcome' }])!, /Act II/);
  assert.match(validateArcOrder([{ text: 'x', arcStage: 'background' }, { text: 'y', arcStage: 'event' }])!, /Act III/);
});

test('validateArcOrder rejects first fact outcome', () => {
  assert.match(validateArcOrder([{ text: 'x', arcStage: 'outcome' }, { text: 'y', arcStage: 'event' }])!, /first fact/);
});

test('validateArcOrder rejects explicit year regression (including BCE/CE)', () => {
  assert.match(validateArcOrder([
    { text: 'The shrine opened in 100 BCE near the river.', arcStage: 'background' },
    { text: 'It happened in 1969 during the crisis.', arcStage: 'event' },
    { text: 'It followed in 1955 with a letter.', arcStage: 'event' },
    { text: 'It ended in 1990 with a monument.', arcStage: 'outcome' },
  ])!, /year/);
  assert.match(validateArcOrder([
    { text: 'Foundations were cut in 10 CE along the cliff.', arcStage: 'background' },
    { text: 'A temple fell in 44 BC during the war.', arcStage: 'event' },
    { text: 'Scholars excavated the ruins in 1920.', arcStage: 'outcome' },
  ])!, /year/);
});

test('validateArcOrder allows undated facts interleaved between dated facts', () => {
  assert.equal(validateArcOrder([
    { text: 'The village began on a quiet riverbank.', arcStage: 'background' },
    { text: 'It happened in 1969 during the crisis.', arcStage: 'event' },
    { text: 'Word spread through the valley slowly.', arcStage: 'event' },
    { text: 'It followed in 1975 with a celebration.', arcStage: 'outcome' },
  ]), null);
});

test('validateArcOrder rejects missing and invalid arcStage', () => {
  assert.match(validateArcOrder([{ text: 'x' }])!, /missing or invalid/);
  assert.match(validateArcOrder([{ text: 'x', arcStage: 'climax' }])!, /missing or invalid/);
});

test('schema is index-only (no text field) with optional hook and required 3-act arcStage', () => {
  const props = (CURATION_RESPONSE_SCHEMA as { properties: Record<string, Record<string, unknown>> }).properties;
  assert.ok(props.hook, 'schema exposes optional hook selection');
  const items = props.facts.items as { properties: Record<string, { enum?: string[] }>; required: string[] };
  assert.equal(items.properties.text, undefined, 'LLM must never return rewritten text');
  assert.deepEqual(items.properties.arcStage.enum, ['background', 'event', 'outcome']);
  assert.ok(items.required.includes('arcStage'));
  assert.ok(!items.required.includes('text'));
});

test('invalid then valid arc retries exactly once with violation details and publishes verbatim text', async () => {
  const { res, calls } = await run([payload(INVALID), payload(VALID)]);
  assert.equal(res.usedLlm, true);
  assert.equal(calls.n, 2);
  assert.match(calls.prompts[1], /first fact must not be outcome/);
  assert.equal(res.facts.length, 6);
  assert.equal(res.facts[0].arcStage, 'background');
  assert.deepEqual(res.facts.map((f) => f.text), TEXTS);
});

test('both attempts invalid falls back with arc_order_invalid and no throw', async () => {
  const { res, calls } = await run([payload(INVALID), payload(INVALID)]);
  assert.equal(res.usedLlm, false);
  assert.equal(res.skippedByLlm, false);
  assert.equal(res.fallbackReason, 'arc_order_invalid');
  assert.deepEqual(res.facts, []);
  assert.equal(calls.n, 2);
});

test('curated hook is hydrated verbatim and rejected if reused in facts', async () => {
  const hookCandidates: ScoredCandidate[] = [
    'Greyrock stood above the northern harbor as a famous beacon for daring sailors since 1900.',
    'Merchants funded the stone tower in 1910 to protect timber shipments along rocky cliffs.',
    'Builders installed rotating Fresnel lenses in 1925 that swept beams across foggy channels.',
    'During a fierce gale in 1969, keeper Elena noticed a blinking green flare beneath the cliff.',
    'Coast Guard boats searched the cove in 1970 without finding any wrecked vessel or radio.',
    'Divers recovered a sunken brass lantern in 1975 that had trapped glowing algae inside.',
    'Maritime museums later displayed that recovered lantern in 1995 to explain the harbor myth.',
  ].map((text, i) => ({
    text, score: 10 + i, label: 'FACT', labelSource: 'default',
    sectionTitle: i === 0 ? 'Lead' : 'History', sourceKind: 'wikipedia_html', features: FEATURES, sourceOrder: i,
  }));

  const ok = await run([JSON.stringify({
    skip: false,
    hook: { sourceCandidateIndex: 0 },
    facts: [
      { sourceCandidateIndex: 1, label: 'ORIGIN', arcStage: 'background' },
      { sourceCandidateIndex: 2, label: 'MECHANISM', arcStage: 'background' },
      { sourceCandidateIndex: 3, label: 'MYSTERY', arcStage: 'event' },
      { sourceCandidateIndex: 4, label: 'ANOMALY', arcStage: 'event' },
      { sourceCandidateIndex: 5, label: 'DISCOVERY', arcStage: 'outcome' },
      { sourceCandidateIndex: 6, label: 'LEGACY', arcStage: 'outcome' },
    ],
  })], { articleTitle: 'Greyrock', leadSummary: 'A plain lead.', candidates: hookCandidates });

  assert.equal(ok.res.usedLlm, true);
  assert.equal(ok.res.hookCandidateIndex, 0);
  assert.equal(ok.res.hookText, hookCandidates[0].text);
  assert.equal(ok.res.facts.length, 6);

  const dupHook = await run([JSON.stringify({
    skip: false,
    hook: { sourceCandidateIndex: 0 },
    facts: [
      { sourceCandidateIndex: 0, label: 'ORIGIN', arcStage: 'background' },
      { sourceCandidateIndex: 1, label: 'ORIGIN', arcStage: 'background' },
      { sourceCandidateIndex: 2, label: 'MECHANISM', arcStage: 'event' },
      { sourceCandidateIndex: 3, label: 'MYSTERY', arcStage: 'event' },
      { sourceCandidateIndex: 5, label: 'DISCOVERY', arcStage: 'outcome' },
    ],
  })], { articleTitle: 'Greyrock', leadSummary: 'A plain lead.', candidates: hookCandidates });
  assert.equal(dupHook.res.usedLlm, false);
  assert.equal(dupHook.res.fallbackReason, 'insufficient_grounded_facts:4');
  assert.ok(dupHook.res.rejectedByGrounding.some((r) => r.reason === 'duplicate_source_index:0'));
});

test('non-verbatim text echoed by an adapter is rejected rather than accepted', async () => {
  const { res } = await run([JSON.stringify({
    skip: false,
    facts: TEXTS.map((text, i) => ({
      sourceCandidateIndex: i,
      text: i === 2 ? 'Rewritten sentence that is NOT verbatim from Wikipedia.' : text,
      label: 'FACT',
      arcStage: VALID[i],
    })),
  })]);
  assert.equal(res.usedLlm, false);
  assert.ok(res.rejectedByGrounding.some((r) => r.reason === 'non_verbatim'));
  assert.equal(isVerbatimMatch('Hello   world.', 'Hello world.'), true);
  assert.equal(isVerbatimMatch('Hello planet.', 'Hello world.'), false);
});

test('variable 3-act decks up to MAX_FACTS (15) pass and 16+ fail deck_cap_exceeded', async () => {
  assert.equal(MAX_FACTS, 15);
  const many: ScoredCandidate[] = Array.from({ length: 16 }, (_, i) => ({
    text: `Archival entry number ${i + 1} recorded a verifiable milestone in ${1900 + i} for the harbor beacon.`,
    score: 5 + i, label: 'FACT', labelSource: 'default',
    sectionTitle: i < 3 ? 'Origin' : i < 11 ? 'History' : 'Legacy',
    sourceKind: 'wikipedia_html', features: FEATURES, sourceOrder: i,
  }));
  const input16 = { articleTitle: 'Beacon Archive', leadSummary: 'Chronicle of a coastal signal tower.', candidates: many };

  const fifteen = await run([JSON.stringify({
    skip: false,
    facts: many.slice(0, 15).map((_, i) => ({
      sourceCandidateIndex: i,
      label: 'FACT',
      arcStage: i < 2 ? 'background' : i < 10 ? 'event' : 'outcome',
    })),
  })], input16);
  assert.equal(fifteen.res.usedLlm, true);
  assert.equal(fifteen.res.facts.length, 15, 'no premature slice(0, 8)');

  const sixteen = await run([JSON.stringify({
    skip: false,
    facts: many.map((_, i) => ({
      sourceCandidateIndex: i,
      label: 'FACT',
      arcStage: i < 2 ? 'background' : i < 10 ? 'event' : 'outcome',
    })),
  })], input16);
  assert.equal(sixteen.res.usedLlm, false);
  assert.match(sixteen.res.fallbackReason || '', /^deck_cap_exceeded:16/);
});

test('validateNarrativeContext enforces hook + immediately preceding card lookback window', () => {
  const hook = 'The fictional Greyrock lighthouse stood on northern cliffs above the bay.';

  // Valid: pronoun "He" resolves to "keeper" in immediately preceding card (i-1).
  assert.equal(
    validateNarrativeContext(hook, [
      { text: 'The keeper of Greyrock lighthouse arrived in 1950 to tend a new oil lamp.' },
      { text: 'He noticed a strange green blink from the water below during a storm.' },
    ], 'Greyrock lighthouse'),
    null
  );

  // Invalid: "the signal" appears only in card i-2 (outside hook + i-1 window).
  const jump = validateNarrativeContext(hook, [
    { text: 'The keeper spotted a bright signal blinking beneath the waves in 1969.' },
    { text: 'The town fishing fleet expanded rapidly in 1972 with wooden trawlers.' },
    { text: 'By 1975, divers traced the signal to a sunken lantern in the cove.' },
  ], 'Greyrock lighthouse');
  assert.ok(jump);
  assert.equal(jump!.cardIndex, 2);
  assert.equal(jump!.reason, 'unintroduced_context');

  // Invalid: mid-sentence reactive predicate on sentence 2 is NOT silenced by unrelated capitalized word ("Baghdad").
  const s2Jump = validateNarrativeContext('A legend about youth.', [
    { text: 'In 1995 in Baghdad, scholars translated old clay tablets. Utnapishtim could only reveal the secret of a plant called The-Old-Man-Will-Be-Made-Young.' },
  ], 'Fountain of Youth');
  assert.ok(s2Jump);
  assert.equal(s2Jump!.reason, 'unintroduced_context');
  assert.match(s2Jump!.detail, /utnapishtim/);
});

test('buildActAwareShortlist balances early, mid, and late reading-order candidates up to 40', () => {
  const longPool: ScoredCandidate[] = Array.from({ length: 60 }, (_, i) => ({
    text: `Candidate passage ${i} in the article timeline.`,
    // Deliberately make late/early items LOW score and mid items HIGH score.
    score: i >= 18 && i < 42 ? 100 + i : 1 + (i % 3),
    label: 'FACT', labelSource: 'default', sectionTitle: i < 18 ? 'Origin' : i < 42 ? 'Discovery' : 'Legacy',
    sourceKind: 'wikipedia_html', features: FEATURES, sourceOrder: i,
  }));
  const shortlisted = buildActAwareShortlist(longPool, AI_CURATION_MAX_SHORTLIST);
  assert.equal(shortlisted.length, 40);
  assert.ok(shortlisted.some((c) => (c.sourceOrder ?? 0) < 18), 'includes Act I early candidates');
  assert.ok(shortlisted.some((c) => (c.sourceOrder ?? 0) >= 42), 'includes Act III late candidates');
  const orders = shortlisted.map((c) => c.sourceOrder ?? 0);
  assert.deepEqual(orders, [...orders].sort((a, b) => a - b), 'sorted strictly by sourceOrder');
});

test('repair retry honors 429 quota cooldown and does not loop', async () => {
  _setAiCurationCooldownUntilMs(0);
  let calls = 0;
  try {
    const res = await curateArticleWithAi(INPUT, {
      forceEnable: true,
      maxRetries: 2,
      baseBackoffMs: 1,
      quotaCooldownMs: 60_000,
      adapter: {
        async generateJson() {
          calls += 1;
          if (calls === 1) return payload(INVALID);
          throw Object.assign(new Error('429 Resource Exhausted'), { status: 429 });
        },
      },
    });
    assert.equal(calls, 2);
    assert.equal(res.usedLlm, false);
    assert.match(res.fallbackReason || '', /^llm_error:429/);
    assert.equal(isAiCurationInCooldown(), true);
  } finally {
    _setAiCurationCooldownUntilMs(0);
  }
});

test('validateLlmFacts preserves a valid declared arcStage, drops reused hook index, else positional fallback', () => {
  const { facts, droppedCount } = validateLlmFacts(
    TEXTS.map((text, i) => ({
      text, label: 'FACT', labelSource: 'llm' as const, score: 1,
      sourceCandidateIndex: i, arcStage: VALID[i],
    })),
    6, 'Test Lighthouse',
  );
  assert.equal(droppedCount, 0);
  assert.deepEqual(facts.map((f) => f.arcStage), VALID);

  const withoutHook = validateLlmFacts(
    TEXTS.map((text, i) => ({
      text, label: 'FACT', labelSource: 'llm' as const, score: 1,
      sourceCandidateIndex: i, arcStage: VALID[i],
    })),
    6, 'Test Lighthouse',
    { hookCandidateIndex: 0 },
  );
  assert.equal(withoutHook.droppedCount, 1);
  assert.equal(withoutHook.facts.length, 5);

  const fallback = validateLlmFacts(
    TEXTS.map((text, i) => ({ text, label: 'FACT', labelSource: 'llm' as const, score: 1, sourceCandidateIndex: i })),
    6, 'Test Lighthouse',
  );
  assert.equal(fallback.facts[0].arcStage, 'background');
});

test('recoverable duplicate index, hook overlap, and invalid hook are pruned instead of discarding a valid deck', async () => {
  const withDup = await run([JSON.stringify({
    skip: false,
    hook: { sourceCandidateIndex: 99 }, // out-of-range hook -> fall back to leadSummary
    facts: [
      ...TEXTS.map((_text, i) => ({
        sourceCandidateIndex: i,
        label: 'FACT',
        arcStage: VALID[i],
      })),
      { sourceCandidateIndex: 1, label: 'FACT', arcStage: 'background' }, // duplicate
    ],
  })]);
  assert.equal(withDup.res.usedLlm, true);
  assert.equal(withDup.res.facts.length, 6);
  assert.equal(withDup.res.hookText, undefined, 'invalid hook falls back to leadSummary');
  assert.ok(withDup.res.rejectedByGrounding.some((r) => r.reason === 'invalid_hook_index:99'));
  assert.ok(withDup.res.rejectedByGrounding.some((r) => r.reason === 'duplicate_source_index:1'));
  assert.equal(withDup.calls.n, 1, 'no wasted retry when surviving deck is valid');

  const leadOverlapInput = {
    articleTitle: 'Test Lighthouse',
    leadSummary: TEXTS[0],
    candidates: CANDIDATES,
  };
  const overlapRun = await run([JSON.stringify({
    skip: false,
    facts: TEXTS.map((_text, i) => ({
      sourceCandidateIndex: i,
      label: 'FACT',
      arcStage: VALID[i],
    })),
  })], leadOverlapInput);
  assert.match(overlapRun.calls.prompts[0], /OVERLAPS_LEAD/);
  assert.equal(overlapRun.res.usedLlm, true);
  assert.equal(overlapRun.res.facts.length, 5);
  assert.ok(overlapRun.res.rejectedByGrounding.some((r) => r.reason === 'hook_overlap'));
});

test('invalid JSON on attempt 1 triggers one strict-JSON repair retry', async () => {
  const { res, calls } = await run(['not valid json {{{', payload(VALID)]);
  assert.equal(calls.n, 2);
  assert.match(calls.prompts[1], /not valid JSON/i);
  assert.equal(res.usedLlm, true);
  assert.equal(res.facts.length, 6);
});

test('validateNarrativeContext catches cold event/situation references and repair prompt names failing candidate index', async () => {
  const coldGrant = validateNarrativeContext(
    'Ulysses S. Grant served as the 18th president of the United States from 1869 to 1877.',
    [
      { text: 'Although Grant had won the battle, the situation was little changed.' },
    ],
    'Ulysses S. Grant'
  );
  assert.ok(coldGrant);
  assert.equal(coldGrant!.reason, 'unintroduced_context');
  assert.equal(coldGrant!.detail, 'the battle');

  // Locally qualified form passes.
  assert.equal(
    validateNarrativeContext(
      'Ulysses S. Grant served as the 18th president of the United States from 1869 to 1877.',
      [
        { text: 'In April 1862, Grant led Union forces in the battle of Shiloh in Tennessee.' },
      ],
      'Ulysses S. Grant'
    ),
    null
  );

  // Repair prompt names the exact failing candidate index.
  const badTexts = [
    ...TEXTS.slice(0, 5),
    'Later, divers recovered the crisis notes from the northern coast.',
  ];
  const badCandidates: ScoredCandidate[] = badTexts.map((text, i) => ({
    text, score: 5 + i, label: 'FACT', labelSource: 'default',
    sectionTitle: 'History', sourceKind: 'wikipedia_html', features: FEATURES, sourceOrder: i,
  }));
  const badPayload = JSON.stringify({
    skip: false,
    facts: badTexts.map((_t, i) => ({ sourceCandidateIndex: i, label: 'FACT', arcStage: VALID[i] })),
  });
  const repair = await run([badPayload, badPayload], {
    articleTitle: 'Test Lighthouse',
    leadSummary: 'A remote beacon built above northern cliffs.',
    candidates: badCandidates,
  });
  assert.equal(repair.calls.n, 2);
  assert.match(repair.calls.prompts[1], /\[candidate 5\]/);
  assert.equal(repair.res.usedLlm, false);
  assert.equal(repair.res.fallbackReason, 'unintroduced_context');
});

test('validateHookCandidate rejects mid-narrative outcome hooks and decontextualized fragments', () => {
  // Real failure 1: Adele Spitzeder — subordinate "Because..." opener, eponym "Ponzi schemes"
  // preceding unresolved "she", jumps straight to conviction/sentence without introducing subject.
  const adeleBad =
    "Because Ponzi schemes were not yet illegal, she was convicted instead of bad accounting and mishandling customers' money and sentenced to three years in prison.";
  assert.equal(
    validateHookCandidate(adeleBad, 'Adele Spitzeder', { sectionTitle: 'Trial and aftermath' }).passed,
    false
  );
  // Even if placed in Lead, "Because..." opener must still be rejected.
  assert.equal(
    validateHookCandidate(adeleBad, 'Adele Spitzeder', { sectionTitle: 'Lead' }).rejectReason,
    'mid_narrative_opener'
  );
  // Without "Because..." and in Lead, "she" after eponym "Ponzi schemes" is still unresolved.
  assert.equal(
    validateHookCandidate(
      "Ponzi schemes were not yet illegal when she was convicted of bad accounting and sentenced to three years.",
      'Adele Spitzeder',
      { sectionTitle: 'Lead' }
    ).rejectReason,
    'unresolved_hook_pronoun'
  );

  // Real failure 2: Mary Celeste — short fragment, "The last..." opener, unanchored "10 days earlier", no topic intro.
  const maryBad = 'The last entry in the log was dated 10 days earlier.';
  assert.equal(
    validateHookCandidate(maryBad, 'Mary Celeste', { sectionTitle: 'Discovery' }).rejectReason,
    'too_short_hook'
  );
  // Longer variant still fails relative_time_reference when no explicit date anchors "10 days earlier".
  assert.equal(
    validateHookCandidate(
      'Investigators discovered that the final entry in the logbook was dated 10 days earlier before the discovery.',
      'Mary Celeste',
      { sectionTitle: 'Lead' }
    ).rejectReason,
    'relative_time_reference'
  );

  // Non-Lead passage that never introduces the topic fails missing_topic_intro.
  assert.equal(
    validateHookCandidate(
      'In 1873, a salvage hearing in Gibraltar questioned Captain David Morehouse for several days about the cargo.',
      'Mary Celeste',
      { sectionTitle: 'Salvage hearing' }
    ).rejectReason,
    'missing_topic_intro'
  );

  // Valid standalone hooks pass — including anchored relative time and topic-introduced pronouns.
  assert.deepEqual(
    validateHookCandidate(
      'Mary Celeste was an American merchant brigantine discovered adrift and deserted in the Atlantic Ocean off the Azores in 1872.',
      'Mary Celeste',
      { sectionTitle: 'Lead' }
    ),
    { passed: true }
  );
  assert.deepEqual(
    validateHookCandidate(
      'In 1869, Adele Spitzeder opened a fraudulent bank in Munich that collapsed three years later.',
      'Adele Spitzeder',
      { sectionTitle: 'History' }
    ),
    { passed: true }
  );
  assert.deepEqual(
    validateHookCandidate(
      'Mary Celeste was discovered adrift in the Atlantic Ocean in 1872, and her crew was never seen again.',
      'Mary Celeste',
      { sectionTitle: 'Lead' }
    ),
    { passed: true }
  );
  assert.deepEqual(
    validateHookCandidate(
      'In 1943, British intelligence dressed a corpse as a Royal Marines officer carrying fake invasion plans to deceive Germany.',
      'Operation Mincemeat',
      { sectionTitle: 'Lead', sourceKind: 'wikipedia_summary' }
    ),
    { passed: true }
  );
});

test('curateArticleWithAi rejects bad hook candidates and falls back to leadSummary', async () => {
  const leadSummary =
    'Mary Celeste was an American merchant brigantine discovered adrift and deserted in the Atlantic Ocean off the Azores in 1872.';
  const badHook = 'The last entry in the log was dated 10 days earlier.';
  const candidates: ScoredCandidate[] = [
    badHook,
    'Mary Celeste departed New York City for Genoa in November 1872 carrying raw alcohol cargo.',
    'The merchant vessel was spotted sailing erratically near the Azores in December 1872.',
    'A salvage crew boarded the ship in December 1872 and found the cargo and supplies intact.',
    'Investigators at a salvage hearing in 1873 debated why the crew abandoned a seaworthy ship.',
    'Maritime historians still regarded the abandoned brigantine in 2020 as an enduring ocean mystery.',
  ].map((text, i) => ({
    text, score: 10 + i, label: 'FACT', labelSource: 'default',
    sectionTitle: i === 0 ? 'Discovery' : 'History',
    sourceKind: 'wikipedia_html', features: FEATURES, sourceOrder: i,
  }));

  const { res, calls } = await run([JSON.stringify({
    skip: false,
    hook: { sourceCandidateIndex: 0 },
    facts: [
      { sourceCandidateIndex: 1, label: 'ORIGIN', arcStage: 'background' },
      { sourceCandidateIndex: 2, label: 'MYSTERY', arcStage: 'event' },
      { sourceCandidateIndex: 3, label: 'DISCOVERY', arcStage: 'event' },
      { sourceCandidateIndex: 4, label: 'CONTROVERSY', arcStage: 'outcome' },
      { sourceCandidateIndex: 5, label: 'LEGACY', arcStage: 'outcome' },
    ],
  })], { articleTitle: 'Mary Celeste', leadSummary, candidates });

  assert.equal(calls.n, 1);
  assert.equal(res.usedLlm, true);
  assert.equal(res.hookText, undefined, 'bad hook falls back to Wikipedia leadSummary');
  assert.ok(res.rejectedByGrounding.some((r) => r.reason === 'invalid_hook_gate:too_short_hook'));
});

test('28-topic eval regressions: validateHookCandidate rejects bare anaphoric, mid-story, and description-only hooks', () => {
  assert.deepEqual(
    validateHookCandidate(
      'The idea was first put forward in 1995 by Nancy Lieder, founder of the website ZetaTalk.',
      'Nibiru cataclysm',
      { sectionTitle: 'History', sourceKind: 'wikipedia_html' }
    ),
    { passed: false, rejectReason: 'anaphoric_hook_opener' }
  );
  assert.deepEqual(
    validateHookCandidate(
      'The crash killed all 36 passengers and eight crew members aboard the aircraft.',
      'Pan Am Flight 7',
      { sectionTitle: 'Accident', sourceKind: 'wikipedia_html' }
    ),
    { passed: false, rejectReason: 'anaphoric_hook_opener' }
  );
  assert.deepEqual(
    validateHookCandidate(
      "Eventually, when Lancelot's adulterous affair with Guinevere was discovered by Mordred, civil war erupted across Camelot.",
      'Lancelot',
      { sectionTitle: 'Legend', sourceKind: 'wikipedia_html' }
    ),
    { passed: false, rejectReason: 'mid_narrative_opener' }
  );
  assert.deepEqual(
    validateHookCandidate(
      'Canning was described as a plump 18-year-old girl wearing a purple gown and grey shawl.',
      'Elizabeth Canning',
      { sectionTitle: 'Background', sourceKind: 'wikipedia_html' }
    ),
    { passed: false, rejectReason: 'weak_description_hook' }
  );
  assert.deepEqual(
    validateHookCandidate(
      'Ehman discovered the anomaly a few days later while reviewing computer printouts from the telescope.',
      'Wow! signal',
      { sectionTitle: 'Discovery', sourceKind: 'wikipedia_html' }
    ),
    { passed: false, rejectReason: 'relative_time_reference' }
  );

  // Locally anchored definitional openers continue to pass.
  assert.deepEqual(
    validateHookCandidate(
      'The idea that an unseen planet would strike Earth in 2003 became known as the Nibiru cataclysm.',
      'Nibiru cataclysm',
      { sectionTitle: 'Lead', sourceKind: 'wikipedia_summary' }
    ),
    { passed: true }
  );
});

test('28-topic eval regressions: validateNarrativeContext rejects bare "the play" when unintroduced', () => {
  const hook = 'La Llorona is a famous ghost figure in Latin American folklore who mourns her lost children.';
  const err = validateNarrativeContext(
    hook,
    [
      { text: 'Folklorists traced early versions of the weeping woman story across colonial Mexico.' },
      { text: 'Critics praised the play for bringing the haunting folklore motif to modern theater audiences.' },
    ],
    'La Llorona'
  );
  assert.ok(err, 'bare "the play" should fail local-context validation');
  assert.match(err.detail, /the play/i);

  // Locally defined phrase passes.
  assert.equal(
    validateNarrativeContext(
      hook,
      [
        { text: 'Folklorists traced early versions of the weeping woman story across colonial Mexico.' },
        { text: 'Critics praised the play titled "The Weeping Woman" for adapting the folklore motif.' },
      ],
      'La Llorona'
    ),
    null
  );
});
