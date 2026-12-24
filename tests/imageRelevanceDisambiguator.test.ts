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

test('judgeVideoCandidates uses local OpenAI-compatible LLM when AI_CURATION_LOCAL_URL is set, ignores Gemini cooldown, and ranks by score', async (t) => {
  const { judgeVideoCandidates, isVideoJudgeEnabled } = await import('../server/videoJudge.js');
  const { _clearLocalModelCache, _setAiCurationCooldownUntilMs } = await import('../server/aiCurator.js');

  const origFetch = globalThis.fetch;
  const origLocalUrl = process.env.AI_CURATION_LOCAL_URL;
  const origLocalModel = process.env.AI_CURATION_LOCAL_MODEL;
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origFlag = process.env.MEDIA_FLAG_VIDEO_JUDGE;

  delete process.env.GEMINI_API_KEY;
  delete process.env.AI_CURATION_LOCAL_MODEL;
  delete process.env.MEDIA_FLAG_VIDEO_JUDGE;
  process.env.AI_CURATION_LOCAL_URL = 'http://127.0.0.1:8000';
  _clearLocalModelCache();
  // Simulate an active Gemini quota cooldown — local LLM must still run.
  _setAiCurationCooldownUntilMs(Date.now() + 60_000);

  const calls: Array<{ url: string; body?: string }> = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
    if (url.endsWith('/v1/models')) {
      return json({ data: [{ id: 'local-test-model' }] });
    }
    return json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              verdicts: [
                { index: 0, relevant: true, relevanceScore: 6, productionQuality: 6, likelyAiGenerated: false },
                { index: 1, relevant: true, relevanceScore: 10, productionQuality: 9, likelyAiGenerated: false },
                { index: 2, relevant: false, likelyAiGenerated: false, rejectReason: 'off-topic' },
              ],
            }),
          },
        },
      ],
    });
  }) as unknown as typeof fetch;

  t.after(() => {
    globalThis.fetch = origFetch;
    _clearLocalModelCache();
    _setAiCurationCooldownUntilMs(0);
    if (origLocalUrl === undefined) delete process.env.AI_CURATION_LOCAL_URL;
    else process.env.AI_CURATION_LOCAL_URL = origLocalUrl;
    if (origLocalModel === undefined) delete process.env.AI_CURATION_LOCAL_MODEL;
    else process.env.AI_CURATION_LOCAL_MODEL = origLocalModel;
    if (origGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGeminiKey;
    if (origFlag === undefined) delete process.env.MEDIA_FLAG_VIDEO_JUDGE;
    else process.env.MEDIA_FLAG_VIDEO_JUDGE = origFlag;
  });

  assert.equal(isVideoJudgeEnabled(), true, 'local LLM enables video judge even without GEMINI_API_KEY');

  const c0 = { title: 'Decent clip', description: 'a'.repeat(550), channelTitle: 'HistoryPod', durationSec: 180, views: 50000, likes: 1200 };
  const c1 = { title: 'Best documentary', description: 'Direct explanation', channelTitle: 'PBS', durationSec: 240, views: 900000, likes: 45000 };
  const c2 = { title: 'Wrong topic', description: 'Chemistry demo', channelTitle: 'Lab', durationSec: 20, views: 1000, likes: 10 };

  const out = await judgeVideoCandidates([c0, c1, c2], {
    topicTitle: 'Antikythera mechanism',
    topicSummary: 'Ancient Greek analog computer discovered in a shipwreck.',
  });

  assert.equal(out.fallbackReason, undefined);
  assert.ok(calls.some((c) => c.url.includes('/v1/models')), 'should auto-discover local model');
  const chatCall = calls.find((c) => c.url.includes('/v1/chat/completions'));
  assert.ok(chatCall?.body, 'should call /v1/chat/completions');
  const reqBody = JSON.parse(chatCall.body);
  assert.equal(reqBody.model, 'local-test-model');
  const userMsg = JSON.stringify(reqBody.messages);
  assert.ok(userMsg.includes('channel=HistoryPod'));
  assert.ok(userMsg.includes('duration=180s'));
  assert.ok(userMsg.includes('views=50000'));
  assert.ok(userMsg.includes('likes=1200'));
  assert.ok(!userMsg.includes('a'.repeat(520)), 'description should be capped at 500 chars');

  assert.deepEqual(out.candidates, [c1, c0], 'survivors should be re-ranked descending by judge score');
  const s1 = out.scores?.get(c1) ?? 0;
  const s0 = out.scores?.get(c0) ?? 0;
  assert.ok(Math.abs(s1 - (0.75 * 1.0 + 0.25 * 0.9)) < 1e-6);
  assert.ok(Math.abs(s0 - (0.75 * 0.6 + 0.25 * 0.6)) < 1e-6);
});

