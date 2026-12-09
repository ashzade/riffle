/**
 * e11s02 — Stricter Commons relevancy (R5-R7).
 * specs/epics/e11-media-video-policy/e11s02-commons-relevancy.md
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { commonsAdapter, lookupEntityMedia } from '../server/mediaSources/commons.js';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

function pages(list: Array<{ title: string; imageinfo: unknown[] }>) {
  const out: Record<string, unknown> = {};
  list.forEach((p, i) => {
    out[String(i)] = p;
  });
  return { query: { pages: out } };
}

function videoPage(title: string, extra: Record<string, unknown> = {}) {
  const file = `${title}.webm`;
  return {
    title: `File:${file}`,
    imageinfo: [
      {
        url: `https://upload.wikimedia.org/commons/a1/${file}`,
        thumburl: `https://upload.wikimedia.org/commons/thumb/a1/${file}/960px-${file}`,
        mime: 'video/webm',
        width: 1280,
        height: 720,
        extmetadata: {
          LicenseShortName: { value: 'CC0' },
          Length: { value: '30' },
          ...((extra.extmetadata as object) ?? {}),
        },
        ...(extra.imageinfo as object ?? {}),
      },
    ],
  };
}

function imagePage(title: string, mime = 'image/jpeg') {
  const file = `${title}.jpg`;
  return {
    title: `File:${file}`,
    imageinfo: [
      {
        url: `https://upload.wikimedia.org/commons/b2/${file}`,
        mime,
        width: 1024,
        height: 768,
        extmetadata: { LicenseShortName: { value: 'CC0' } },
      },
    ],
  };
}

// A 10-token topic: coverage fixtures hit exact 0.4 / 0.5 ratios.
const TEN_TOKENS = ['zephyr', 'quartz', 'lantern', 'compass', 'marble', 'velvet', 'orchard', 'thistle', 'ivory', 'harbor'];

function tenTokenTopic(over: Partial<import('../server/types.js').TopicProfile> = {}) {
  return {
    title: 'Zephyr Quartz Lantern Test',
    category: '',
    clean: TEN_TOKENS.join(' '),
    tokens: TEN_TOKENS,
    aliases: [],
    ...over,
  };
}

const FOUR = ['zephyr', 'quartz', 'lantern', 'compass'].join(' ');
const FIVE = `${FOUR} marble`;

function ctx(rungsLeft = 2) {
  return { signal: new AbortController().signal, rungsLeft };
}

// --- R5a: the Commons video coverage gate is 0.5, images keep the loose gate --

test('R5a: a Commons video below 0.5 name coverage is rejected', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = decodeURIComponent(String(input));
    if (url.includes('filetype:video')) return json(pages([videoPage('Zephyr Quartz Lantern Compass footage')]));
    return json(pages([]));
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(tenTokenTopic(), ctx());
  assert.deepEqual(
    out.filter((c) => c.kind === 'video'),
    [],
    'coverage 4/10 = 0.4 < 0.5 must not yield a video'
  );
});

test('R5a: a Commons video at exactly 0.5 name coverage passes the gate', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = decodeURIComponent(String(input));
    if (url.includes('filetype:video')) return json(pages([videoPage('Zephyr Quartz Lantern Compass Marble footage')]));
    return json(pages([]));
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(tenTokenTopic(), ctx());
  const videos = out.filter((c) => c.kind === 'video');
  assert.equal(videos.length, 1, 'coverage 5/10 = 0.5 clears the >= 0.5 gate');
});

test('R5a: an image at 0.4 name coverage is still accepted (gate is video-only)', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = decodeURIComponent(String(input));
    if (url.includes('filetype:video')) return json(pages([]));
    return json(pages([imagePage('Zephyr Quartz Lantern Compass diagram')]));
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(tenTokenTopic(), ctx());
  assert.ok(out.some((c) => c.kind === 'image'), 'the image fallback ladder keeps the loose gate');
});

test('R5a: a trusted entity video is exempt from the coverage gate', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async () => json(pages([videoPage('Generic unrelated clip')]))) as unknown as typeof fetch;

  const out = await lookupEntityMedia(tenTokenTopic({ p10Video: 'Generic_unrelated_clip.webm' }), ctx(0));
  assert.equal(out.filter((c) => c.kind === 'video').length, 1, 'trusted P10 stays exempt from R5');
});
// --- R5b: the disambiguator is a hard requirement for Commons videos ----------

test('R5b: nameCoverage reports the raw disambiguator match count', async () => {
  const { nameCoverage } = await import('../server/mediaQuery.js');
  const r = nameCoverage('myth archival footage', ['conspiracy', 'theory'], ['myth']);
  assert.equal(r.matchedDisamb, 1);
  const r2 = nameCoverage('generic footage', ['conspiracy', 'theory'], ['myth']);
  assert.equal(r2.matchedDisamb, 0);
});

test('R5b: a video matching zero disambiguator tokens is rejected', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = decodeURIComponent(String(input));
    if (url.includes('filetype:video')) return json(pages([videoPage('Conspiracy theory archival footage')]));
    return json(pages([]));
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(
    tenTokenTopic({
      title: 'Conspiracy theory (myth)',
      clean: 'conspiracy theory',
      tokens: ['conspiracy', 'theory'],
      disambiguator: 'myth',
    }),
    ctx()
  );
  assert.deepEqual(
    out.filter((c) => c.kind === 'video'),
    [],
    'off-disambig video must not pass the name gate (W5)'
  );
});

test('R5b: a video matching a disambiguator token passes', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = decodeURIComponent(String(input));
    if (url.includes('filetype:video')) return json(pages([videoPage('Myth conspiracy theory footage')]));
    return json(pages([]));
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(
    tenTokenTopic({
      title: 'Conspiracy theory (myth)',
      clean: 'conspiracy theory',
      tokens: ['conspiracy', 'theory'],
      disambiguator: 'myth',
    }),
    ctx()
  );
  assert.equal(out.filter((c) => c.kind === 'video').length, 1);
});

test('R5b: a trusted P10 video is exempt from the disambiguator requirement', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async () => json(pages([videoPage('Generic unrelated clip')])) ) as unknown as typeof fetch;

  const out = await lookupEntityMedia(
    tenTokenTopic({
      title: 'Conspiracy theory (myth)',
      clean: 'conspiracy theory',
      tokens: ['conspiracy', 'theory'],
      disambiguator: 'myth',
      p10Video: 'Generic_unrelated_clip.webm',
    }),
    ctx(0)
  );
  assert.equal(out.filter((c) => c.kind === 'video').length, 1, 'trusted stays exempt');
});

test('R5b: a stopword-only disambiguator (tokenizes to []) rejects nothing', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = decodeURIComponent(String(input));
    if (url.includes('filetype:video')) return json(pages([videoPage('Conspiracy theory archival footage')]));
    return json(pages([]));
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(
    tenTokenTopic({
      title: 'Conspiracy theory (the)',
      clean: 'conspiracy theory',
      tokens: ['conspiracy', 'theory'],
      disambiguator: 'the',
    }),
    ctx()
  );
  assert.equal(
    out.filter((c) => c.kind === 'video').length,
    1,
    'an empty tokenized disambiguator must not mass-reject (critic BLOCKER 2)'
  );
});

test('R5b: a topic with no clean tokens keeps coverage 1 (gate no-op, pinned)', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = decodeURIComponent(String(input));
    if (url.includes('filetype:video')) return json(pages([videoPage('Zephyr Quartz Lantern Compass Marble footage')]));
    return json(pages([]));
  }) as unknown as typeof fetch;

  const out = await commonsAdapter.search(tenTokenTopic({ clean: 'the and of', tokens: [] }), ctx());
  assert.equal(out.filter((c) => c.kind === 'video').length, 1, 'empty clean tokens -> coverage 1 (pre-existing behavior pinned)');
});

// --- R6: entity P10 videos are not privileged winners -------------------------

const P10_TOPIC = tenTokenTopic({ p10Video: 'Entity_clip.webm', p18Image: 'Entity_photo.jpg' });

async function entityLookup(t: import('node:test').TestContext, videoInfo: Record<string, unknown>, imageInfo?: Record<string, unknown>) {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async () =>
    json(
      pages([
        videoPage('Entity clip', { imageinfo: videoInfo }),
        imagePage('Entity photo'),
      ])
    )) as unknown as typeof fetch;
  return lookupEntityMedia(P10_TOPIC, ctx(0));
}

test('R6: a P10 video with unknown dimensions is rejected', async (t) => {
  const out = await entityLookup(t, { width: undefined, height: undefined });
  assert.equal(out.filter((c) => c.kind === 'video').length, 0, 'unknown dims must not pass the video floor');
});

test('R6: a P10 video below 640x360 is rejected', async (t) => {
  const out = await entityLookup(t, { width: 640, height: 359 });
  assert.equal(out.filter((c) => c.kind === 'video').length, 0);
});

test('R6: a P10 video at 1280x720 is accepted', async (t) => {
  const out = await entityLookup(t, { width: 1280, height: 720 });
  assert.equal(out.filter((c) => c.kind === 'video').length, 1);
});

test('R6: P10 video relevance is computed, not forced; P18 image stays forced', async (t) => {
  const out = await entityLookup(t, { width: 1280, height: 720 });
  const vid = out.find((c) => c.kind === 'video');
  const img = out.find((c) => c.kind === 'image');
  assert.ok(vid && img, 'both entity media present');
  assert.ok(vid.features.relevance < 1, 'P10 video keeps computed relevance');
  assert.equal(img.features.relevance, 1, 'P18 image keeps forced relevance');
});

test('R6: P10 video with no parsable Length fails the R1 duration gate', async (t) => {
  const out = await entityLookup(t, { width: 1280, height: 720, extmetadata: { LicenseShortName: { value: 'CC0' } } });
  const vid = out.find((c) => c.kind === 'video');
  assert.ok(vid, 'adapter serves it (R1 is the choke point duty, not the adapter)');
  const { passHardGates } = await import('../server/mediaScoring.js');
  const gate = passHardGates(vid);
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'duration');
});

test('R6: P10 video over the duration cap fails the R1 gate', async (t) => {
  const out = await entityLookup(t, { width: 1280, height: 720, extmetadata: { LicenseShortName: { value: 'CC0' }, Length: { value: '900' } } });
  const vid = out.find((c) => c.kind === 'video');
  assert.ok(vid);
  const { passHardGates } = await import('../server/mediaScoring.js');
  const gate = passHardGates(vid);
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'duration');
});

// --- R7: video search prefers the entity's Commons category -------------------

function recordingFetch(t: import('node:test').TestContext, videoResponder: (url: string) => unknown) {
  const origFetch = globalThis.fetch;
  const queries: string[] = [];
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = decodeURIComponent(String(input));
    queries.push(new URL(String(input)).searchParams.get('gsrsearch') || String(input));
    return json(videoResponder(url) as never);
  }) as unknown as typeof fetch;
  return queries;
}

const CAT_TOPIC = tenTokenTopic({ commonsCategory: 'Category:Zephyr quartz artifacts' });

test('R7: the first video query is incategory-scoped when a category exists', async (t) => {
  const queries = recordingFetch(t, (url) =>
    url.includes('filetype:video') && url.includes('incategory:') ? pages([videoPage('Zephyr Quartz Lantern Compass Marble footage')]) : pages([])
  );
  const out = await commonsAdapter.search(CAT_TOPIC, ctx());
  const videoQueries = queries.filter((q) => q.includes('filetype:video'));
  assert.ok(videoQueries.length >= 1, 'a video query was issued');
  assert.ok(videoQueries[0].includes('incategory:Zephyr quartz artifacts'), `first video query is category-scoped, got: ${videoQueries[0]}`);
  assert.equal(out.filter((c) => c.kind === 'video').length, 1, 'the scoped hit is served');
});

test('R7: the ladder still runs when the scoped query yields nothing', async (t) => {
  const queries = recordingFetch(t, (url) =>
    url.includes('filetype:video') && !url.includes('incategory:Zephyr')
      ? pages([videoPage('Zephyr Quartz Lantern Compass Marble footage')])
      : pages([])
  );
  const out = await commonsAdapter.search(CAT_TOPIC, ctx());
  assert.equal(out.filter((c) => c.kind === 'video').length, 1, 'plain ladder is the fallback');
  const videoQueries = queries.filter((q) => q.includes('filetype:video'));
  assert.ok(videoQueries.length >= 2, 'both scoped and plain video queries ran');
});

test('R7: no scoped query when the topic has no category', async (t) => {
  const queries = recordingFetch(t, () => pages([videoPage('Zephyr Quartz Lantern Compass Marble footage')]));
  await commonsAdapter.search(tenTokenTopic(), ctx());
  const scoped = queries.filter((q) => q.includes('incategory:') && !q.includes('Featured pictures'));
  assert.deepEqual(scoped, [], 'no category -> no scoped query');
});

test('R7: rungsLeft 1 (image-fallback call) issues NO scoped query', async (t) => {
  const queries = recordingFetch(t, () => pages([]));
  await commonsAdapter.search(CAT_TOPIC, ctx(1));
  const scopedVideo = queries.filter((q) => q.includes('filetype:video') && q.includes('incategory:'));
  assert.deepEqual(scopedVideo, [], 'the single-rung image-fallback call keeps its rung (critic BLOCKER 1)');
});
