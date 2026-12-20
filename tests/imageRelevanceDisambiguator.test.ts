/**
 * Regression tests for image relevance & parenthetical disambiguator handling.
 * Covers the reported failure where "The Chase (Doctor Who)" resolved to
 * Openverse's "Abergavenny Steeple Chase: 'The Finish'" because adapters
 * dropped the disambiguator from search queries and skipped the disambiguator
 * gate on images.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildQueryLadder,
  effectiveSearchQuery,
  normalizeTopic,
  passesDisambiguatorGate,
} from '../server/mediaQuery.js';
import { gateAndScore, passHardGates, scoreCandidate } from '../server/mediaScoring.js';
import { openverseAdapter } from '../server/mediaSources/openverse.js';
import { commonsAdapter } from '../server/mediaSources/commons.js';
import { wikipediaAdapter } from '../server/mediaSources/wikipedia.js';
import type { MediaCandidate, TopicProfile } from '../server/types.js';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

function makeTopic(title: string, extra: Partial<TopicProfile> = {}): TopicProfile {
  const norm = normalizeTopic(title);
  return {
    title,
    category: 'CULTURAL_LORE',
    clean: norm.clean,
    disambiguator: norm.disambiguator,
    tokens: norm.tokens,
    aliases: [],
    summary:
      'The Chase is the eighth serial of the second season of the British science fiction television series Doctor Who.',
    ...extra,
  };
}

function makeCandidate(over: Partial<MediaCandidate> = {}): MediaCandidate {
  return {
    source: 'openverse',
    tier: 4,
    kind: 'image',
    url: 'https://example.org/image.jpg',
    thumbnailUrl: 'https://example.org/image.jpg',
    width: 1200,
    height: 900,
    title: "Abergavenny Steeple Chase: 'The Finish'",
    license: 'CC0',
    attribution: 'Unknown artist · CC0 · via Openverse',
    features: { relevance: 1, quality: 0.5, visual: 0.5 },
    provenance: { query: 'Chase', rung: 0, rank: 0 },
    keys: ['https://example.org/image.jpg'],
    ...over,
  };
}

test('effectiveSearchQuery preserves meaningful disambiguators and drops stopword-only ones', () => {
  const doctorWho = normalizeTopic('The Chase (Doctor Who)');
  assert.equal(effectiveSearchQuery(doctorWho), 'Chase Doctor Who');

  const plain = normalizeTopic('Antikythera mechanism');
  assert.equal(effectiveSearchQuery(plain), 'Antikythera mechanism');

  const stopwordOnly = normalizeTopic('Example (the)');
  assert.equal(effectiveSearchQuery(stopwordOnly), 'Example');
});

test('buildQueryLadder puts disambiguated query before bare title', () => {
  const norm = normalizeTopic('The Chase (Doctor Who)');
  const ladder = buildQueryLadder(norm, { maxRungs: 2 });
  assert.deepEqual(ladder, ['Chase Doctor Who', 'Chase']);
});

test('passesDisambiguatorGate passes when no tokens or at least one matched', () => {
  assert.equal(passesDisambiguatorGate([], 0), true);
  assert.equal(passesDisambiguatorGate(['doctor', 'who'], 0), false);
  assert.equal(passesDisambiguatorGate(['doctor', 'who'], 1), true);
});

test('openverseAdapter queries with disambiguator and rejects unrelated steeplechase painting', async (t) => {
  const origFetch = globalThis.fetch;
  const origId = process.env.OPENVERSE_CLIENT_ID;
  const origSecret = process.env.OPENVERSE_CLIENT_SECRET;
  delete process.env.OPENVERSE_CLIENT_ID;
  delete process.env.OPENVERSE_CLIENT_SECRET;

  const requestedUrls: string[] = [];
  t.after(() => {
    globalThis.fetch = origFetch;
    if (origId !== undefined) process.env.OPENVERSE_CLIENT_ID = origId;
    if (origSecret !== undefined) process.env.OPENVERSE_CLIENT_SECRET = origSecret;
  });

  globalThis.fetch = (async (input: unknown) => {
    requestedUrls.push(String(input));
    return json({
      results: [
        {
          id: '9647f26a-fad3-4d93-a0a3-1e2d9af30c1c',
          title: "Abergavenny Steeple Chase: 'The Finish'",
          license: 'cc0',
          url: 'https://example.org/steeplechase.jpg',
          thumbnail: 'https://api.openverse.org/v1/images/9647f26a-fad3-4d93-a0a3-1e2d9af30c1c/thumb/',
          foreign_landing_url: 'https://www.rawpixel.com/image/9205701/image-vintage-public-domain-photo',
          tags: [{ name: 'steeple chase' }, { name: 'vintage' }],
          width: 1200,
          height: 900,
        },
        {
          id: 'url-slug-only',
          title: 'Chase horse race',
          license: 'cc0',
          url: 'https://example.org/slug-only.jpg',
          thumbnail: 'https://example.org/slug-only.jpg',
          foreign_landing_url: 'https://example.org/doctor-who-fan-blog/chase',
          tags: [{ name: 'horse' }],
          width: 1200,
          height: 900,
        },
        {
          id: 'real-dw',
          title: 'The Chase Dalek exhibit',
          license: 'cc-by',
          url: 'https://example.org/dalek-chase.jpg',
          thumbnail: 'https://example.org/dalek-chase.jpg',
          tags: [{ name: 'Doctor Who' }, { name: 'Dalek' }],
          width: 1200,
          height: 900,
        },
      ],
    });
  }) as unknown as typeof fetch;

  const out = await openverseAdapter.search(makeTopic('The Chase (Doctor Who)'), {
    signal: new AbortController().signal,
    rungsLeft: 2,
  });

  assert.equal(requestedUrls.length, 1);
  assert.equal(new URL(requestedUrls[0]).searchParams.get('q'), 'Chase Doctor Who');
  assert.deepEqual(
    out.map((c) => c.url),
    ['https://example.org/dalek-chase.jpg'],
    'only the candidate matching Doctor Who in title/description/tags survives'
  );
  assert.deepEqual(out[0].categories, ['Doctor Who', 'Dalek']);
});

test('commonsAdapter rejects non-trusted images missing the disambiguator', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const queries: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const q = new URL(String(input)).searchParams.get('gsrsearch') || '';
    queries.push(q);
    if (q.includes('filetype:video')) return json({ query: { pages: {} } });
    return json({
      query: {
        pages: {
          0: {
            title: 'File:Abergavenny Steeple Chase 1853.jpg',
            imageinfo: [
              {
                url: 'https://upload.wikimedia.org/commons/steeplechase.jpg',
                mime: 'image/jpeg',
                width: 1200,
                height: 900,
                extmetadata: { LicenseShortName: { value: 'CC0' } },
              },
            ],
          },
          1: {
            title: 'File:The Chase Doctor Who Dalek.jpg',
            imageinfo: [
              {
                url: 'https://upload.wikimedia.org/commons/dw-dalek.jpg',
                mime: 'image/jpeg',
                width: 1200,
                height: 900,
                extmetadata: { LicenseShortName: { value: 'CC0' } },
              },
            ],
          },
        },
      },
    });
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(makeTopic('The Chase (Doctor Who)'), {
    signal: new AbortController().signal,
    rungsLeft: 2,
  });

  assert.ok(queries[0].startsWith('Chase Doctor Who'), `expected disambiguated rung 0, got: ${queries[0]}`);
  assert.deepEqual(
    out.map((c) => c.url),
    ['https://upload.wikimedia.org/commons/dw-dalek.jpg']
  );
});

test('passHardGates rejects non-trusted search hits missing disambiguator and exempts trusted Wikipedia/entity media', () => {
  const steeple = makeCandidate();
  const rejected = passHardGates(steeple, {
    deadUrls: new Set(),
    topicTitle: 'The Chase (Doctor Who)',
    disambiguator: 'Doctor Who',
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'relevance_name');

  const wikiTrusted = makeCandidate({
    source: 'wikipedia',
    title: 'First Doctor Dalek prop 1965',
    provenance: { query: 'The Chase (Doctor Who)', rung: 1, rank: 0 },
  });
  assert.equal(
    passHardGates(wikiTrusted, {
      deadUrls: new Set(),
      topicTitle: 'The Chase (Doctor Who)',
      disambiguator: 'Doctor Who',
    }).ok,
    true
  );

  const entityTrusted = makeCandidate({
    source: 'commons',
    title: 'Dalek_1965',
    provenance: { query: 'entity', rung: -1, rank: 0 },
  });
  assert.equal(
    passHardGates(entityTrusted, {
      deadUrls: new Set(),
      topicTitle: 'The Chase (Doctor Who)',
      disambiguator: 'Doctor Who',
    }).ok,
    true
  );
});

test('gateAndScore drops off-topic Openverse painting and preserves trusted Wikipedia relevance', () => {
  const topic = makeTopic('The Chase (Doctor Who)');
  const steeple = makeCandidate();
  const wikiImg = makeCandidate({
    source: 'wikipedia',
    url: 'https://upload.wikimedia.org/commons/dalek.jpg',
    thumbnailUrl: 'https://upload.wikimedia.org/commons/dalek.jpg',
    keys: ['https://upload.wikimedia.org/commons/dalek.jpg'],
    title: 'Dalek_1965',
    features: { relevance: 0.85, quality: 0.5, visual: 0.5 },
    provenance: { query: 'The Chase (Doctor Who)', rung: 1, rank: 0 },
  });

  const ranked = gateAndScore([steeple, wikiImg], topic, { deadUrls: new Set(), judge: false });
  assert.deepEqual(
    ranked.map((c) => c.url),
    ['https://upload.wikimedia.org/commons/dalek.jpg']
  );

  const wikiScore = scoreCandidate(wikiImg, topic);
  const lowUntrusted = makeCandidate({
    source: 'openverse',
    title: 'Unrelated image',
    features: { relevance: 0.85, quality: 0.5, visual: 0.5 },
  });
  assert.ok(wikiScore > scoreCandidate(lowUntrusted, topic), 'trusted Wikipedia relevance prior must be preserved');
});

test('wikipediaAdapter fetches the full disambiguated article title', async (t) => {
  const origFetch = globalThis.fetch;
  const titles: string[] = [];
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  globalThis.fetch = (async (input: unknown) => {
    const u = new URL(String(input));
    const param = u.searchParams.get('titles') || u.searchParams.get('page');
    if (param) titles.push(param);
    return json({ query: { pages: [] }, parse: { text: '' } });
  }) as unknown as typeof fetch;

  await wikipediaAdapter.search(makeTopic('The Chase (Doctor Who)'), {
    signal: new AbortController().signal,
    rungsLeft: 2,
  });

  assert.ok(titles.length > 0, 'wikipedia adapter should make lookup requests');
  assert.equal(titles[0], 'The Chase (Doctor Who)', 'first pageimages lookup uses full disambiguated title');
  assert.ok(
    titles.every((title) => title.includes('(Doctor Who)')),
    `all Wikipedia lookups must keep the disambiguator, got: ${JSON.stringify(titles)}`
  );
});

test('passHardGates rejects tangential short-title videos missing a core word', () => {
  const topic = makeTopic('Spontaneous human combustion', {
    summary:
      'Writing in The British Medical Journal in 1938, coroner Gavin Thurston describes the phenomenon.',
  });
  const whitePhosphorus = makeCandidate({
    source: 'commons',
    tier: 1,
    kind: 'video',
    durationSec: 17,
    url: 'https://upload.wikimedia.org/commons/spontaneous-phosphorus.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/commons/thumb/spontaneous-phosphorus.webm.jpg',
    keys: ['https://upload.wikimedia.org/commons/spontaneous-phosphorus.webm'],
    title: 'Spontaneous combustion of white phosphorus upon exposure to air',
    description: 'Spontaneous combustion of white phosphorus upon exposure to air',
    provenance: { query: 'Spontaneous human combustion', rung: 0, rank: 0 },
  });

  const rejected = passHardGates(whitePhosphorus, {
    deadUrls: new Set(),
    topicTitle: topic.title,
    topicTokens: topic.tokens,
    disambiguator: topic.disambiguator,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'relevance_name');

  const direct = makeCandidate({
    source: 'commons',
    tier: 1,
    kind: 'video',
    durationSec: 60,
    url: 'https://upload.wikimedia.org/commons/shc.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/commons/thumb/shc.webm.jpg',
    keys: ['https://upload.wikimedia.org/commons/shc.webm'],
    title: 'Spontaneous human combustion documentary excerpt',
    description: 'Historical cases of spontaneous human combustion',
    provenance: { query: 'Spontaneous human combustion', rung: 0, rank: 0 },
  });
  assert.equal(
    passHardGates(direct, {
      deadUrls: new Set(),
      topicTitle: topic.title,
      topicTokens: topic.tokens,
      disambiguator: topic.disambiguator,
    }).ok,
    true
  );
});

test('judgeVideoCandidates includes topic title and summary in the Gemini prompt', async () => {
  const { judgeVideoCandidates } = await import('../server/videoJudge.js');
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key-for-judge';
  const prompts: string[] = [];
  try {
    const out = await judgeVideoCandidates(
      [
        {
          title: 'Spontaneous combustion of white phosphorus upon exposure to air',
          description: 'Chemistry demonstration on filter paper',
        },
      ],
      {
        topicTitle: 'Spontaneous human combustion',
        topicSummary: 'Historical reports and coroner commentary in The British Medical Journal.',
        adapter: {
          async generateJson({ prompt }) {
            prompts.push(prompt);
            return JSON.stringify({
              verdicts: [{ index: 0, relevant: false, likelyAiGenerated: false, rejectReason: 'chemistry demo, not human' }],
            });
          },
        },
      }
    );
    assert.equal(prompts.length, 1);
    assert.ok(prompts[0].includes('Topic: Spontaneous human combustion'));
    assert.ok(prompts[0].includes('Context: Historical reports and coroner commentary'));
    assert.deepEqual(out.candidates, []);
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});