test('commonsAdapter requests videoinfo and populates durationSec when extmetadata.Length is absent', async (t) => {
  const origFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  globalThis.fetch = (async (input: unknown) => {
    const urlStr = String(input);
    requestedUrls.push(urlStr);
    const q = new URL(urlStr).searchParams.get('gsrsearch') || '';
    if (!q.includes('filetype:video')) return json({ query: { pages: {} } });
    return json({
      query: {
        pages: {
          0: {
            title: 'File:Antikythera mechanism gear demo.webm',
            imageinfo: [
              {
                url: 'https://upload.wikimedia.org/commons/antikythera.webm',
                thumburl: 'https://upload.wikimedia.org/commons/thumb/antikythera.webm.jpg',
                mime: 'video/webm',
                width: 1280,
                height: 720,
                extmetadata: { LicenseShortName: { value: 'CC BY 4.0' } },
              },
            ],
            videoinfo: [{ duration: 17.319 }],
          },
        },
      },
    });
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(makeTopic('Antikythera mechanism'), {
    signal: new AbortController().signal,
    rungsLeft: 2,
  });

  assert.ok(requestedUrls.length > 0);
  const parsed = new URL(requestedUrls[0]);
  assert.equal(parsed.searchParams.get('prop'), 'imageinfo|videoinfo');
  assert.equal(parsed.searchParams.get('viprop'), 'url|mime|size|extmetadata');
  const video = out.find((c) => c.kind === 'video');
  assert.ok(video, 'expected video candidate');
  assert.equal(video.durationSec, 17);
});

test('youtubeAdapter sends quality search filters and stamps judgeScore + provenance.rank', async (t) => {
  const { youtubeAdapter } = await import('../server/mediaSources/youtube.js');
  const { _setVideoJudgeAdapter } = await import('../server/videoJudge.js');

  const origFetch = globalThis.fetch;
  const origYtKey = process.env.YOUTUBE_API_KEY;
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origLocalUrl = process.env.AI_CURATION_LOCAL_URL;
  process.env.YOUTUBE_API_KEY = 'test-youtube-api-key-12345';
  process.env.GEMINI_API_KEY = 'test-gemini-key-for-yt';
  delete process.env.AI_CURATION_LOCAL_URL;

  const requestedUrls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const urlStr = String(input);
    requestedUrls.push(urlStr);
    if (urlStr.includes('/youtube/v3/search')) {
      return json({
        items: [
          {
            id: { videoId: 'vidA1111111' },
            snippet: {
              title: 'Bathyscaphe Trieste dive overview',
              description: 'Bathyscaphe Trieste Mariana Trench dive',
              channelTitle: 'OceanHistoryA',
            },
          },
          {
            id: { videoId: 'vidB2222222' },
            snippet: {
              title: 'Bathyscaphe Trieste full engineering breakdown',
              description: 'Detailed Bathyscaphe Trieste engineering',
              channelTitle: 'OceanHistoryB',
            },
          },
        ],
      });
    }
    if (urlStr.includes('/youtube/v3/videos')) {
      return json({
        items: [
          {
            id: 'vidA1111111',
            snippet: {
              title: 'Bathyscaphe Trieste dive overview',
              description: 'Bathyscaphe Trieste Mariana Trench dive',
              channelTitle: 'OceanHistoryA',
              channelId: 'chA',
              defaultAudioLanguage: 'en',
            },
            contentDetails: { duration: 'PT3M0S' },
            statistics: { viewCount: '100000', likeCount: '4000' },
            status: { embeddable: true },
          },
          {
            id: 'vidB2222222',
            snippet: {
              title: 'Bathyscaphe Trieste full engineering breakdown',
              description: 'Detailed Bathyscaphe Trieste engineering',
              channelTitle: 'OceanHistoryB',
              channelId: 'chB',
              defaultAudioLanguage: 'en',
            },
            contentDetails: { duration: 'PT4M0S' },
            statistics: { viewCount: '120000', likeCount: '6000' },
            status: { embeddable: true },
          },
        ],
      });
    }
    if (urlStr.includes('/youtube/v3/channels')) {
      return json({
        items: [
          { id: 'chA', snippet: { publishedAt: '2015-01-01T00:00:00Z' }, statistics: { subscriberCount: '500000' } },
          { id: 'chB', snippet: { publishedAt: '2016-01-01T00:00:00Z' }, statistics: { subscriberCount: '400000' } },
        ],
      });
    }
    return json({});
  }) as unknown as typeof fetch;

  _setVideoJudgeAdapter({
    async generateJson() {
      return JSON.stringify({
        verdicts: [
          { index: 0, relevant: true, relevanceScore: 6, productionQuality: 5, likelyAiGenerated: false },
          { index: 1, relevant: true, relevanceScore: 10, productionQuality: 10, likelyAiGenerated: false },
        ],
      });
    },
  });

  t.after(() => {
    globalThis.fetch = origFetch;
    _setVideoJudgeAdapter(null);
    if (origYtKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = origYtKey;
    if (origGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGeminiKey;
    if (origLocalUrl === undefined) delete process.env.AI_CURATION_LOCAL_URL;
    else process.env.AI_CURATION_LOCAL_URL = origLocalUrl;
  });

  const topic = makeTopic('Bathyscaphe Trieste', {
    summary: 'Bathyscaphe Trieste deep-sea submersible that reached Challenger Deep in 1960.',
  });
  const out = await youtubeAdapter.search(topic, {
    signal: new AbortController().signal,
    rungsLeft: 1,
    mode: 'ingest',
  });

  const searchUrl = requestedUrls.find((u) => u.includes('/youtube/v3/search'));
  assert.ok(searchUrl, 'should call search.list');
  const sp = new URL(searchUrl).searchParams;
  assert.equal(sp.get('relevanceLanguage'), 'en');
  assert.equal(sp.get('videoDefinition'), 'high');
  assert.equal(sp.get('safeSearch'), 'strict');

  assert.equal(out.length, 2);
  assert.equal(out[0].youtubeVideoId, 'vidB2222222');
  assert.equal(out[0].provenance.rank, 0);
  assert.equal(out[0].judgeScore, 1);
  assert.equal(out[1].youtubeVideoId, 'vidA1111111');
  assert.equal(out[1].provenance.rank, 1);
  assert.ok(Math.abs((out[1].judgeScore ?? 0) - (0.75 * 0.6 + 0.25 * 0.5)) < 1e-6);
});

test('gateAndScore applies bounded judgeScore adjustment', () => {
  const topic = makeTopic('Antikythera mechanism', {
    summary: 'Ancient Greek analog computer.',
  });
  const lowJudged = makeCandidate({
    source: 'youtube',
    tier: 3,
    kind: 'video',
    durationSec: 120,
    url: 'https://i.ytimg.com/vi/low11111111/hqdefault.jpg',
    thumbnailUrl: 'https://i.ytimg.com/vi/low11111111/hqdefault.jpg',
    keys: ['yt:low11111111'],
    youtubeVideoId: 'low11111111',
    title: 'Antikythera mechanism overview',
    license: 'YouTube embed (non-CC)',
    features: { relevance: 0.9, quality: 0.8, visual: 0.5 },
    judgeScore: 0.2,
  });
  const highJudged = makeCandidate({
    source: 'youtube',
    tier: 3,
    kind: 'video',
    durationSec: 120,
    url: 'https://i.ytimg.com/vi/high2222222/hqdefault.jpg',
    thumbnailUrl: 'https://i.ytimg.com/vi/high2222222/hqdefault.jpg',
    keys: ['yt:high2222222'],
    youtubeVideoId: 'high2222222',
    title: 'Antikythera mechanism overview',
    license: 'YouTube embed (non-CC)',
    features: { relevance: 0.9, quality: 0.8, visual: 0.5 },
    judgeScore: 0.95,
  });

  const ranked = gateAndScore([lowJudged, highJudged], topic, { deadUrls: new Set(), judge: false });
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].youtubeVideoId, 'high2222222');
  assert.equal(ranked[1].youtubeVideoId, 'low11111111');
  const diff = (ranked[0].score ?? 0) - (ranked[1].score ?? 0);
  assert.ok(diff > 0.15 && diff <= 0.25, `expected bounded judgeScore delta (~0.1875), got ${diff}`);
});

