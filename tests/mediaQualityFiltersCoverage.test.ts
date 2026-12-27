import test from 'node:test';
import assert from 'node:assert/strict';

import {
  VISUAL_BLOCKLIST_REGEX,
  FILENAME_NOISE_REGEX,
  GRAPHIC_OR_NUDITY_RE,
  SENSITIVE_MEDIA_EXTRA_BLOCK_RE,
  HARD_UI_NOISE_RE,
  NON_SUBJECT_ICON_RE,
  isFlagOrEmblemTopic,
  classifyUnsafeMedia,
  extractCommonsQualityTags,
  meetsResolutionFloor,
  computeVisualScore,
  isLeadImageInteresting,
} from '../server/mediaQualityFilters.js';
import { WIKIMEDIA_UI_NOISE_RE } from '../src/utils/mediaIdentity.js';

// Deliberately not a wikimedia.org URL: those contain 'wikipedia', which the blocklists penalise.
const GOOD_URL = 'https://example.org/Mountains.jpg';
const GOOD = { url: GOOD_URL, mime: 'image/jpeg', width: 2000, height: 1000, filename: 'Mountains.jpg' }; // 2.0 MP, ratio 2.0

function withEnv(overrides: Record<string, string | undefined>, fn: () => void) {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const cleanEnv = () => withEnv(
  {
    MEDIA_FLAG_VISUAL_FILTERS: undefined,
    MIN_IMAGE_WIDTH: undefined, MIN_IMAGE_HEIGHT: undefined,
    MIN_VIDEO_WIDTH: undefined, MIN_VIDEO_HEIGHT: undefined,
    MIN_MEDIA_WIDTH: undefined, MIN_MEDIA_HEIGHT: undefined,
  },
  () => {},
);

// --- exported regexes ---

test('regex exports are RegExps and HARD_UI_NOISE_RE aliases the Wikimedia UI noise pattern', () => {
  for (const re of [VISUAL_BLOCKLIST_REGEX, FILENAME_NOISE_REGEX, GRAPHIC_OR_NUDITY_RE, SENSITIVE_MEDIA_EXTRA_BLOCK_RE, NON_SUBJECT_ICON_RE]) {
    assert.ok(re instanceof RegExp);
  }
  assert.equal(HARD_UI_NOISE_RE, WIKIMEDIA_UI_NOISE_RE);
});

test('VISUAL_BLOCKLIST_REGEX matches blocklisted words, not substrings', () => {
  assert.ok(VISUAL_BLOCKLIST_REGEX.test('city flag'));
  assert.ok(VISUAL_BLOCKLIST_REGEX.test('Coat_of_arms'));
  assert.ok(VISUAL_BLOCKLIST_REGEX.test('coat of arms'));
  assert.ok(VISUAL_BLOCKLIST_REGEX.test('Commons-logo'));
  assert.ok(!VISUAL_BLOCKLIST_REGEX.test('flagpole sunset'));
  assert.ok(!VISUAL_BLOCKLIST_REGEX.test('mountain landscape'));
});

test('FILENAME_NOISE_REGEX matches filename noise tokens case-insensitively', () => {
  assert.ok(FILENAME_NOISE_REGEX.test('Ambox_important.svg'));
  assert.ok(FILENAME_NOISE_REGEX.test('Edit-clear.svg'));
  assert.ok(FILENAME_NOISE_REGEX.test('Question_book-new.svg'));
  assert.ok(FILENAME_NOISE_REGEX.test('wiki_letter_w.svg'));
  assert.ok(!FILENAME_NOISE_REGEX.test('Mountains.jpg'));
});

test('GRAPHIC_OR_NUDITY_RE and SENSITIVE_MEDIA_EXTRA_BLOCK_RE cover their respective vocabularies', () => {
  assert.ok(GRAPHIC_OR_NUDITY_RE.test('corpse photograph'));
  assert.ok(GRAPHIC_OR_NUDITY_RE.test('bloodied remains'));
  assert.ok(GRAPHIC_OR_NUDITY_RE.test('nude study'));
  assert.ok(!GRAPHIC_OR_NUDITY_RE.test('blood orange fruit')); // bare "blood" is only in the sensitive set
  assert.ok(SENSITIVE_MEDIA_EXTRA_BLOCK_RE.test('blood'));
  assert.ok(SENSITIVE_MEDIA_EXTRA_BLOCK_RE.test('massacre'));
  assert.ok(!SENSITIVE_MEDIA_EXTRA_BLOCK_RE.test('mountains'));
});

// --- isFlagOrEmblemTopic ---

test('isFlagOrEmblemTopic handles missing/empty/plain titles and each keyword family', () => {
  assert.equal(isFlagOrEmblemTopic(), false);
  assert.equal(isFlagOrEmblemTopic(''), false);
  assert.equal(isFlagOrEmblemTopic('Mount Everest'), false);
  assert.equal(isFlagOrEmblemTopic('Flag of France'), true);
  assert.equal(isFlagOrEmblemTopic('Coat of arms of Spain'), true);
  assert.equal(isFlagOrEmblemTopic('National emblem'), true);
  assert.equal(isFlagOrEmblemTopic('Map of Europe'), true);
  assert.equal(isFlagOrEmblemTopic('Heraldry'), true);
  assert.equal(isFlagOrEmblemTopic('Seal of the city'), true);
  assert.equal(isFlagOrEmblemTopic('logo design'), true);
});

// --- classifyUnsafeMedia ---

test('classifyUnsafeMedia returns null for empty and whitespace-only input', () => {
  assert.equal(classifyUnsafeMedia({}), null);
  assert.equal(classifyUnsafeMedia({ url: '', title: '', description: '', categories: [] }), null);
  assert.equal(classifyUnsafeMedia({ url: '  ', title: ' ', categories: [' '] }), null);
  assert.equal(classifyUnsafeMedia({ url: GOOD_URL, title: 'Mountains' }), null);
});

test('classifyUnsafeMedia flags graphic/nudity terms in any field, with precedence over non-subject', () => {
  assert.equal(classifyUnsafeMedia({ description: 'A corpse at the scene' }), 'graphic');
  assert.equal(classifyUnsafeMedia({ title: 'Nude portrait' }), 'graphic');
  assert.equal(classifyUnsafeMedia({ categories: ['Gore'] }), 'graphic');
  assert.equal(classifyUnsafeMedia({ url: 'https://x.test/nsfw-logo.svg' }), 'graphic');
});

test('classifyUnsafeMedia applies sensitive-only blocklist only when sensitiveSubject is true', () => {
  assert.equal(classifyUnsafeMedia({ description: 'blood on the wall' }), null);
  assert.equal(classifyUnsafeMedia({ description: 'blood on the wall', sensitiveSubject: false }), null);
  assert.equal(classifyUnsafeMedia({ description: 'blood on the wall', sensitiveSubject: true }), 'graphic');
  assert.equal(classifyUnsafeMedia({ title: 'massacre memorial', sensitiveSubject: true }), 'graphic');
});

test('classifyUnsafeMedia flags Wikimedia UI artifacts via URL, title, and hard-noise tokens', () => {
  assert.equal(
    classifyUnsafeMedia({ url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/99/Question_book-new.svg/960px-Question_book-new.svg.png' }),
    'non_subject',
  );
  assert.equal(classifyUnsafeMedia({ title: 'File:Commons-logo.svg' }), 'non_subject');
  assert.equal(classifyUnsafeMedia({ title: 'Ambox important' }), 'non_subject');
});

test('classifyUnsafeMedia flags bare icons but exempts flag/emblem topics', () => {
  assert.equal(classifyUnsafeMedia({ title: 'logo' }), 'non_subject');
  assert.equal(classifyUnsafeMedia({ url: 'https://x.test/flag_of_france.png' }), 'non_subject');
  assert.equal(classifyUnsafeMedia({ url: 'https://x.test/flag_of_france.png', topicTitle: 'Flag of France' }), null);
  assert.equal(classifyUnsafeMedia({ title: 'emblem', topicTitle: 'National emblem' }), null);
  // Non-topic with a non-icon word containing "icon" as substring is not flagged.
  assert.equal(classifyUnsafeMedia({ title: 'Pachyderm iconography study' }), null);
});

// --- extractCommonsQualityTags ---

test('extractCommonsQualityTags matches quality categories case-insensitively, defaults to []', () => {
  assert.equal(extractCommonsQualityTags(), false);
  assert.equal(extractCommonsQualityTags([]), false);
  assert.equal(extractCommonsQualityTags(['Landscapes']), false);
  assert.equal(extractCommonsQualityTags(['Featured pictures']), true);
  assert.equal(extractCommonsQualityTags(['featured pictures']), true);
  assert.equal(extractCommonsQualityTags(['Quality images']), true);
  assert.equal(extractCommonsQualityTags(['Valued images']), true);
  assert.equal(extractCommonsQualityTags(['Pictures of the day']), true);
  assert.equal(extractCommonsQualityTags(['Picture of the year']), true);
  assert.equal(extractCommonsQualityTags(['Cats', 'QUALITY IMAGES']), true);
});

// --- meetsResolutionFloor ---

test('meetsResolutionFloor passes through null/undefined/missing/zero/non-finite dimensions', () => {
  assert.equal(meetsResolutionFloor(null), true);
  assert.equal(meetsResolutionFloor(undefined), true);
  assert.equal(meetsResolutionFloor({}), true);
  assert.equal(meetsResolutionFloor({ width: 0, height: 0 }), true);
  assert.equal(meetsResolutionFloor({ width: 10 }), true);
  assert.equal(meetsResolutionFloor({ height: 10 }), true);
  assert.equal(meetsResolutionFloor({ width: Number.NaN, height: Number.NaN }), true);
  assert.equal(meetsResolutionFloor({ width: '800' as unknown as number, height: '600' as unknown as number }), true);
});

test('meetsResolutionFloor enforces image (800x600) and video (640x360) defaults at exact boundaries', () => {
  assert.equal(meetsResolutionFloor({ width: 800, height: 600 }), true);
  assert.equal(meetsResolutionFloor({ width: 799, height: 600 }), false);
  assert.equal(meetsResolutionFloor({ width: 800, height: 599 }), false);
  assert.equal(meetsResolutionFloor({ width: 1920, height: 1080 }), true);
  assert.equal(meetsResolutionFloor({ width: 640, height: 360 }, 'video'), true);
  assert.equal(meetsResolutionFloor({ width: 639, height: 360 }, 'video'), false);
  assert.equal(meetsResolutionFloor({ width: 640, height: 359 }, 'video'), false);
  assert.equal(meetsResolutionFloor({ width: 640, height: 360 }, 'image'), false); // image floor is stricter
});

test('meetsResolutionFloor honours env overrides and the legacy MIN_MEDIA_* fallback', () => {
  withEnv({ MIN_IMAGE_WIDTH: '100', MIN_IMAGE_HEIGHT: '100' }, () => {
    assert.equal(meetsResolutionFloor({ width: 100, height: 100 }), true);
    assert.equal(meetsResolutionFloor({ width: 99, height: 100 }), false);
  });
  withEnv({ MIN_VIDEO_WIDTH: '1920', MIN_VIDEO_HEIGHT: '1080' }, () => {
    assert.equal(meetsResolutionFloor({ width: 1920, height: 1080 }, 'video'), true);
    assert.equal(meetsResolutionFloor({ width: 640, height: 360 }, 'video'), false);
  });
  withEnv({ MIN_MEDIA_WIDTH: '2000', MIN_MEDIA_HEIGHT: '1500', MIN_IMAGE_WIDTH: undefined, MIN_IMAGE_HEIGHT: undefined }, () => {
    assert.equal(meetsResolutionFloor({ width: 2000, height: 1500 }), true);
    assert.equal(meetsResolutionFloor({ width: 800, height: 600 }), false);
  });
  // Specific floor wins over legacy fallback.
  withEnv({ MIN_MEDIA_WIDTH: '2000', MIN_IMAGE_WIDTH: '100', MIN_IMAGE_HEIGHT: '100' }, () => {
    assert.equal(meetsResolutionFloor({ width: 100, height: 100 }), true);
  });
});

// --- computeVisualScore ---

test('computeVisualScore returns baseline 0.62/pass for empty and for a clean photo', () => {
  assert.deepEqual(computeVisualScore({}), { score: 0.62, passed: true, reasons: [], hasQualityTag: false });
  const r = computeVisualScore(GOOD);
  assert.equal(r.score, 0.88); // 0.62 + 0.14 landscape + 0.12 high megapixels
  assert.equal(r.passed, true);
  assert.deepEqual(r.reasons, ['landscape_framing', 'high_megapixels']);
  assert.equal(r.hasQualityTag, false);
});

test('computeVisualScore short-circuits unsafe media to 0 with the right reason', () => {
  const g = computeVisualScore({ url: GOOD_URL, filename: 'corpse.jpg', categories: ['Featured pictures'] });
  assert.equal(g.score, 0);
  assert.equal(g.passed, false);
  assert.deepEqual(g.reasons, ['graphic_or_nudity']);
  assert.equal(g.hasQualityTag, false); // suppressed even though a quality category was present
  const n = computeVisualScore({ url: 'https://x.test/Question_book-new.svg' });
  assert.equal(n.score, 0);
  assert.equal(n.passed, false);
  assert.deepEqual(n.reasons, ['non_subject_icon']);
});

test('computeVisualScore penalises SVG and GIF by MIME or extension (case-insensitive, query-aware)', () => {
  const byMime = computeVisualScore({ mime: 'IMAGE/SVG+XML' });
  assert.ok(byMime.reasons.includes('svg_vector'));
  assert.equal(byMime.score, 0.14);
  assert.equal(byMime.passed, false);
  const byExt = computeVisualScore({ url: 'https://x.test/diagram.SVG?width=800' });
  assert.ok(byExt.reasons.includes('svg_vector'));
  const gifMime = computeVisualScore({ mime: 'image/gif' });
  assert.ok(gifMime.reasons.includes('gif_format'));
  assert.equal(gifMime.score, 0.37);
  const gifExt = computeVisualScore({ url: 'https://x.test/anim.gif?v=1' });
  assert.ok(gifExt.reasons.includes('gif_format'));
  // SVG check wins over GIF when both signals present.
  const both = computeVisualScore({ mime: 'image/gif', url: 'https://x.test/a.svg' });
  assert.ok(both.reasons.includes('svg_vector'));
  assert.ok(!both.reasons.includes('gif_format'));
});

test('computeVisualScore penalises PNG only when metadata suggests diagram/chart/map content', () => {
  const plain = computeVisualScore({ mime: 'image/png', filename: 'Mountains.png', url: 'https://x.test/Mountains.png' });
  assert.ok(!plain.reasons.includes('png_diagram'));
  assert.equal(plain.score, 0.62);
  const diagram = computeVisualScore({ mime: 'image/png', description: 'A chart of prices' });
  assert.ok(diagram.reasons.includes('png_diagram'));
  const byExt = computeVisualScore({ url: 'https://x.test/scheme.png', filename: 'scheme.png' });
  assert.ok(byExt.reasons.includes('png_diagram'));
});

test('computeVisualScore penalises filename blocklist before metadata blocklist, plus category diagrams', () => {
  // 'stub' hits FILENAME_NOISE_REGEX but is not an unsafe/HARD_UI token (unlike 'Ambox').
  const byName = computeVisualScore({ filename: 'stub.jpg' });
  assert.ok(byName.reasons.includes('filename_blocklist'));
  assert.equal(byName.score, 0.17);
  const byMeta = computeVisualScore({ filename: 'Mountains.jpg', description: 'a flag waving in the wind' });
  assert.ok(byMeta.reasons.includes('metadata_blocklist'));
  assert.ok(!byMeta.reasons.includes('filename_blocklist'));
  const byCat = computeVisualScore({ categories: ['Maps of Europe'] });
  assert.ok(byCat.reasons.includes('category_diagram_or_emblem'));
  const clean = computeVisualScore({ filename: 'Mountains.jpg', categories: ['Landscapes'] });
  assert.equal(clean.score, 0.62);
});

test('computeVisualScore scores aspect ratio and megapixel bands, skipping missing dimensions', () => {
  // ratio ~1.0 (neither landscape nor extreme): only the +0.04 band; mp 0.8 -> +0.06
  const square = computeVisualScore({ width: 1000, height: 1000 });
  assert.equal(square.score, 0.72);
  assert.ok(!square.reasons.includes('landscape_framing'));
  // portrait ratio 0.75..1.2 band boundary
  const boundary = computeVisualScore({ width: 750, height: 1000 });
  assert.equal(boundary.score, 0.72); // +0.04 ratio, +0.06 mp (0.75)
  // extreme portrait
  const tall = computeVisualScore({ width: 400, height: 1200 });
  assert.ok(tall.reasons.includes('extreme_aspect'));
  assert.ok(!tall.reasons.includes('low_pixel_count')); // 0.48 mp is above the 0.35 low band
  // extreme wide
  const wide = computeVisualScore({ width: 3000, height: 1000 });
  assert.ok(wide.reasons.includes('extreme_aspect'));
  assert.ok(wide.reasons.includes('high_megapixels'));
  // low pixel count
  const tiny = computeVisualScore({ width: 500, height: 600 });
  assert.ok(tiny.reasons.includes('low_pixel_count'));
  assert.ok(!tiny.reasons.includes('extreme_aspect'));
  // missing dimensions: no aspect/mp reasons at all
  const noDims = computeVisualScore({ url: GOOD_URL });
  assert.deepEqual(noDims.reasons, []);
});

test('computeVisualScore penalises portraits only for non-person topics with portrait metadata', () => {
  const base = { width: 600, height: 900, description: 'portrait of the founder' };
  const nonPerson = computeVisualScore({ ...base, isPersonTopic: false });
  assert.ok(nonPerson.reasons.includes('non_person_portrait'));
  const person = computeVisualScore({ ...base, isPersonTopic: true });
  assert.ok(!person.reasons.includes('non_person_portrait'));
  const unspecified = computeVisualScore(base);
  assert.ok(!unspecified.reasons.includes('non_person_portrait'));
  // landscape image with portrait metadata is not penalised
  const landscape = computeVisualScore({ width: 900, height: 600, description: 'portrait orientation study', isPersonTopic: false });
  assert.ok(!landscape.reasons.includes('non_person_portrait'));
  // barely taller than 1.15x threshold is not penalised
  const mild = computeVisualScore({ width: 1000, height: 1150, description: 'headshot', isPersonTopic: false });
  assert.ok(!mild.reasons.includes('non_person_portrait'));
});

test('computeVisualScore boosts Commons quality tags and clamps score to [0,1]', () => {
  const boosted = computeVisualScore({ categories: ['Featured pictures'], width: 2000, height: 1000 });
  assert.equal(boosted.hasQualityTag, true);
  assert.ok(boosted.reasons.includes('commons_quality_tag'));
  assert.equal(boosted.score, 1); // 0.62+0.14+0.12+0.22 = 1.10 -> clamped
  const unboosted = computeVisualScore({ categories: ['Landscapes'], width: 2000, height: 1000 });
  assert.equal(unboosted.hasQualityTag, false);
  // Stacked penalties clamp at 0, not negative.
  const crushed = computeVisualScore({ url: 'https://x.test/logo.svg', filename: 'logo.svg', width: 100, height: 200 });
  assert.equal(crushed.score, 0);
  assert.equal(crushed.passed, false);
});

test('computeVisualScore pass threshold drops to 0 when visual filters are disabled', () => {
  withEnv({ MEDIA_FLAG_VISUAL_FILTERS: '0' }, () => {
    const svg = computeVisualScore({ mime: 'image/svg+xml' });
    assert.equal(svg.score, 0.14);
    assert.equal(svg.passed, true); // minVisualPass = 0
  });
  withEnv({ MEDIA_FLAG_VISUAL_FILTERS: '1' }, () => {
    assert.equal(computeVisualScore({ mime: 'image/svg+xml' }).passed, false);
  });
});

// --- isLeadImageInteresting ---

test('isLeadImageInteresting: flag-off always true; flag-on requires URL and a passing score', () => {
  withEnv({ MEDIA_FLAG_VISUAL_FILTERS: '0' }, () => {
    assert.equal(isLeadImageInteresting({}), true);
    assert.equal(isLeadImageInteresting({ mime: 'image/svg+xml' }), true);
  });
  withEnv({ MEDIA_FLAG_VISUAL_FILTERS: '1' }, () => {
    assert.equal(isLeadImageInteresting({}), false);
    assert.equal(isLeadImageInteresting(GOOD), true);
    assert.equal(isLeadImageInteresting({ url: GOOD_URL, mime: 'image/svg+xml' }), false);
    assert.equal(isLeadImageInteresting({ url: GOOD_URL, categories: ['Featured pictures'] }), true);
  });
});

// Reset any env state a test above may have left (withEnv restores, but be explicit).
test('env cleanup sanity: defaults restored after override tests', () => {
  cleanEnv();
  assert.equal(meetsResolutionFloor({ width: 800, height: 600 }), true);
  assert.equal(computeVisualScore({ mime: 'image/svg+xml' }).passed, false);
});
