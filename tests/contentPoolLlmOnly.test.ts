/**
 * LLM-only curation persistence (t_de2371da): when
 * AI_CURATION_SKIP_ON_FAILURE is on and AI curation is enabled, only
 * LLM-curated cards may be persisted — validation/anchor failures,
 * llm_error/cooldown/unavailable and too-few-grounded-facts all skip,
 * as does a shortlist below MIN_FACTS. Flag off preserves deterministic
 * degradation. Seed topics are not archived when the flag is on with a
 * SQL backend configured.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-llm-only-'));
process.env.DATA_DIR = dataDir;
process.env.LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-llm-only-log-'));

const { shouldSkipNonLlmCard, shouldPersistSeedCards } = await import('../server/contentPool.js');

const ENV_KEYS = ['AI_CURATION_SKIP_ON_FAILURE', 'SQL_HOST'] as const;
const saved: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) saved[k] = process.env[k];

function withEnv(overrides: Record<string, string | undefined>, fn: () => unknown): unknown {
  for (const k of ENV_KEYS) {
    if (overrides[k] === undefined) delete process.env[k];
    else process.env[k] = overrides[k];
  }
  try {
    return fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('(a) LLM validation/anchor failure + flag on → skip', () => {
  withEnv({ AI_CURATION_SKIP_ON_FAILURE: 'true' }, () => {
    assert.equal(
      shouldSkipNonLlmCard({ aiEnabled: true, usedLlm: false, fallbackReason: 'anchor_validation_failed:2' }),
      true,
    );
    assert.equal(
      shouldSkipNonLlmCard({ aiEnabled: true, usedLlm: false, fallbackReason: 'arc_order_invalid' }),
      true,
    );
    assert.equal(
      shouldSkipNonLlmCard({ aiEnabled: true, usedLlm: false, fallbackReason: 'unintroduced_context' }),
      true,
    );
    // LLM success never skips.
    assert.equal(
      shouldSkipNonLlmCard({ aiEnabled: true, usedLlm: true, fallbackReason: undefined }),
      false,
    );
  });
});

test('(b) llm_error / cooldown / unavailable + flag on → skip (infra failures included)', () => {
  withEnv({ AI_CURATION_SKIP_ON_FAILURE: 'true' }, () => {
    for (const reason of ['llm_error:503', 'llm_cooldown', 'llm_unavailable', 'too_few_grounded_facts']) {
      assert.equal(shouldSkipNonLlmCard({ aiEnabled: true, usedLlm: false, fallbackReason: reason }), true, reason);
    }
  });
});

test('(b2) shortlist below MIN_FACTS + flag on + AI enabled → skip', () => {
  withEnv({ AI_CURATION_SKIP_ON_FAILURE: 'true' }, () => {
    assert.equal(
      shouldSkipNonLlmCard({ aiEnabled: true, usedLlm: false, fallbackReason: 'shortlist_too_small:2' }),
      true,
    );
  });
});

test('(c) same failures with flag off → deterministic card still produced', () => {
  withEnv({ AI_CURATION_SKIP_ON_FAILURE: 'false' }, () => {
    for (const reason of ['anchor_validation_failed:2', 'llm_error:503', 'llm_cooldown', 'shortlist_too_small:2']) {
      assert.equal(shouldSkipNonLlmCard({ aiEnabled: true, usedLlm: false, fallbackReason: reason }), false, reason);
    }
  });
  // Flag unset is the default off.
  withEnv({ AI_CURATION_SKIP_ON_FAILURE: undefined }, () => {
    assert.equal(
      shouldSkipNonLlmCard({ aiEnabled: true, usedLlm: false, fallbackReason: 'llm_error:503' }),
      false,
    );
  });
});

test('flag on but AI disabled → deterministic fallback preserved (gate requires AI enabled)', () => {
  withEnv({ AI_CURATION_SKIP_ON_FAILURE: 'true' }, () => {
    assert.equal(
      shouldSkipNonLlmCard({ aiEnabled: false, usedLlm: false, fallbackReason: 'ai_curation_disabled' }),
      false,
    );
  });
});

test('(d) seed persistence suppressed with flag on + SQL_HOST, allowed with flag off', () => {
  withEnv({ AI_CURATION_SKIP_ON_FAILURE: 'true', SQL_HOST: 'db.example.com' }, () => {
    assert.equal(shouldPersistSeedCards(), false);
  });
  withEnv({ AI_CURATION_SKIP_ON_FAILURE: 'false', SQL_HOST: 'db.example.com' }, () => {
    assert.equal(shouldPersistSeedCards(), true);
  });
  // File-only local dev: flag on without a SQL backend still seeds locally.
  withEnv({ AI_CURATION_SKIP_ON_FAILURE: 'true', SQL_HOST: undefined }, () => {
    assert.equal(shouldPersistSeedCards(), true);
  });
});