test('Aurora (aircraft): passHardGates rejects borealis videos even when description mentions aircraft', () => {
  const topic = makeTopic('Aurora (aircraft)', {
    summary:
      'Aurora is a rumored mid-1980s American reconnaissance aircraft. There is no substantial evidence that it was ever built or flown and it has been termed a myth.',
  });

  const borealisDescHit = makeCandidate({
    source: 'commons',
    tier: 1,
    kind: 'video',
    durationSec: 19,
    url: 'https://upload.wikimedia.org/commons/aurora-borealis.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/commons/aurora-borealis.jpg',
    keys: ['https://upload.wikimedia.org/commons/aurora-borealis.webm'],
    title: 'Aurora Borealis timelapse over forest',
    description: 'Northern lights filmed from a commercial aircraft window',
    categories: ['aurora', 'borealis', 'night sky'],
    provenance: { query: 'Aurora', rung: 1, rank: 0 },
  });

  assert.equal(
    passHardGates(borealisDescHit, {
      deadUrls: new Set(),
      topicTitle: topic.title,
      topicTokens: topic.tokens,
      disambiguator: topic.disambiguator,
      topicSummary: topic.summary,
    }).ok,
    false
  );

  // Single-token title without disambiguator must still carry summary context.
  const singleTokenTopic = makeTopic('Aurora', {
    summary:
      'Aurora is a rumored mid-1980s American reconnaissance aircraft. There is no substantial evidence that it was ever built or flown.',
  });
  assert.equal(
    passHardGates(
      { ...borealisDescHit, description: 'Northern lights timelapse in winter' },
      {
        deadUrls: new Set(),
        topicTitle: singleTokenTopic.title,
        topicTokens: singleTokenTopic.tokens,
        topicSummary: singleTokenTopic.summary,
      }
    ).ok,
    false
  );

  const onTopic = makeCandidate({
    source: 'commons',
    tier: 1,
    kind: 'video',
    durationSec: 90,
    url: 'https://upload.wikimedia.org/commons/aurora-aircraft.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/commons/aurora-aircraft.jpg',
    keys: ['https://upload.wikimedia.org/commons/aurora-aircraft.webm'],
    title: 'Aurora aircraft reconnaissance concept',
    description: 'Rumored American spy plane from the 1980s',
    provenance: { query: 'Aurora aircraft', rung: 0, rank: 0 },
  });

  assert.equal(
    passHardGates(onTopic, {
      deadUrls: new Set(),
      topicTitle: topic.title,
      topicTokens: topic.tokens,
      disambiguator: topic.disambiguator,
      topicSummary: topic.summary,
    }).ok,
    true
  );
});

