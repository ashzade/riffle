// story: e14s01 — first-load prefetch window and batch sizes (plan Gate 2).
// Baseline (specs/verifications/FIRST-LOAD-BASELINE-2026-12-31.md): idle
// scrollHeight grew 3,376 -> 11,816 px because the threshold-3 prefetch
// effect fires with only 2 warm-start topics, before the boot batch lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

test('PREFETCH_TOPIC_THRESHOLD is 3 (prefetch ahead of the end-of-feed slide)', () => {
  const fc = read('src/components/FeedContainer.tsx');
  assert.match(fc, /^const PREFETCH_TOPIC_THRESHOLD = 3;$/m);
});

test('prefetch triggers require at least 4 topics (boot floor stays App-owned)', () => {
  const fc = read('src/components/FeedContainer.tsx');
  // Active-index effect
  assert.match(fc, /activeTopicIndex >= 0 &&\s*\n\s*topics\.length >= 4/);
  // Scroll handler
  assert.match(fc, /if \(topics\.length >= 4 && topicIndex >= currentLength - PREFETCH_TOPIC_THRESHOLD\)/);
  // End-of-deck TopicRow callback
  assert.match(fc, /topics\.length >= 4 &&\s*\n\s*\(totalCardsRemaining <= PREFETCH_CARD_THRESHOLD/);
});

test('TARGET_BATCH_SIZE is a module-scope constant of 6', () => {
  const app = read('src/App.tsx');
  assert.match(app, /^export const TARGET_BATCH_SIZE = 6;$/m);
  assert.ok(!app.includes('const TARGET_BATCH_SIZE = 4;'), 'old smaller batch size must be gone');
});

test('boot batch fetches 6 topics (initial and retry), not 10', () => {
  const app = read('src/App.tsx');
  assert.equal((app.match(/,\s*\n?\s*BOOT_BATCH_SIZE,/g) ?? []).length, 2);
  assert.match(app, /^export const BOOT_BATCH_SIZE = 6;$/m);
});
