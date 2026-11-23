/**
 * The app must only ever call the two flash models the pipeline is priced and
 * measured against. These tests pin that in three ways: the resolver's own
 * behaviour, the two call sites' resolution, and a source scan that fails the
 * build if a third model name appears anywhere in shipped code.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALLOWED_MODELS,
  FLASH,
  FLASH_LITE,
  isAllowedModel,
  resolveFlashModel,
  resetModelWarnings,
} from '../server/aiModels.js';
import { getAiCurationModel } from '../server/aiCurator.js';
import { getMediaJudgeModel } from '../server/mediaJudge.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Set an env var for one test, then put it back exactly as it was. */
function withEnv(name: string, value: string | undefined, fn: () => void) {
  const had = Object.prototype.hasOwnProperty.call(process.env, name);
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    fn();
  } finally {
    if (had) process.env[name] = previous;
    else delete process.env[name];
  }
}

/** Run fn with console.warn captured, so expected pinning does not litter test output. */
function quiet(fn: () => void): string[] {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (msg?: unknown) => { lines.push(String(msg)); };
  try {
    fn();
  } finally {
    console.warn = original;
  }
  return lines;
}

test('the sanctioned pair is the two flash models, nothing else', () => {
  assert.deepEqual([...ALLOWED_MODELS].sort(), [FLASH_LITE, FLASH].sort());
  assert.ok(isAllowedModel(FLASH) && isAllowedModel(FLASH_LITE));
  for (const rejected of ['gemini-4-hydrogen', 'gemini-2.5-flash', 'gemini-pro', '']) {
    assert.equal(isAllowedModel(rejected), false, `${rejected} must not be allowed`);
  }
});

test('the app pair and the pipeline pair are the same two models', () => {
  const configPath = path.join(ROOT, 'riffle-pipeline', 'config', 'default.yaml');
  if (!fs.existsSync(configPath)) return; // pipeline checkout is optional for the app suite

  const yaml = fs.readFileSync(configPath, 'utf8');
  const scalar = (key: string) =>
    yaml.match(new RegExp(`^  ${key}:\\s*(\\S+)\\s*(?:#.*)?$`, 'm'))?.[1]?.trim();
  const listBlock = (key: string) => {
    const block = yaml.match(new RegExp(`^  ${key}:\\n((?:    - .+\\n?)+)`, 'm'));
    return block
      ? block[1].split('\n').map((line) => line.replace(/^\s*-\s*/, '').trim()).filter(Boolean)
      : [];
  };

  // The two names the pipeline asks the client to use.
  assert.deepEqual(
    [scalar('flash_model'), scalar('pro_model')].sort(),
    [...ALLOWED_MODELS].sort(),
    'the app and the pipeline must call the same models, or the cost table measures nothing',
  );

  // Nothing outside them may be tried as a fallback or carry a price.
  for (const model of listBlock('model_fallbacks')) {
    assert.ok(ALLOWED_MODELS.includes(model), `pipeline fallback ${model} is not an app model`);
  }
  const priced = (yaml.match(/^  cost_per_mtoken:\n((?:    [^\n]+\n?)+)/m)?.[1] || '')
    .split('\n')
    .map((line) => line.split(':')[0].trim())
    .filter(Boolean);
  assert.deepEqual(
    priced.sort(),
    [...ALLOWED_MODELS].sort(),
    'every priced model must be callable and every callable model must be priced',
  );
});

test('resolveFlashModel keeps allowed names, pins everything else', () => {
  resetModelWarnings();
  assert.equal(resolveFlashModel(undefined, FLASH, 'X'), FLASH, 'unset falls back');
  assert.equal(resolveFlashModel('   ', FLASH, 'X'), FLASH, 'blank falls back');
  assert.equal(resolveFlashModel(FLASH_LITE, FLASH, 'X'), FLASH_LITE, 'in-pair override wins');
  const warnings = quiet(() => {
    assert.equal(resolveFlashModel('gemini-4-hydrogen', FLASH, 'X'), FLASH, 'off-list name is pinned');
  });
  assert.equal(warnings.length, 1, 'and it says so, once');
});

test('a pinned model is reported once per name, not once per call', () => {
  resetModelWarnings();
  const warnings = quiet(() => {
    resolveFlashModel('gemini-4-hydrogen', FLASH, 'AI_CURATION_MODEL');
    resolveFlashModel('gemini-4-hydrogen', FLASH, 'AI_CURATION_MODEL');
    resolveFlashModel('gemini-9-phantom', FLASH, 'AI_CURATION_MODEL');
  });
  assert.equal(warnings.length, 2, 'one warning per distinct bad value');
  assert.match(warnings[0], /AI_CURATION_MODEL="gemini-4-hydrogen"/);
});

test('snippet curation resolves to a flash model whatever .env says', () => {
  resetModelWarnings();
  withEnv('AI_CURATION_MODEL', 'gemini-4-hydrogen', () => {
    const warnings = quiet(() => assert.equal(getAiCurationModel(), FLASH));
    assert.equal(warnings.length, 1, 'a pinned curation model is visible in the log');
  });
  withEnv('AI_CURATION_MODEL', FLASH_LITE, () => {
    assert.equal(getAiCurationModel(), FLASH_LITE, 'deliberately downgrading is allowed');
  });
  withEnv('AI_CURATION_MODEL', undefined, () => {
    assert.equal(getAiCurationModel(), FLASH, 'the default is the stronger flash');
  });
});

test('the media judge resolves to a flash model and defaults to the cheap one', () => {
  resetModelWarnings();
  withEnv('MEDIA_JUDGE_MODEL', 'gemini-4-hydrogen', () => {
    quiet(() => assert.equal(getMediaJudgeModel(), FLASH_LITE));
  });
  withEnv('MEDIA_JUDGE_MODEL', undefined, () => {
    assert.equal(getMediaJudgeModel(), FLASH_LITE, 'a relevance tie-break is not a prose job');
  });
});

test('no shipped source names a model outside the pair', () => {
  const dirs = ['server', 'src', 'scripts'];
  const offenders: string[] = [];
  const seen = new Set<string>();

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name)) continue;
      // Tests legitimately name bogus models to prove they are rejected.
      if (/\.test\.(ts|tsx)$/.test(entry.name)) continue;
      const text = fs.readFileSync(full, 'utf8');
      for (const match of text.matchAll(/gemini-[0-9][a-zA-Z0-9._-]*/g)) {
        if (!ALLOWED_MODELS.includes(match[0]) && !seen.has(`${full}:${match[0]}`)) {
          seen.add(`${full}:${match[0]}`);
          offenders.push(`${path.relative(ROOT, full)} → ${match[0]}`);
        }
      }
    }
  };

  for (const dir of dirs) {
    if (fs.existsSync(path.join(ROOT, dir))) walk(path.join(ROOT, dir));
  }
  assert.deepEqual(offenders, [], `unpriced models in shipped code:\n${offenders.join('\n')}`);
});