test('Aurora (aircraft): gateAndScore penalizes adjacent-sense collision even when aircraft is in title', async () => {
  const { hasAdjacentSenseConflict } = await import('../server/mediaScoring.js');
  const topic = makeTopic('Aurora (aircraft)', {
    summary:
      'Aurora is a rumored mid-1980s American reconnaissance aircraft. There is no substantial evidence that it was ever built or flown.',
  });

  assert.equal(hasAdjacentSenseConflict('Aurora Borealis viewed from an aircraft', topic), true);
  assert.equal(hasAdjacentSenseConflict('Aurora aircraft documentary', topic), false);
  assert.equal(hasAdjacentSenseConflict('Aurora rumored spy plane', topic), false);

  const borealisFromPlane = makeCandidate({
    source: 'commons',
    tier: 1,
    kind: 'video',
    durationSec: 90,
    url: 'https://upload.wikimedia.org/commons/aurora-borealis-plane.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/commons/aurora-borealis-plane.jpg',
    keys: ['https://upload.wikimedia.org/commons/aurora-borealis-plane.webm'],
    title: 'Aurora Borealis viewed from an aircraft',
    description: 'Northern lights over Alaska',
    features: { relevance: 1, quality: 0.7, visual: 0.7 },
    provenance: { query: 'Aurora aircraft', rung: 0, rank: 0 },
  });

  const cleanDoc = makeCandidate({
    source: 'commons',
    tier: 1,
    kind: 'video',
    durationSec: 90,
    url: 'https://upload.wikimedia.org/commons/aurora-doc.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/commons/aurora-doc.jpg',
    keys: ['https://upload.wikimedia.org/commons/aurora-doc.webm'],
    title: 'Aurora aircraft documentary',
    description: 'Rumored 1980s reconnaissance aircraft',
    features: { relevance: 1, quality: 0.7, visual: 0.7 },
    provenance: { query: 'Aurora aircraft', rung: 0, rank: 0 },
  });

  const ranked = gateAndScore([borealisFromPlane, cleanDoc], topic, { deadUrls: new Set(), judge: false });
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].url, cleanDoc.url);
  assert.ok(ranked[0].score - ranked[1].score >= 0.3);
});

