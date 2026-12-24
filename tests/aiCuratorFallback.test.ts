/**
 * A model outage must cost polish, never content.
 *
 * `harvestArticle` treats "no curated facts" as the trigger to publish the
 * deterministic selection instead (server/contentPool.ts: `if (finalFacts.length
 * < MIN_FACTS) finalFacts = pipeline.selected…`). That only saves the topic if
 * the curator *returns* on failure rather than throwing — a throw would escape
 * the harvest and drop the article from the feed entirely. These tests pin that
 * contract at the seam, against the failure shapes Gemini actually produces.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  curateArticleWithAi,
  isAiCurationInCooldown,
  _setAiCurationCooldownUntilMs,
  type AiGenerateAdapter,
  type ScoredCandidate,
} from '../server/aiCurator.js';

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

const CANDIDATES: ScoredCandidate[] = Array.from({ length: 10 }, (_, i) => ({
  text: `Candidate sentence number ${i} describing the reactor crew and the explosion that night.`,
  score: 5 + i,
  label: 'FACT',
  labelSource: 'default',
  sectionTitle: 'Aftermath',
  sourceKind: 'wikipedia_html',
  features: FEATURES,
}));

const INPUT = {
  articleTitle: 'Chernobyl disaster',
  leadSummary: 'On 26 April 1986, reactor No. 4 exploded during a safety test.',
  candidates: CANDIDATES,
};

function throwingAdapter(err: unknown, calls: { n: number }): AiGenerateAdapter {
  return {
    async generateJson() {
      calls.n += 1;
      throw err;
    },
  };
}

/** The curator never throws on failure, so the caller's fallback always runs. */
async function expectGraceful(err: unknown) {
  const calls = { n: 0 };
  const res = await curateArticleWithAi(INPUT, {
    forceEnable: true,
    maxRetries: 1,
    baseBackoffMs: 1,
    adapter: throwingAdapter(err, calls),
  });
  assert.equal(res.usedLlm, false);
  assert.equal(res.skippedByLlm, false);
  assert.deepEqual(res.facts, [], 'empty facts is what makes the deterministic path publish');
  assert.ok(res.fallbackReason, 'the reason is reported, not swallowed');
  return { res, calls };
}

test('a 503 is a fallback, not an exception', async () => {
  const { res, calls } = await expectGraceful(
    Object.assign(new Error('503 upstream server error'), { status: 503 }),
  );
  assert.match(res.fallbackReason!, /^llm_error/);
  assert.equal(calls.n, 2, 'it retried once before giving up');
});

test('a local-LLM timeout is retried once, then falls back gracefully', async () => {
  const timeoutErr = Object.assign(
    new Error('The operation was aborted due to timeout'),
    { name: 'AbortError' }
  );
  const { res, calls } = await expectGraceful(timeoutErr);
  assert.match(res.fallbackReason!, /^llm_error:.*aborted due to timeout/i);
  assert.equal(calls.n, 2, 'timeout retried once before giving up');
});

test('a 429 is terminal: one attempt, no retry budget burned, cooldown opens', async () => {
  _setAiCurationCooldownUntilMs(0);
  try {
    const calls = { n: 0 };
    const res = await curateArticleWithAi(INPUT, {
      forceEnable: true,
      maxRetries: 3,
      baseBackoffMs: 1,
      quotaCooldownMs: 60_000,
      adapter: throwingAdapter(
        Object.assign(new Error('Resource has been exhausted (rate limit)'), { status: 429 }),
        calls
      ),
    });
    assert.match(res.fallbackReason!, /^llm_error/);
    assert.equal(calls.n, 1, 'a spent daily quota is not beaten by retrying three times per topic');
    assert.ok(isAiCurationInCooldown(), 'the quota error closed the LLM path for a window');

    const second = { n: 0 };
    const res2 = await curateArticleWithAi(INPUT, {
      forceEnable: true,
      adapter: throwingAdapter(new Error('must never run'), second),
    });
    assert.equal(res2.fallbackReason, 'llm_cooldown');
    assert.equal(second.n, 0, 'cooldown short-circuits before any request is made');
  } finally {
    _setAiCurationCooldownUntilMs(0);
  }
});

