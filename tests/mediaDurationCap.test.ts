/**
 * e11s01 — Hard video-duration policy at the shared choke point.
 *
 * Spec: specs/tech-architecture/media-video-policy.md §3A (R1) + §7 decisions.
 * R1 (strict, approved 2026-12-09): a video candidate is rejected when its
 * duration is UNKNOWN or OVER the cap. Unknown used to pass silently, which is
 * how multi-hour Commons documentaries reached the feed.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { gateAndScore, passHardGates } from '../server/mediaScoring.js';
import { parseCommonsLength } from '../server/mediaSources/commons.js';
import { parseArchiveLength } from '../server/mediaSources/archive.js';
import { youtubeCuratedAdapter } from '../server/mediaSources/youtubeCurated.js';
import { parseYouTubeIsoDuration } from '../server/mediaSources/youtube.js';
import { fetchArticleMedia } from '../server/articleMedia.js';
import { computeVisualScore, videoCardTargetS } from '../server/mediaScoring.js';
import { galleryFromArticleMedia, galleryToSeedCandidates } from '../server/contentPool.js';
import fs from 'fs';
import path from 'path';
import { MediaCandidate, TopicProfile } from '../server/types.js';

const topic: TopicProfile = {
  title: 'Steam engine test',
  category: 'History',
  clean: 'steam engine',
  tokens: ['steam', 'engine'],
  aliases: [],
};

function video(partial: Partial<MediaCandidate> = {}): MediaCandidate {
  return {
    source: 'commons',
    tier: 1,
    kind: 'video',
    url: 'https://upload.wikimedia.org/test.webm',
    width: 1280,
    height: 720,
    title: 'steam engine运转',
    license: 'CC0',
    attribution: 'test',
    features: { relevance: 1, quality: 0.8, visual: 0.5 },
    provenance: { query: 'steam engine', rung: 0, rank: 0 },
    keys: ['https://upload.wikimedia.org/test.webm'],
    ...partial,
  };
}

function image(partial: Partial<MediaCandidate> = {}): MediaCandidate {
  return video({
    kind: 'image',
    tier: 4,
    url: 'https://upload.wikimedia.org/test.jpg',
    license: 'CC BY-SA 4.0',
    ...partial,
  });
}

test('R1: a video with an UNKNOWN duration is rejected (strict, §7 2026-12-09)', () => {
  const gate = passHardGates(video());
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'duration');
});

test('R1: a video over the 600s cap is rejected with reason duration', () => {
  const gate = passHardGates(video({ durationSec: 3600 }));
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'duration');
});

test('R1: a video at exactly the cap (600s) passes', () => {
  const gate = passHardGates(video({ durationSec: 600 }));
  assert.equal(gate.ok, true);
});

test('R1: a short video with a known duration passes', () => {
  const gate = passHardGates(video({ durationSec: 45 }));
  assert.equal(gate.ok, true);
});

test('R1: MEDIA_VIDEO_MAX_DURATION_S is the canonical cap override', () => {
  process.env.MEDIA_VIDEO_MAX_DURATION_S = '120';
  try {
    assert.equal(passHardGates(video({ durationSec: 300 })).ok, false, '300s > 120s cap');
    assert.equal(passHardGates(video({ durationSec: 90 })).ok, true, '90s <= 120s cap');
    // Unknown duration is still rejected under the tightened cap.
    assert.equal(passHardGates(video()).ok, false);
  } finally {
    delete process.env.MEDIA_VIDEO_MAX_DURATION_S;
  }
});

test('R1: YOUTUBE_MAX_DURATION_S is honored as a deprecated fallback alias', () => {
  delete process.env.MEDIA_VIDEO_MAX_DURATION_S;
  process.env.YOUTUBE_MAX_DURATION_S = '60';
  try {
    assert.equal(passHardGates(video({ durationSec: 120 })).ok, false, '120s > 60s alias cap');
    assert.equal(passHardGates(video({ durationSec: 30 })).ok, true);
  } finally {
    delete process.env.YOUTUBE_MAX_DURATION_S;
  }
});

test('R1: the canonical var wins when both are set', () => {
  process.env.MEDIA_VIDEO_MAX_DURATION_S = '100';
  process.env.YOUTUBE_MAX_DURATION_S = '600';
  try {
    assert.equal(passHardGates(video({ durationSec: 300 })).ok, false, 'canonical 100s wins over alias 600s');
  } finally {
    delete process.env.MEDIA_VIDEO_MAX_DURATION_S;
    delete process.env.YOUTUBE_MAX_DURATION_S;
  }
});

test('R1: images are unaffected — no dimensions and no duration still pass', () => {
  const gate = passHardGates(image({ width: undefined, height: undefined }));
  assert.equal(gate.ok, true);
});

test('R1: gateAndScore drops unknown-duration videos end to end', () => {
  const good = gateAndScore([video({ durationSec: 40 }), image()], topic, { judge: false });
  assert.equal(good.length, 2);
  const filtered = gateAndScore([video(), image()], topic, { judge: false });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].kind, 'image');
});

// --- Task 3: Commons extmetadata.Length parsing (R3) -------------------------

test('parseCommonsLength: plain seconds (the Commons video norm)', () => {
  assert.equal(parseCommonsLength('1500.24'), 1500);
  assert.equal(parseCommonsLength('45'), 45);
});

test('parseCommonsLength: colon clock formats', () => {
  assert.equal(parseCommonsLength('25:00'), 1500);
  assert.equal(parseCommonsLength('1:02:03'), 3723);
});

test('parseCommonsLength: malformed / absent input is undefined (R1 then rejects)', () => {
  assert.equal(parseCommonsLength(undefined), undefined);
  assert.equal(parseCommonsLength(''), undefined);
  assert.equal(parseCommonsLength('about a quarter hour'), undefined);
  assert.equal(parseCommonsLength('-5'), undefined);
});

// --- Task 4: Internet Archive per-file length parsing (R3) ------------------

test('parseArchiveLength: numeric-string seconds (the archive.org norm)', () => {
  assert.equal(parseArchiveLength('1500.5'), 1500);
  assert.equal(parseArchiveLength('45'), 45);
  assert.equal(parseArchiveLength(3723), 3723); // some rows carry numbers
});

test('parseArchiveLength: malformed / absent input is undefined (R1 then rejects)', () => {
  assert.equal(parseArchiveLength(undefined), undefined);
  assert.equal(parseArchiveLength(''), undefined);
  assert.equal(parseArchiveLength('0:25'), undefined); // archive uses seconds only
  assert.equal(parseArchiveLength('-10'), undefined);
  assert.equal(parseArchiveLength('NaN'), undefined);
});

// --- Task 5: curated YouTube durations (R3) ---------------------------------

test('parseYouTubeIsoDuration: exact ISO-8601 seconds', () => {
  assert.equal(parseYouTubeIsoDuration('PT2M30S'), 150);
  assert.equal(parseYouTubeIsoDuration('PT1H4M5S'), 3845);
  assert.equal(parseYouTubeIsoDuration('PT45S'), 45);
});

test('parseYouTubeIsoDuration: absent / bucket strings are not finite (strict R1 rejects)', () => {
  assert.equal(parseYouTubeIsoDuration(''), Infinity);
  assert.equal(parseYouTubeIsoDuration('short'), Infinity); // a bucket, not a duration
  assert.equal(parseYouTubeIsoDuration('long'), Infinity);
});

test('curated videos without a declared durationSec are NOT served (the ?? 0 bug)', async () => {
  const dir = process.env.DATA_DIR || '/tmp/riffle-test-data';
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'youtubeSources.json'),
    JSON.stringify({
      videos: [
        { id: 'aaaaaaaaaaa', title: 'steam engine explainer', channel: 'Test Channel', license: 'CC BY', topics: ['steam engine'] },
        { id: 'bbbbbbbbbbb', title: 'steam engine in 60 seconds', channel: 'Test Channel', license: 'CC BY', topics: ['steam engine'], durationSec: 58 },
      ],
      channels: [],
    })
  );
  const out = await youtubeCuratedAdapter.search(topic, { signal: new AbortController().signal, rungsLeft: 2 });
  const ids = out.map((c) => c.youtubeVideoId);
  assert.ok(!ids.includes('aaaaaaaaaaa'), 'entry without durationSec must be rejected');
  assert.ok(ids.includes('bbbbbbbbbbb'), 'entry with a known short duration is served');
});

// --- Task 6: the ungated fact-video path (critic BLOCKER 1) ------------------

test('fetchArticleMedia parses extmetadata.Length into ArticleMediaItem.durationSec', async (t) => {
  const origFetch = globalThis.fetch;
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes('action=parse')) {
      return json({
        parse: {
          text:
            '<h2 id="History">History</h2><p><a href="/wiki/File:Test_clip.ogv" title="File:Test clip.ogv">clip</a> ' +
            '<a href="/wiki/File:Test_photo.jpg" title="File:Test photo.jpg">photo</a></p>',
        },
      });
    }
    if (url.includes('imageinfo')) {
      return json({
        query: {
          pages: [
            {
              title: 'File:Test clip.ogv',
              imageinfo: [
                {
                  url: 'https://upload.wikimedia.org/test_clip.ogv',
                  mime: 'video/ogg',
                  width: 1280,
                  height: 720,
                  extmetadata: { LicenseShortName: { value: 'CC0' }, Length: { value: '1500.5' } },
                },
              ],
            },
            {
              title: 'File:Test photo.jpg',
              imageinfo: [
                { url: 'https://upload.wikimedia.org/test_photo.jpg', mime: 'image/jpeg', width: 1024, height: 768, extmetadata: { LicenseShortName: { value: 'CC0' } } },
              ],
            },
          ],
        },
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;

  const items = await fetchArticleMedia('Test article');
  const clip = items.find((i) => i.type === 'video');
  const photo = items.find((i) => i.type === 'image');
  assert.ok(clip, 'video item present');
  assert.equal(clip!.durationSec, 1500);
  assert.equal(photo!.durationSec, undefined);
});

test('galleryFromArticleMedia drops video items without a parsable length', () => {
  const items = [
    { filename: 'mystery_clip', url: 'https://upload.wikimedia.org/m.ogv', thumbUrl: 'https://upload.wikimedia.org/m.ogv', mime: 'video/ogg', type: 'video' as const, section: '', license: 'CC0', showInGallery: false },
    { filename: 'known_clip', url: 'https://upload.wikimedia.org/k.ogv', thumbUrl: 'https://upload.wikimedia.org/k.ogv', mime: 'video/ogg', type: 'video' as const, section: '', license: 'CC0', showInGallery: false, durationSec: 45 },
    { filename: 'photo', url: 'https://upload.wikimedia.org/p.jpg', thumbUrl: 'https://upload.wikimedia.org/p.jpg', mime: 'image/jpeg', type: 'image' as const, section: '', license: 'CC0', showInGallery: true },
  ];
  const gallery = galleryFromArticleMedia(items);
  assert.equal(gallery.length, 2, 'unknown-duration video dropped, known video + image kept');
  assert.ok(gallery.some((g) => g.kind === 'video' && g.filename === 'known_clip'));
  assert.ok(!gallery.some((g) => g.filename === 'mystery_clip'));
});

test('galleryFromArticleMedia drops videos with a KNOWN over-cap length (R1 cap, not just unknown)', () => {
  // BUG-2026-12-10T02-29-50Z: the filter used to accept any parsable length,
  // so a 39-minute article video flowed straight onto fact cards.
  const items = [
    { filename: 'long_doc', url: 'https://upload.wikimedia.org/l.ogv', thumbUrl: 'https://upload.wikimedia.org/l.ogv', mime: 'video/ogg', type: 'video' as const, section: '', license: 'CC0', showInGallery: false, durationSec: 1500 },
    { filename: 'ok_clip', url: 'https://upload.wikimedia.org/k.ogv', thumbUrl: 'https://upload.wikimedia.org/k.ogv', mime: 'video/ogg', type: 'video' as const, section: '', license: 'CC0', showInGallery: false, durationSec: 45 },
    { filename: 'photo', url: 'https://upload.wikimedia.org/p.jpg', thumbUrl: 'https://upload.wikimedia.org/p.jpg', mime: 'image/jpeg', type: 'image' as const, section: '', license: 'CC BY-SA 4.0', showInGallery: true },
  ];
  const gallery = galleryFromArticleMedia(items);
  assert.ok(!gallery.some((g) => g.kind === 'video' && g.filename === 'long_doc'), 'over-cap video must be dropped');
  assert.ok(gallery.some((g) => g.kind === 'video' && g.filename === 'ok_clip'), 'in-cap video kept');
  assert.ok(gallery.some((g) => g.kind === 'image' && g.filename === 'photo'), 'images unaffected');
});

test('galleryToSeedCandidates carries durationSec so gateAndScore can enforce R1', () => {
  const items = [
    { filename: 'known_clip', url: 'https://upload.wikimedia.org/k.ogv', thumbUrl: 'https://upload.wikimedia.org/k.ogv', mime: 'video/ogg', type: 'video' as const, section: '', license: 'CC0', showInGallery: false, durationSec: 45 },
  ];
  const cands = galleryToSeedCandidates(items);
  assert.equal(cands.length, 1);
  assert.equal(cands[0].durationSec, 45);
  assert.equal(cands[0].kind, 'video');
});

// --- Task 9: target-driven visual-score ladder (e11s01-9) --------------------

function videoCandidate(durationSec?: number) {
  return {
    source: 'commons',
    tier: 1,
    kind: 'video',
    url: 'https://upload.wikimedia.org/calm-sea.webm',
    title: 'calm sea at dawn',
    categories: [],
    keys: [],
    features: { relevance: 0.5, quality: 0.5 },
    provenance: { query: 'q', rung: 0, rank: 0 },
    ...(durationSec !== undefined ? { durationSec } : {}),
  } as unknown as MediaCandidate;
}

test('videoCardTargetS: MEDIA_VIDEO_CARD_TARGET_S drives the ladder, default 120', () => {
  const prev = process.env.MEDIA_VIDEO_CARD_TARGET_S;
  delete process.env.MEDIA_VIDEO_CARD_TARGET_S;
  assert.equal(videoCardTargetS(), 120);
  process.env.MEDIA_VIDEO_CARD_TARGET_S = '60';
  assert.equal(videoCardTargetS(), 60);
  if (prev === undefined) delete process.env.MEDIA_VIDEO_CARD_TARGET_S;
  else process.env.MEDIA_VIDEO_CARD_TARGET_S = prev;
});

test('computeVisualScore: duration ladder is target-driven and non-stacking', () => {
  const baseline = computeVisualScore(videoCandidate()); // no duration: neutral
  // <= 90 s keeps the card-friendly bonus.
  assert.equal(computeVisualScore(videoCandidate(90)), Math.min(1, baseline + 0.1));
  assert.equal(computeVisualScore(videoCandidate(60)), Math.min(1, baseline + 0.1));
  // At target: no penalty. Between target and 2x target: -0.1 (the old hard
  // 300 s rule is gone — the ladder is target-driven).
  assert.equal(computeVisualScore(videoCandidate(120)), baseline);
  assert.equal(computeVisualScore(videoCandidate(200)), baseline - 0.1);
  // Above target, up to 2x target: -0.1.
  assert.equal(computeVisualScore(videoCandidate(121)), baseline - 0.1);
  assert.equal(computeVisualScore(videoCandidate(240)), baseline - 0.1);
  // Above 2x target: -0.2, NOT -0.3 (bands do not stack).
  assert.equal(computeVisualScore(videoCandidate(241)), baseline - 0.2);
  assert.equal(computeVisualScore(videoCandidate(600)), baseline - 0.2);
});