test('pixabayAdapter skips disambiguated topics and enforces 30s floor on 1-token titles', async (t) => {
  const { pixabayAdapter } = await import('../server/mediaSources/pixabay.js');
  const origFetch = globalThis.fetch;
  const origKey = process.env.PIXABAY_API_KEY;
  process.env.PIXABAY_API_KEY = 'test-pixabay-key-12345';
  let fetches = 0;

  globalThis.fetch = (async () => {
    fetches += 1;
    return json({
      hits: [
        {
          id: 9991,
          duration: 19,
          name: 'Aurora Borealis',
          tags: 'aurora, borealis, northern lights',
          description: 'Night sky timelapse',
          views: 50000,
          likes: 1000,
          videos: { medium: { url: 'https://cdn.pixabay.com/aurora-19s.mp4', width: 1280, height: 720 } },
        },
        {
          id: 9992,
          duration: 45,
          name: 'Aurora lights',
          tags: 'aurora, sky, night',
          description: 'Longer aurora timelapse',
          views: 50000,
          likes: 1000,
          videos: { medium: { url: 'https://cdn.pixabay.com/aurora-45s.mp4', width: 1280, height: 720 } },
        },
      ],
    });
  }) as unknown as typeof fetch;

  t.after(() => {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.PIXABAY_API_KEY;
    else process.env.PIXABAY_API_KEY = origKey;
  });

  const disambiguated = await pixabayAdapter.search(makeTopic('Aurora (aircraft)'), {
    signal: new AbortController().signal,
    rungsLeft: 1,
    mode: 'ingest',
  });
  assert.deepEqual(disambiguated, []);
  assert.equal(fetches, 0, 'disambiguated topic must not even query Pixabay');

  const singleToken = await pixabayAdapter.search(makeTopic('Aurora'), {
    signal: new AbortController().signal,
    rungsLeft: 1,
    mode: 'ingest',
  });
  assert.deepEqual(
    singleToken.map((c) => c.url),
    ['https://cdn.pixabay.com/aurora-45s.mp4'],
    '19s single-token clip must not waive the 30s floor'
  );
  assert.deepEqual(singleToken[0].categories, ['aurora', 'sky', 'night']);
});

