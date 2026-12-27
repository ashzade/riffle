import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate DATA_DIR / LOG_DIR before importing contentPool.ts.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-curator-eval-'));
process.env.LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-curator-eval-log-'));
process.env.LIVE_UPGRADE_DRAIN = '0';
process.env.ENABLE_AI_SNIPPET_CURATION = '';
delete process.env.GEMINI_API_KEY;
delete process.env.AI_CURATION_LOCAL_URL;

import {
  curateArticleWithAi,
  evaluateCuratedTopic,
  evaluateCuratedTopicWithAi,
  validateNarrativeContext,
  type AiGenerateAdapter,
  type ScoredCandidate,
} from '../server/aiCurator.js';
const { fetchWikipediaCard } = await import('../server/contentPool.js');

const FEATURES: ScoredCandidate['features'] = {
  meaningfulSpecific: 1,
  causalContrast: 0,
  anomalyDiscovery: 1,
  hookSection: 1,
  curatedSource: 0,
  noveltyVsLead: 0.5,
  definitionalOpener: 0,
  dateOnlyOrBirthDeath: 0,
  broadcastProduction: 0,
  leadRestatement: 0,
  nameListPenalty: 0,
  dryKeywordDampener: 0,
};

const VALID_HOOK =
  'Mary Celeste was an American merchant brigantine discovered adrift and deserted in the Atlantic Ocean off the Azores in 1872.';

const VALID_FACTS = [
  {
    text: 'Mary Celeste departed New York City for Genoa in November 1872 carrying a cargo of raw alcohol.',
    arcStage: 'background' as const,
  },
  {
    text: 'In December 1872, a passing British crew spotted the vessel sailing erratically near the Azores.',
    arcStage: 'event' as const,
  },
  {
    text: 'Boarders found the cargo intact, the lifeboat missing, and no sign of the captain or crew.',
    arcStage: 'event' as const,
  },
  {
    text: 'In 1873, salvage hearings in Gibraltar questioned a salvage crew about how the ship was found.',
    arcStage: 'event' as const,
  },
  {
    text: 'After the Gibraltar hearings, Mary Celeste continued in service under new owners until an attempted insurance fraud wrecked her off Haiti in 1885.',
    arcStage: 'outcome' as const,
  },
];

function makeAdapter(fn: (prompt: string, systemInstruction: string) => string | Promise<string>): AiGenerateAdapter {
  return {
    async generateJson({ prompt, systemInstruction }) {
      return fn(prompt, systemInstruction);
    },
  };
}

