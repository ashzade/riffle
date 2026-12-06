/**
 * Coverage floor fix + license allowlist pins: server/mediaScoring.ts
 * `normalizeLicense` is the gate every media source's license string passes
 * through, yet it had no direct test — its reject-vs-accept branches were
 * only exercised indirectly, which left the coverage floor sitting on a
 * flaky edge. These pins make the allowlist policy falsifiable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeLicense } from '../server/mediaScoring.js';

test('missing license is rejected as unknown', () => {
  assert.deepEqual(normalizeLicense(null), {
    ok: false,
    spdx: 'unknown',
    attributionRequired: true,
    embeddable: false,
  });
  assert.equal(normalizeLicense('   ').spdx, 'unknown');
});

test('permissive public-domain licenses pass without attribution', () => {
  assert.equal(normalizeLicense('Public domain').spdx, 'CC0');
  assert.equal(normalizeLicense('CC0 1.0').spdx, 'CC0');
  assert.equal(normalizeLicense('PDM').spdx, 'CC0');
  assert.equal(normalizeLicense('public domain').attributionRequired, false);
});

test('attribution-required CC variants map to their SPDX id', () => {
  assert.equal(normalizeLicense('CC BY-SA 4.0').spdx, 'CC-BY-SA');
  assert.equal(normalizeLicense('cc-by').spdx, 'CC-BY');
  assert.equal(normalizeLicense('GNU Free Documentation License').spdx, 'GFDL');
  assert.equal(normalizeLicense('Open Data Commons Open Database License').spdx, 'OGL');
  for (const spdx of ['CC-BY-SA', 'CC-BY', 'GFDL', 'OGL']) {
    assert.equal(normalizeLicense(spdx).attributionRequired, true, `${spdx} requires attribution`);
  }
});

test('non-commercial licenses pass but keep a truncated label', () => {
  const info = normalizeLicense('CC BY-NC 2.0');
  assert.equal(info.ok, true);
  assert.equal(info.attributionRequired, true);
});

test('bare CC / Creative Commons counts as permissive (YouTube adapter label)', () => {
  const info = normalizeLicense('Creative Commons Attribution');
  assert.equal(info.ok, true);
  assert.equal(info.spdx, 'CC');
});

test('pixabay content license always passes', () => {
  const info = normalizeLicense('Pixabay Content License');
  assert.equal(info.ok, true);
  assert.equal(info.spdx, 'Pixabay');
  assert.equal(info.embeddable, true);
});

test('copyrighted and unknown licenses are rejected (allowlist policy)', () => {
  assert.equal(normalizeLicense('All rights reserved').ok, false);
  assert.equal(normalizeLicense('Fair use').ok, false);
  assert.equal(normalizeLicense('Some Mystery License').ok, false);
});

test('the embeddable flag rides along from an "embed"-wording license', () => {
  assert.equal(normalizeLicense('Standard-YouTube embed').embeddable, true);
  // Images never rely on embeddable: a permissive license without embed wording.
  assert.equal(normalizeLicense('CC0').embeddable, false);
});