test('mediaIndex keeps disambiguated topics isolated when qid is absent', async () => {
  const {
    _resetIndexForTesting,
    lookupIndexedAsset,
    recordResolution,
    recordSignal,
  } = await import('../server/mediaIndex.js');
  _resetIndexForTesting();

  const borealisTopic = makeTopic('Aurora (astronomy)', { qid: undefined });
  const borealisVideo = makeCandidate({
    source: 'commons',
    tier: 1,
    kind: 'video',
    durationSec: 45,
    url: 'https://upload.wikimedia.org/commons/aurora-sky-index-test.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/commons/aurora-sky-index-test.jpg',
    keys: ['https://upload.wikimedia.org/commons/aurora-sky-index-test.webm'],
    title: 'Aurora Borealis',
  });

  recordResolution(borealisTopic, borealisVideo, 0.9);
  // Promote to verified via impressions.
  for (let i = 0; i < 6; i += 1) {
    recordSignal({ type: 'media_view', url: borealisVideo.url, dwellMs: 9000 } as never, borealisVideo.keys);
  }

  assert.equal(lookupIndexedAsset({ title: 'Aurora (astronomy)' })?.url, borealisVideo.url);
  assert.equal(lookupIndexedAsset({ title: 'Aurora (aircraft)' }), null);
  assert.equal(lookupIndexedAsset({ title: 'Aurora' }), null);
});