test('a 403 PERMISSION_DENIED is terminal: one attempt, concise reason, cooldown opens', async () => {
  _setAiCurationCooldownUntilMs(0);
  try {
    const calls = { n: 0 };
    const err = Object.assign(
      new Error(
        JSON.stringify({
          error: {
            code: 403,
            message: 'The Gemini API free tier is not available for this project.',
            status: 'PERMISSION_DENIED',
          },
        })
      ),
      { status: 403 }
    );
    const res = await curateArticleWithAi(INPUT, {
      forceEnable: true,
      maxRetries: 3,
      baseBackoffMs: 1,
      quotaCooldownMs: 60_000,
      adapter: throwingAdapter(err, calls),
    });
    assert.equal(res.usedLlm, false);
    assert.equal(res.fallbackReason, 'llm_error:permission_denied');
    assert.equal(calls.n, 1, 'a 403 billing/permission denial must not retry');
    assert.ok(isAiCurationInCooldown(), 'the 403 error closed the shared LLM cooldown');

    const second = { n: 0 };
    const res2 = await curateArticleWithAi(INPUT, {
      forceEnable: true,
      adapter: throwingAdapter(new Error('must never run'), second),
    });
    assert.equal(res2.fallbackReason, 'llm_cooldown');
    assert.equal(second.n, 0, 'cooldown short-circuits before any subsequent request');
  } finally {
    _setAiCurationCooldownUntilMs(0);
  }
});

test('a non-retryable failure does not burn the retry budget', async () => {
  _setAiCurationCooldownUntilMs(0);
  const calls = { n: 0 };
  const res = await curateArticleWithAi(INPUT, {
    forceEnable: true,
    maxRetries: 3,
    baseBackoffMs: 1,
    adapter: throwingAdapter(Object.assign(new Error('404 model not found'), { status: 404 }), calls),
  });
  assert.equal(res.usedLlm, false);
  assert.equal(calls.n, 1, 'one attempt is enough for a model that does not exist');
  assert.equal(isAiCurationInCooldown(), false, '404 must not open the shared cooldown');
});

test('a truncated answer falls back instead of half-publishing', async () => {
  const calls = { n: 0 };
  const res = await curateArticleWithAi(INPUT, {
    forceEnable: true,
    maxRetries: 0,
    adapter: {
      async generateJson() {
        calls.n += 1;
        return '{"facts": [{"text": "one';
      },
    },
  });
  assert.equal(res.usedLlm, false);
  assert.equal(res.fallbackReason, 'invalid_json_response');
  assert.deepEqual(res.facts, []);
});

test('no key at all is the same shape, so disabled and broken are indistinguishable downstream', async () => {
  const savedKey = process.env.GEMINI_API_KEY;
  const savedFlag = process.env.ENABLE_AI_SNIPPET_CURATION;
  const savedLocalUrl = process.env.AI_CURATION_LOCAL_URL;
  process.env.GEMINI_API_KEY = 'MY_GEMINI_API_KEY';
  process.env.ENABLE_AI_SNIPPET_CURATION = 'true';
  delete process.env.AI_CURATION_LOCAL_URL;
  try {
    const res = await curateArticleWithAi(INPUT);
    assert.equal(res.usedLlm, false);
    assert.equal(res.fallbackReason, 'ai_curation_disabled_or_no_key');
    assert.deepEqual(res.facts, []);
  } finally {
    process.env.GEMINI_API_KEY = savedKey;
    process.env.ENABLE_AI_SNIPPET_CURATION = savedFlag;
    if (savedLocalUrl === undefined) {
      delete process.env.AI_CURATION_LOCAL_URL;
    } else {
      process.env.AI_CURATION_LOCAL_URL = savedLocalUrl;
    }
  }
});
