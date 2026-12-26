/**
 * LLM-only gate inside persistCardsToArchive (t_2c3857d1): when
 * AI_CURATION_SKIP_ON_FAILURE is on, only LLM-curated cards
 * (curationProvider 'local' | 'gemini') may be persisted — seed cards
 * (no provider), pipeline decks, and provider-less cards are held back.
 * Flag off preserves the historical persist-everything behaviour.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-llm-persist-gate-'));
process.env.LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-llm-persist-gate-log-'));

const { filterLlmOnlyCards } = await import('../server/contentPool.js');

const ENV_KEY = 'AI_CURATION_SKIP_ON_FAILURE';
const saved = process.env[ENV_KEY];

function withFlag(value: string | undefined, fn: () => unknown): unknown {
  if (value === undefined) delete process.env[ENV_KEY];
  else process.env[ENV_KEY] = value;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = saved;
  }
}

const seedCard = { id: 'seed', metadata: {} };
const pipelineCard = { id: 'pipeline', metadata: { deckProvenance: 'riffle-pipeline' } };
const localCard = { id: 'local', metadata: { curationProvider: 'local' } };
const geminiCard = { id: 'gemini', metadata: { curationProvider: 'gemini' } };
const deterministicCard = { id: 'deterministic', metadata: { curationProvider: 'deterministic' } };

test('flag on: only local/gemini cards sync; seed, pipeline and deterministic are held back', () => {
  withFlag('true', () => {
    assert.deepEqual(
      filterLlmOnlyCards([seedCard, pipelineCard, deterministicCard, localCard, geminiCard]).map((c) => c.id),
      ['local', 'gemini'],
    );
    // The brief's exact trio.
    assert.deepEqual(filterLlmOnlyCards([seedCard, pipelineCard, localCard]), [localCard]);
  });
});

test('flag on: pipeline deck held back even if it carries an LLM provider', () => {
  withFlag('true', () => {
    const pipelineGemini = { id: 'pipeline-gemini', metadata: { deckProvenance: 'riffle-pipeline', curationProvider: 'gemini' } };
    assert.deepEqual(filterLlmOnlyCards([pipelineGemini, localCard]), [localCard]);
  });
});

test('flag off / unset: all cards pass through unchanged', () => {
  for (const value of ['false', undefined] as const) {
    withFlag(value, () => {
      const all = [seedCard, pipelineCard, deterministicCard, localCard, geminiCard];
      assert.deepEqual(filterLlmOnlyCards(all), all);
    });
  }
});