test('youtubeAdapter fails closed on ambiguous topics when video judge falls back', async (t) => {
  const { youtubeAdapter } = await import('../server/mediaSources/youtube.js');
  const { _setVideoJudgeAdapter } = await import('../server/videoJudge.js');

  const origFetch = globalThis.fetch;
  const origYtKey = process.env.YOUTUBE_API_KEY;
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origLocalUrl = process.env.AI_CURATION_LOCAL_URL;
  process.env.YOUTUBE_API_KEY = 'test-youtube-api-key-failclosed';
  delete process.env.GEMINI_API_KEY;
  delete process.env.AI_CURATION_LOCAL_URL;
  _setVideoJudgeAdapter(null);

  globalThis.fetch = (async (input: unknown) => {
    const urlStr = String(input);
    if (urlStr.includes('/youtube/v3/search')) {
      return json({
        items: [
          {
            id: { videoId: 'aur11111111' },
            snippet: {
              title: 'Aurora aircraft reconnaissance documentary',
              description: 'Rumored 1980s American aircraft',
              channelTitle: 'AeroDoc',
            },
          },
        ],
      });
    }
    if (urlStr.includes('/youtube/v3/videos')) {
      return json({
        items: [
          {
            id: 'aur11111111',
            snippet: {
              title: 'Aurora aircraft reconnaissance documentary',
              description: 'Rumored 1980s American aircraft',
              channelTitle: 'AeroDoc',
              channelId: 'chAero',
              defaultAudioLanguage: 'en',
            },
            contentDetails: { duration: 'PT3M0S' },
            statistics: { viewCount: '100000', likeCount: '4000' },
            status: { embeddable: true },
          },
        ],
      });
    }
    if (urlStr.includes('/youtube/v3/channels')) {
      return json({
        items: [
          { id: 'chAero', snippet: { publishedAt: '2015-01-01T00:00:00Z' }, statistics: { subscriberCount: '500000' } },
        ],
      });
    }
    return json({});
  }) as unknown as typeof fetch;

  t.after(() => {
    globalThis.fetch = origFetch;
    _setVideoJudgeAdapter(null);
    if (origYtKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = origYtKey;
    if (origGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGeminiKey;
    if (origLocalUrl === undefined) delete process.env.AI_CURATION_LOCAL_URL;
    else process.env.AI_CURATION_LOCAL_URL = origLocalUrl;
  });

  const topic = makeTopic('Aurora (aircraft)', {
    summary: 'Aurora is a rumored mid-1980s American reconnaissance aircraft.',
  });
  const detailed = await youtubeAdapter.searchDetailed!(topic, {
    signal: new AbortController().signal,
    rungsLeft: 1,
    mode: 'ingest',
  });
  assert.deepEqual(detailed.candidates, [], 'unjudged ambiguous YouTube video must fail closed');
  assert.ok(detailed.rejections?.some((r) => r.id === 'judge' && r.count === 1));
});

test('The Chase (Doctor Who): rejects partial disambiguator police chase video in passHardGates and commonsAdapter', async (t) => {
  const { passesVideoDisambiguatorGate } = await import('../server/mediaQuery.js');
  assert.equal(
    passesVideoDisambiguatorGate('Doctor Who', "Helicopter Footage Shows High-Speed Chase of Florida Man Wanted in Doctor's Stabbing (HD)"),
    false
  );
  assert.equal(
    passesVideoDisambiguatorGate('Doctor Who', 'Chase suspect doctor fleeing who jumped fence'),
    false
  );
  assert.equal(
    passesVideoDisambiguatorGate('Doctor Who', 'The Chase 1965 Doctor Who Dalek clip'),
    true
  );
  assert.equal(
    passesVideoDisambiguatorGate('British TV series', 'British television series archival clip'),
    true
  );

  const topic = makeTopic('The Chase (Doctor Who)');
  const policeChase = makeCandidate({
    source: 'commons',
    tier: 1,
    kind: 'video',
    durationSec: 125,
    url: 'https://upload.wikimedia.org/commons/police-chase.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/commons/police-chase.jpg',
    keys: ['https://upload.wikimedia.org/commons/police-chase.webm'],
    title: "Helicopter Footage Shows High-Speed Chase of Florida Man Wanted in Doctor's Stabbing (HD)",
    description:
      'On October 4, 2023, Jupiter Police Department pursued the suspect who fled northbound on I-95.',
    categories: ['Indian River County, Florida', 'PD Florida', 'Manhunts', 'Videos from YouTube'],
    provenance: { query: 'Chase Doctor Who', rung: 0, rank: 0 },
  });

  const gate = passHardGates(policeChase, {
    deadUrls: new Set(),
    topicTitle: topic.title,
    topicTokens: topic.tokens,
    disambiguator: topic.disambiguator,
    topicSummary: topic.summary,
  });
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'relevance_name');

  const onTopic = makeCandidate({
    ...policeChase,
    url: 'https://upload.wikimedia.org/commons/dw-chase.webm',
    keys: ['https://upload.wikimedia.org/commons/dw-chase.webm'],
    title: 'The Chase 1965 Doctor Who exhibition',
    categories: ['Doctor Who serials'],
  });
  assert.equal(
    passHardGates(onTopic, {
      deadUrls: new Set(),
      topicTitle: topic.title,
      topicTokens: topic.tokens,
      disambiguator: topic.disambiguator,
      topicSummary: topic.summary,
    }).ok,
    true
  );

  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const q = new URL(String(input)).searchParams.get('gsrsearch') || '';
    if (!q.includes('filetype:video')) return json({ query: { pages: {} } });
    return json({
      query: {
        pages: {
          0: {
            title: "File:Helicopter Footage Shows High-Speed Chase of Florida Man Wanted in Doctor's Stabbing (HD).webm",
            imageinfo: [
              {
                url: 'https://upload.wikimedia.org/commons/police-chase.webm',
                mime: 'video/webm',
                width: 1920,
                height: 1080,
                duration: 125.8,
                extmetadata: {
                  LicenseShortName: { value: 'Public domain' },
                  Categories: { value: 'Indian River County, Florida|PD Florida|Manhunts|Videos from YouTube' },
                  ImageDescription: { value: 'Pursuit of suspect who stabbed a doctor in Florida.' },
                },
              },
            ],
          },
        },
      },
    });
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(topic, { signal: new AbortController().signal, rungsLeft: 2 });
  assert.deepEqual(
    out.filter((c) => c.kind === 'video'),
    [],
    'commonsAdapter must drop partial-disambiguator police chase video'
  );
});

test('Limbo of the Lost: rejects videos whose title/categories miss topic despite description essay match', async (t) => {
  const topic = makeTopic('Limbo of the Lost', {
    summary:
      'Limbo of the Lost is a 2008 point-and-click adventure game developed by Majestic Studios for the PC. The game follows Benjamin Briggs, the real-life captain of the Mary Celeste, as he explores Limbo.',
  });
  const unrelatedEssay =
    'In the slums of Mumbai, demolitions have begun. My family is living in a paranoid limbo. ' +
    'They dump your community wholesale in a resettlement site. They have lost all hopes of rehabilitation.';

  const mumbaiClip = makeCandidate({
    source: 'commons',
    tier: 1,
    kind: 'video',
    durationSec: 88,
    url: 'https://upload.wikimedia.org/commons/mumbai-class-war.webm',
    thumbnailUrl: 'https://upload.wikimedia.org/commons/mumbai-class-war.jpg',
    keys: ['https://upload.wikimedia.org/commons/mumbai-class-war.webm'],
    title: "Scenes From Mumbai's Class War- Builders Vs. People",
    description: unrelatedEssay,
    categories: ['Files from external sources with reviewed licenses', 'Videos from YouTube', 'Videos from Mumbai'],
    provenance: { query: 'Limbo Lost', rung: 0, rank: 0 },
  });

  const gate = passHardGates(mumbaiClip, {
    deadUrls: new Set(),
    topicTitle: topic.title,
    topicTokens: topic.tokens,
    topicSummary: topic.summary,
  });
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'relevance_name');

  const onTopic = makeCandidate({
    ...mumbaiClip,
    url: 'https://upload.wikimedia.org/commons/limbo-of-the-lost.webm',
    keys: ['https://upload.wikimedia.org/commons/limbo-of-the-lost.webm'],
    title: 'Limbo of the Lost gameplay review',
    categories: ['Point-and-click adventure games'],
  });
  assert.equal(
    passHardGates(onTopic, {
      deadUrls: new Set(),
      topicTitle: topic.title,
      topicTokens: topic.tokens,
      topicSummary: topic.summary,
    }).ok,
    true
  );
  assert.ok(
    scoreCandidate(onTopic, topic) > scoreCandidate(mumbaiClip, topic) + 0.4,
    'description essay must not inflate relevance score for non-trusted videos'
  );

  // Also verify 5+ token titles reject description-only matches.
  const longTopic = makeTopic('Alpha Beta Gamma Delta Epsilon');
  const longMiss = makeCandidate({
    ...mumbaiClip,
    title: 'Completely Unrelated Street Interview',
    description: 'Mentions alpha beta gamma delta epsilon in passing',
  });
  assert.equal(
    passHardGates(longMiss, {
      deadUrls: new Set(),
      topicTitle: longTopic.title,
      topicTokens: longTopic.tokens,
    }).ok,
    false
  );

  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const q = new URL(String(input)).searchParams.get('gsrsearch') || '';
    if (!q.includes('filetype:video')) return json({ query: { pages: {} } });
    return json({
      query: {
        pages: {
          0: {
            title: "File:Scenes From Mumbai's Class War- Builders Vs. People.webm",
            imageinfo: [
              {
                url: 'https://upload.wikimedia.org/commons/mumbai-class-war.webm',
                mime: 'video/webm',
                width: 640,
                height: 360,
                duration: 88.292,
                extmetadata: {
                  LicenseShortName: { value: 'CC BY 3.0' },
                  Categories: { value: 'Videos from YouTube|Videos from Mumbai' },
                  ImageDescription: { value: unrelatedEssay },
                },
              },
            ],
          },
        },
      },
    });
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(topic, { signal: new AbortController().signal, rungsLeft: 2 });
  assert.deepEqual(
    out.filter((c) => c.kind === 'video'),
    [],
    'commonsAdapter must drop description-only essay match for Limbo of the Lost'
  );
});