function judgeResponse(overrides: Partial<{
  hookPass: boolean;
  hookReason: string;
  threeActPass: boolean;
  threeActReason: string;
  contextPass: boolean;
  contextReason: string;
  failingCardIndex: number;
}> = {}): string {
  return JSON.stringify({
    hookPass: true,
    hookReason: 'Standalone and intriguing.',
    threeActPass: true,
    threeActReason: 'Clear setup, event, and outcome.',
    contextPass: true,
    contextReason: 'Every card resolves cleanly.',
    failingCardIndex: -1,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Rule 1: Hook
// ---------------------------------------------------------------------------

test('evaluateCuratedTopic enforces Rule 1 (standalone hook)', () => {
  const shortHook = evaluateCuratedTopic({
    articleTitle: 'Mary Celeste',
    hookText: 'The last entry in the log was dated 10 days earlier.',
    facts: VALID_FACTS,
  });
  assert.equal(shortHook.passed, false);
  assert.equal(shortHook.failedRule, 'hook');
  assert.equal(shortHook.rules.hook.passed, false);

  const midStoryHook = evaluateCuratedTopic({
    articleTitle: 'Adele Spitzeder',
    hookText: 'Because Ponzi schemes were not yet illegal, she was convicted of bad accounting and sentenced to three years in prison.',
    facts: VALID_FACTS,
  });
  assert.equal(midStoryHook.passed, false);
  assert.equal(midStoryHook.rules.hook.reason, 'mid_narrative_opener');

  const ok = evaluateCuratedTopic({
    articleTitle: 'Mary Celeste',
    hookText: VALID_HOOK,
    facts: VALID_FACTS,
    hookMeta: { sectionTitle: 'Lead', sourceKind: 'wikipedia_summary' },
  });
  assert.equal(ok.passed, true);
  assert.equal(ok.rules.hook.passed, true);
});

// ---------------------------------------------------------------------------
// Rule 2: 3-act narrative arc
// ---------------------------------------------------------------------------

test('evaluateCuratedTopic enforces Rule 2 (3-act narrative arc and bounds)', () => {
  const missingActOne = evaluateCuratedTopic({
    articleTitle: 'Mary Celeste',
    hookText: VALID_HOOK,
    facts: VALID_FACTS.map((f) => ({ ...f, arcStage: f.arcStage === 'background' ? 'event' : f.arcStage })),
  });
  assert.equal(missingActOne.passed, false);
  assert.equal(missingActOne.failedRule, 'three_act_arc');
  assert.match(missingActOne.rules.threeActArc.reason || '', /Act I/);

  const missingActThree = evaluateCuratedTopic({
    articleTitle: 'Mary Celeste',
    hookText: VALID_HOOK,
    facts: VALID_FACTS.map((f) => ({ ...f, arcStage: f.arcStage === 'outcome' ? 'event' : f.arcStage })),
  });
  assert.equal(missingActThree.passed, false);
  assert.match(missingActThree.rules.threeActArc.reason || '', /Act III/);

  const outOfOrder = evaluateCuratedTopic({
    articleTitle: 'Mary Celeste',
    hookText: VALID_HOOK,
    facts: [
      VALID_FACTS[0],
      VALID_FACTS[4],
      VALID_FACTS[1],
      VALID_FACTS[2],
      VALID_FACTS[3],
    ],
  });
  assert.equal(outOfOrder.passed, false);
  assert.equal(outOfOrder.rules.threeActArc.passed, false);

  const tooFew = evaluateCuratedTopic({
    articleTitle: 'Mary Celeste',
    hookText: VALID_HOOK,
    facts: [VALID_FACTS[0], VALID_FACTS[1], VALID_FACTS[4]],
  });
  assert.equal(tooFew.passed, false);
  assert.match(tooFew.rules.threeActArc.reason || '', /too_few_facts/);
});

// ---------------------------------------------------------------------------
// Rule 3: Local context (exact Mary Celeste screenshot regression + variants)
// ---------------------------------------------------------------------------

test('Rule 3 rejects exact Mary Celeste screenshot pair ("After the Gibraltar hearings")', () => {
  const hook =
    'Mary Celeste was an American merchant brigantine discovered adrift and deserted in the Atlantic Ocean in 1872, creating an enduring mystery.';
  const screenshotCard1 =
    'In 1884, Arthur Conan Doyle wrote " J. Habakuk Jephson\'s Statement ", a short story based on the mystery.';
  const screenshotCard2 =
    'After the Gibraltar hearings, Mary Celeste continued in service under new owners. In 1885, the captain deliberately wrecked her off the coast of Haiti as part of an attempted insurance fraud.';

  const violation = validateNarrativeContext(
    hook,
    [{ text: screenshotCard1 }, { text: screenshotCard2 }],
    'Mary Celeste'
  );
  assert.ok(violation, 'must reject unintroduced "After the Gibraltar hearings"');
  assert.equal(violation!.cardIndex, 1);
  assert.equal(violation!.reason, 'unintroduced_context');
  assert.match(violation!.detail, /gibraltar hearings/);

  const evalResult = evaluateCuratedTopic(
    {
      articleTitle: 'Mary Celeste',
      hookText: hook,
      facts: [
        { text: VALID_FACTS[0].text, arcStage: 'background' },
        { text: VALID_FACTS[1].text, arcStage: 'event' },
        { text: VALID_FACTS[2].text, arcStage: 'event' },
        { text: screenshotCard1, arcStage: 'outcome' },
        { text: screenshotCard2, arcStage: 'outcome' },
      ],
      hookMeta: { sectionTitle: 'Lead', sourceKind: 'wikipedia_summary' },
    }
  );
  assert.equal(evalResult.passed, false);
  assert.equal(evalResult.failedRule, 'local_context');
  assert.equal(evalResult.failingCardIndex, 4);
  assert.match(evalResult.rules.localContext.reason || '', /gibraltar hearings/i);

  // Passes when the immediately preceding card introduces the Gibraltar hearings.
  const fixedContext = validateNarrativeContext(
    hook,
    [
      { text: 'In 1873, salvage hearings in Gibraltar questioned a salvage crew about the abandoned brigantine.' },
      { text: screenshotCard2 },
    ],
    'Mary Celeste'
  );
  assert.equal(fixedContext, null);
});

test('Rule 3 catches proper-noun temporal back-refs, plural anaphoric nouns, i-2 lookback, and unanchored relative time', () => {
  const hook = 'A coastal archive documents an unusual nineteenth-century maritime dispute.';

  // Temporal backref with capitalized modifier not in ANAPHORIC_STORY_NOUNS
  const temporal = validateNarrativeContext(
    hook,
    [{ text: 'Following the Watergate break-in, reporters checked public records across Washington.' }],
    'Maritime Archive'
  );
  assert.ok(temporal);
  assert.equal(temporal!.reason, 'unintroduced_context');
  assert.match(temporal!.detail, /watergate/);

  // Plural anaphoric noun ("inquiries" -> stem "inquiry")
  const plural = validateNarrativeContext(
    hook,
    [{ text: 'Several years passed before the inquiries uncovered missing cargo manifests.' }],
    'Maritime Archive'
  );
  assert.ok(plural);
  assert.equal(plural!.reason, 'unintroduced_context');
  assert.match(plural!.detail, /inquiries/);

  // Introduced in card i-2 (outside hook + i-1 lookback window)
  const stale = validateNarrativeContext(
    hook,
    [
      { text: 'In 1873, salvage hearings in Gibraltar examined the abandoned merchant vessel.' },
      { text: 'The vessel underwent expensive hull repairs in a dry dock in Boston.' },
      { text: 'After the Gibraltar hearings, the owners sold the vessel to a new captain.' },
    ],
    'Maritime Archive'
  );
  assert.ok(stale);
  assert.equal(stale!.cardIndex, 2);
  assert.equal(stale!.reason, 'unintroduced_context');

  // Unanchored relative time phrase with no date anchor in hook or previous card
  const relativeTime = validateNarrativeContext(
    hook,
    [{ text: 'Three years later, harbor officials closed the wooden pier for good.' }],
    'Maritime Archive'
  );
  assert.ok(relativeTime);
  assert.equal(relativeTime!.reason, 'unintroduced_context');
  assert.match(relativeTime!.detail, /three years later/);
});

test('curateArticleWithAi rejects a deck containing "After the Gibraltar hearings" and names the candidate in repair prompt', async () => {
  const candidates: ScoredCandidate[] = [
    VALID_FACTS[0].text,
    VALID_FACTS[1].text,
    VALID_FACTS[2].text,
    'In 1884, Arthur Conan Doyle wrote " J. Habakuk Jephson\'s Statement ", a short story based on the mystery.',
    'After the Gibraltar hearings, Mary Celeste continued in service under new owners. In 1885, the captain deliberately wrecked her off the coast of Haiti as part of an attempted insurance fraud.',
  ].map((text, i) => ({
    text,
    score: 10 + i,
    label: 'FACT',
    labelSource: 'default',
    sectionTitle: i === 0 ? 'Origin' : i < 3 ? 'Discovery' : 'Aftermath',
    sourceKind: 'wikipedia_html',
    features: FEATURES,
    sourceOrder: i,
  }));

  const badPayload = JSON.stringify({
    skip: false,
    facts: [
      { sourceCandidateIndex: 0, label: 'ORIGIN', arcStage: 'background' },
      { sourceCandidateIndex: 1, label: 'MYSTERY', arcStage: 'event' },
      { sourceCandidateIndex: 2, label: 'DISCOVERY', arcStage: 'event' },
      { sourceCandidateIndex: 3, label: 'LEGACY', arcStage: 'outcome' },
      { sourceCandidateIndex: 4, label: 'LEGACY', arcStage: 'outcome' },
    ],
  });

  const hookWithMystery =
    'Mary Celeste was an American merchant brigantine discovered adrift and deserted in the Atlantic Ocean in 1872, creating an enduring mystery.';
  const prompts: string[] = [];
  const res = await curateArticleWithAi(
    { articleTitle: 'Mary Celeste', leadSummary: hookWithMystery, candidates },
    {
      forceEnable: true,
      maxRetries: 0,
      maxRpm: 300,
      quotaCooldownMs: 0,
      adapter: makeAdapter((prompt) => {
        prompts.push(prompt);
        return badPayload;
      }),
    }
  );

  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /\[candidate 4\]/);
  assert.match(prompts[1], /gibraltar hearings/i);
  assert.equal(res.usedLlm, false);
  assert.equal(res.fallbackReason, 'unintroduced_context');
  assert.deepEqual(res.facts, []);
});

// ---------------------------------------------------------------------------
// Combined deterministic + LLM judge gate
// ---------------------------------------------------------------------------

test('evaluateCuratedTopicWithAi short-circuits on deterministic failure without calling LLM', async () => {
  let calls = 0;
  const res = await evaluateCuratedTopicWithAi(
    {
      articleTitle: 'Mary Celeste',
      hookText: 'Too short.',
      facts: VALID_FACTS,
    },
    {
      maxRpm: 300,
      adapter: makeAdapter(() => {
        calls += 1;
        return judgeResponse();
      }),
    }
  );
  assert.equal(calls, 0);
  assert.equal(res.passed, false);
  assert.equal(res.evaluatedBy, 'deterministic');
  assert.equal(res.failedRule, 'hook');
});

test('evaluateCuratedTopicWithAi enforces LLM judge verdict across all 3 rules and fails closed on error', async () => {
  const pass = await evaluateCuratedTopicWithAi(
    {
      articleTitle: 'Mary Celeste',
      hookText: VALID_HOOK,
      facts: VALID_FACTS,
      hookMeta: { sectionTitle: 'Lead', sourceKind: 'wikipedia_summary' },
    },
    { maxRpm: 300, adapter: makeAdapter(() => judgeResponse()) }
  );
  assert.equal(pass.passed, true);
  assert.equal(pass.evaluatedBy, 'llm');

  const hookFail = await evaluateCuratedTopicWithAi(
    {
      articleTitle: 'Mary Celeste',
      hookText: VALID_HOOK,
      facts: VALID_FACTS,
      hookMeta: { sectionTitle: 'Lead', sourceKind: 'wikipedia_summary' },
    },
    {
      maxRpm: 300,
      adapter: makeAdapter(() => judgeResponse({ hookPass: false, hookReason: 'Reads like dry metadata.' })),
    }
  );
  assert.equal(hookFail.passed, false);
  assert.equal(hookFail.failedRule, 'hook');
  assert.match(hookFail.rules.hook.reason || '', /dry metadata/);

  const arcFail = await evaluateCuratedTopicWithAi(
    {
      articleTitle: 'Mary Celeste',
      hookText: VALID_HOOK,
      facts: VALID_FACTS,
      hookMeta: { sectionTitle: 'Lead', sourceKind: 'wikipedia_summary' },
    },
    {
      maxRpm: 300,
      adapter: makeAdapter(() => judgeResponse({ threeActPass: false, threeActReason: 'Act II repeats setup.' })),
    }
  );
  assert.equal(arcFail.passed, false);
  assert.equal(arcFail.failedRule, 'three_act_arc');

  const contextFail = await evaluateCuratedTopicWithAi(
    {
      articleTitle: 'Mary Celeste',
      hookText: VALID_HOOK,
      facts: VALID_FACTS,
      hookMeta: { sectionTitle: 'Lead', sourceKind: 'wikipedia_summary' },
    },
    {
      maxRpm: 300,
      adapter: makeAdapter(() =>
        judgeResponse({
          contextPass: false,
          contextReason: 'References unintroduced rescue crew.',
          failingCardIndex: 3,
        })
      ),
    }
  );
  assert.equal(contextFail.passed, false);
  assert.equal(contextFail.failedRule, 'local_context');
  assert.equal(contextFail.failingCardIndex, 3);

  const errorFailClosed = await evaluateCuratedTopicWithAi(
    {
      articleTitle: 'Mary Celeste',
      hookText: VALID_HOOK,
      facts: VALID_FACTS,
      hookMeta: { sectionTitle: 'Lead', sourceKind: 'wikipedia_summary' },
    },
    {
      maxRpm: 300,
      adapter: makeAdapter(() => {
        throw new Error('upstream 500');
      }),
    }
  );
  assert.equal(errorFailClosed.passed, false);
  assert.match(errorFailClosed.fallbackReason || '', /^eval_error:/);
});

// ---------------------------------------------------------------------------
// End-to-end save gate inside fetchWikipediaCard
// ---------------------------------------------------------------------------

test('fetchWikipediaCard refuses to save a curated topic that fails the 3-rule evaluation gate', async () => {
  const title = 'Mary Celeste';
  const e2eFacts = [
    {
      text: 'Originally launched in Nova Scotia in 1861 as Amazon, the wooden vessel hauled timber across busy coastal trade routes for years.',
      arcStage: 'background' as const,
    },
    ...VALID_FACTS.slice(1),
  ];
  const html = `<html><body>
    <h2>Origin</h2>
    <p>${e2eFacts[0].text}</p>
    <h2>Discovery</h2>
    <p>${e2eFacts[1].text}</p>
    <p>${e2eFacts[2].text}</p>
    <h2>Hearing</h2>
    <p>${e2eFacts[3].text}</p>
    <h2>Aftermath</h2>
    <p>${e2eFacts[4].text}</p>
  </body></html>`;

  const meta = {
    title,
    lengthBytes: 40000,
    langLinksCount: 30,
    recentPageviews: 400,
    isFeatured: false,
    isGood: true,
    categories: ['Category:Merchant ships of the United States', 'Category:Maritime mysteries'],
    categoriesComplete: true,
    livingPersonConfirmed: false,
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('/api/rest_v1/page/summary/')) {
      return new Response(
        JSON.stringify({
          type: 'standard',
          title,
          extract: VALID_HOOK,
          content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Mary_Celeste' } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/rest_v1/page/html/')) {
      return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    return new Response(JSON.stringify({ query: { pages: {} } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const aiAdapter = makeAdapter((prompt) => {
    const stages = ['background', 'event', 'event', 'event', 'outcome'];
    const labels = ['ORIGIN', 'MYSTERY', 'DISCOVERY', 'CONTROVERSY', 'LEGACY'];
    const lines = prompt.split('\n');
    const facts = e2eFacts.map((fact, idx) => {
      const line = lines.find((l) => /^\[\d+\]/.test(l) && l.includes(fact.text.slice(0, 40)));
      const match = line?.match(/^\[(\d+)\]/);
      assert.ok(match, `expected shortlisted candidate for fact ${idx}`);
      return {
        sourceCandidateIndex: Number(match[1]),
        label: labels[idx],
        arcStage: stages[idx],
      };
    });
    return JSON.stringify({ skip: false, facts });
  });

  try {
    const rejected = await fetchWikipediaCard(title, 'HISTORICAL_MYSTERY', 'Historical enigmas', meta, {
      deferChapterStore: true,
      aiAdapter,
      evalAdapter: makeAdapter(() =>
        judgeResponse({ contextPass: false, contextReason: 'Card 4 assumes unstated owners.', failingCardIndex: 4 })
      ),
    });
    assert.equal(rejected, null, 'topic failing evaluation must NOT be saved');

    const accepted = await fetchWikipediaCard(title, 'HISTORICAL_MYSTERY', 'Historical enigmas', meta, {
      deferChapterStore: true,
      aiAdapter,
      evalAdapter: makeAdapter(() => judgeResponse()),
    });
    assert.ok(accepted, 'topic passing all 3 rules IS saved');
    assert.equal(accepted!.title, title);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
