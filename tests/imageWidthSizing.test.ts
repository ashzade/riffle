// story: e14s01 — evidence-gated image sizing: NO-CHANGE decision, pinned.
// Baseline (specs/verifications/FIRST-LOAD-BASELINE-2026-12-31.md): rendered
// images display at 390 CSS px (1,170 device px @ DPR 3) and are served at
// 960 px — below device pixels. Rewriting Wikimedia thumbs to a smaller width
// was measured live on 2027-01-02: thumb.wikimedia.org returns 400 for
// non-pre-cached widths (720/800/1024/128/256/480/640) and 200 only for the
// pre-cached 960, so a rewrite breaks hero images. These tests pin the
// pass-through so a future rewrite cannot land without re-measuring upstream.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getProxiedImageUrl } from '../src/utils/imageProxy.js';

test('getProxiedImageUrl: Wikimedia 960px thumbs pass through unchanged', () => {
  const thumb =
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6d/Battuta-path-1325-1326.png/960px-Battuta-path-1325-1326.png';
  assert.equal(getProxiedImageUrl(thumb), `/api/proxy-image?url=${encodeURIComponent(thumb)}`);
});

test('getProxiedImageUrl: Wikimedia originals and non-Wikimedia hosts pass through unchanged', () => {
  for (const raw of [
    'https://upload.wikimedia.org/wikipedia/commons/a/a/A.jpg',
    'https://images-assets.nasa.gov/image/abc/abc~small.jpg',
    'https://i.ytimg.com/vi/abc123/hqdefault.jpg',
    'https://images.metmuseum.org/CRDImages/dp/original/DP123.jpg',
  ]) {
    assert.equal(getProxiedImageUrl(raw), `/api/proxy-image?url=${encodeURIComponent(raw)}`, raw);
  }
});

test('getProxiedImageUrl: local and data URIs still pass through', () => {
  assert.equal(getProxiedImageUrl('/images/a.jpg'), '/images/a.jpg');
  assert.equal(getProxiedImageUrl('data:image/png;base64,abc'), 'data:image/png;base64,abc');
  assert.equal(getProxiedImageUrl(), '');
});
