import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ytSlotRemaining reads the shared on-disk quota file, which other test
// files consume in parallel, so the defaults are pinned by source contract
// (same pattern as tests/interactiveMediaPriority.test.ts).
const src = readFileSync(new URL('../server/mediaSources/youtube.ts', import.meta.url), 'utf-8');

test('ADR-0019: default YouTube budget is 100, ingest share 0.85', () => {
  assert.match(src, /Math\.min\(100, Math\.round\(parsed\)\)\) : 100;/);
  assert.match(src, /Math\.max\(0, parsed\)\) : 0\.85;/);
});
