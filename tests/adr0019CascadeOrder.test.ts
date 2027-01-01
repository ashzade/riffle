import test from 'node:test';
import assert from 'node:assert/strict';

process.env.MEDIA_FLAG_VIDEOS = 'true';
process.env.YOUTUBE_API_KEY = ['adr0019', 'cascade', '0123456789'].join('-');
process.env.YOUTUBE_LICENSE_MODE = 'embeddable';
process.env.PIXABAY_API_KEY = 'pixabay-test-key-12345678';

const { resolveMediaForCard } = await import('../server/mediaResolver.js');
import type { MediaCandidate, TopicProfile } from '../server/types.js';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

function stubFetch(record: string[], ytEmpty = false) {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    record.push(url);
    if (url.includes('/youtube/v3/search')) {
      if (ytEmpty) return json({ items: [] });
      return json({ items: [{ id: { videoId: 'ytAdr0019' }, snippet: { title: 'Zephyrmine Quartzport Lanternhill explained', description: 'Zephyrmine Quartzport Lanternhill', channelTitle: 'Edu Channel', thumbnails: { high: { url: 'https://i.ytimg.com/vi/ytAdr0019/hqdefault.jpg' } } } }] });
    }
    if (url.includes('/youtube/v3/videos')) {
      return json({ items: [{ id: 'ytAdr0019', contentDetails: { duration: 'PT4M' }, statistics: { viewCount: '50000', likeCount: '500' }, snippet: { title: 'Zephyrmine Quartzport Lanternhill explained', description: 'Zephyrmine Quartzport Lanternhill', channelTitle: 'Edu Channel', channelId: 'chan-1' } }] });
    }
    if (url.includes('/youtube/v3/channels')) {
      return json({ items: [{ statistics: { subscriberCount: '50000' }, snippet: { publishedAt: '2015-01-01T00:00:00Z' } }] });
    }
    if (url.includes('pixabay.com/api/videos')) {
      return json({ hits: [{ id: 42, duration: 120, views: 10000, likes: 100, name: 'Zephyrmine Quartzport Lanternhill', tags: 'zephyrmine, quartzport, lanternhill', isGRated: true, isLowQuality: false, user: 'pix', videos: { medium: { url: 'https://cdn.pixabay.com/video/42.mp4', thumbnail: 'https://cdn.pixabay.com/thumb42.jpg', width: 640, height: 360 } } }] });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;
  return () => { globalThis.fetch = orig; };
}

const sources = (r: Awaited<ReturnType<typeof resolveMediaForCard>>) => (r.trace?.steps ?? []).map((s) => s.source);

test('ADR-0019: weak/no Wikimedia video tries YouTube before Pixabay', async () => {
  const calls: string[] = [];
  const restore = stubFetch(calls);
  try {
    const r = await resolveMediaForCard('Zephyrmine Quartzport Lanternhill', '', false, undefined, 'A zephyrmine quartzport lanternhill study', { mode: 'ingest' });
    const order = sources(r);
    assert.ok(order.includes('commons'), `commons stage ran: ${order}`);
    assert.ok(order.includes('youtube'), `youtube ran: ${order}`);
    assert.ok(order.indexOf('commons') < order.indexOf('youtube'), 'commons before youtube');
    assert.ok(!order.includes('pixabay'), `floor-clearing YouTube stops the cascade before Pixabay: ${order}`);
    assert.equal(r.youtubeVideoId, 'ytAdr0019');
  } finally { restore(); }
});

test('ADR-0019: strong Wikimedia (seeded Commons) video spends no YouTube search', async () => {
  const calls: string[] = [];
  const restore = stubFetch(calls);
  const seed: MediaCandidate = {
    source: 'commons', tier: 1, kind: 'video',
    url: 'https://upload.wikimedia.org/commons/zephyr.webm', thumbnailUrl: 'https://upload.wikimedia.org/commons/zephyr.jpg',
    durationSec: 240, title: 'Zephyrmine Quartzport Lanternhill', description: 'Zephyrmine Quartzport Lanternhill',
    license: 'CC0', attribution: 'Test · CC0 · via Wikimedia Commons',
    features: { relevance: 1, quality: 0.9, visual: 0.9 },
    provenance: { query: 'Zephyrmine', rung: 0, rank: 0 }, keys: ['https://upload.wikimedia.org/commons/zephyr.webm'],
  };
  try {
    const r = await resolveMediaForCard('Zephyrmine Quartzport Lanternhill Seed', '', false, undefined, 'seeded commons video', { mode: 'ingest', seedCandidates: [seed] });
    assert.equal(r.mediaType, 'video');
    assert.equal(r.videoUrl, seed.url);
    assert.ok(!calls.some((u) => u.includes('/youtube/v3/search')), 'no YouTube search spent');
  } finally { restore(); }
});

test('ADR-0019: empty YouTube falls through to Pixabay (other sources)', async () => {
  const calls: string[] = [];
  const restore = stubFetch(calls, true);
  try {
    const r = await resolveMediaForCard('Zephyrmine Quartzport Lanternhill Fallback', '', false, undefined, 'fallback study', { mode: 'ingest' });
    const order = sources(r);
    assert.ok(order.includes('pixabay'), `pixabay ran after empty youtube: ${order}`);
    assert.ok(order.indexOf('youtube') < order.indexOf('pixabay'), `youtube before pixabay: ${order}`);
    assert.equal(r.videoUrl, 'https://cdn.pixabay.com/video/42.mp4');
  } finally { restore(); }
});

test('Pixabay guard skips numbered/specific incidents and stock video loses to trusted image', async () => {
  const { isSpecificIncidentOrNumberedTitle } = await import('../server/mediaSources/pixabay.js');
  const { scoreCandidate } = await import('../server/mediaScoring.js');

  assert.equal(isSpecificIncidentOrNumberedTitle('Pan Am Flight 7'), true);
  assert.equal(isSpecificIncidentOrNumberedTitle('Apollo 13'), true);
  assert.equal(isSpecificIncidentOrNumberedTitle('2012 phenomenon'), true);
  assert.equal(isSpecificIncidentOrNumberedTitle('USS Eldridge'), true);
  assert.equal(isSpecificIncidentOrNumberedTitle('Zephyrmine Quartzport Lanternhill Fallback'), false);

  const topic: TopicProfile = {
    title: 'Pan Am Flight 7', category: 'history', clean: 'Pan Am Flight 7',
    tokens: ['pan', 'am', 'flight', '7'], aliases: [],
  };
  const wikiImg: MediaCandidate = {
    source: 'wikipedia', tier: 1, kind: 'image',
    url: 'https://upload.wikimedia.org/panam7.jpg',
    title: 'Pan Am Flight 7 Clipper Romance of the Skies',
    license: 'CC0', attribution: 'Wikimedia Commons',
    features: { relevance: 0.9, quality: 0.7, visual: 0.7 },
    provenance: { query: 'entity', rung: 0, rank: 0 },
    keys: ['https://upload.wikimedia.org/panam7.jpg'],
  };
  const pixabayClip: MediaCandidate = {
    source: 'pixabay', tier: 3, kind: 'video',
    url: 'https://cdn.pixabay.com/video/airplane.mp4',
    title: 'Pan Am Flight 7 airplane',
    license: 'Pixabay Content License', attribution: 'Pixabay',
    features: { relevance: 0.9, quality: 0.9, visual: 0.8 },
    provenance: { query: 'Pan Am Flight 7', rung: 0, rank: 0 },
    keys: ['pixabay:999'],
  };
  assert.ok(
    scoreCandidate(wikiImg, topic) > scoreCandidate(pixabayClip, topic),
    'real Wikipedia/Commons subject image should outrank generic Pixabay stock clip'
  );
});
