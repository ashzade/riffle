import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applySemanticJudge,
  isSemanticJudgeEnabled,
  semanticRelevance,
  type GatedCandidate,
} from '../server/mediaScoring.js';
import { MediaCandidate, TopicProfile } from '../server/types.js';

const FLAG = 'MEDIA_FLAG_SEMANTIC_JUDGE';

function withFlag(value: string | undefined, fn: () => void) {
  const saved = process.env[FLAG];
  if (value === undefined) delete process.env[FLAG];
  else process.env[FLAG] = value;
  try {
    fn();
  } finally {
    if (saved === undefined) delete process.env[FLAG];
    else process.env[FLAG] = saved;
  }
}

function cand(partial: Partial<MediaCandidate> & { url: string; title: string }): GatedCandidate {
  const base: MediaCandidate = {
    source: 'commons',
    tier: 4,
    kind: 'image',
    license: 'CC BY-SA 4.0',
    attribution: 'Test Author — Wikimedia Commons',
    features: { relevance: 0.5, quality: 0.7, visual: 0.5 },
    provenance: { query: 'test', rung: 1, rank: 1 },
    keys: [partial.url],
    ...partial,
  } as MediaCandidate;
  return { ...base, score: 0.5 };
}

const mechanismTopic: TopicProfile = {
  title: 'The Antikythera Mechanism judge-test',
  category: 'History',
  clean: 'antikythera mechanism',
  tokens: ['antikythera', 'mechanism'],
  aliases: [],
  summary:
    'A hand-driven Bronze Age astronomical computer from ancient Greece used gear wheels ' +
    'to predict eclipses and planetary positions centuries before similar devices appeared anywhere.',
};

test('the semantic judge is opt-in: absent env means disabled', () => {
  withFlag(undefined, () => assert.equal(isSemanticJudgeEnabled(), false));
  withFlag('false', () => assert.equal(isSemanticJudgeEnabled(), false));
  withFlag('true', () => assert.equal(isSemanticJudgeEnabled(), true));
});

test('flagged off, ranking passes through untouched', () => {
  withFlag(undefined, () => {
    const list = [
      cand({ url: 'https://example.org/a-judge-off.jpg', title: 'Antikythera gear wheel' }),
      cand({ url: 'https://example.org/b-judge-off.jpg', title: 'Gearbox plant' }),
    ];
    const judged = applySemanticJudge(list, mechanismTopic);
    assert.deepEqual(
      judged.map((c) => c.score),
      list.map((c) => c.score)
    );
  });
});

test('a topic without a summary cannot be judged: candidates pass through', () => {
  withFlag('true', () => {
    const list = [cand({ url: 'https://example.org/no-summary.jpg', title: 'Anything' })];
    const judged = applySemanticJudge(list, { ...mechanismTopic, summary: '' });
    assert.equal(judged[0].score, list[0].score);
  });
});

test('flagged on, a same-name-different-thing asset loses to topical ones', () => {
  withFlag('true', () => {
    const onTopic = cand({
      url: 'https://example.org/antikythera-gear-judge-on.jpg',
      title: 'Antikythera gear wheel',
      description: 'bronze cog recovered from the ancient greek astronomical computer',
    });
    onTopic.score = 0.8;

    // Wins the raw score despite describing automobile manufacture: it only
    // "matches" through gear vocabulary.
    const offTopic = cand({
      url: 'https://example.org/gearbox-assembly-judge-on.jpg',
      title: 'Modern transmission gearbox',
      description: 'automobile assembly line manufacturing plant',
    });
    offTopic.score = 0.85;

    const alsoOnTopic = cand({
      url: 'https://example.org/eclipse-dial-judge-on.jpg',
      title: 'Planetary position dial',
      description: 'bronze eclipse prediction dial from antiquity',
    });
    alsoOnTopic.score = 0.75;

    const judged = applySemanticJudge([onTopic, offTopic, alsoOnTopic], mechanismTopic);
    const byUrl = new Map(judged.map((c) => [c.url, c.score]));

    assert.ok(
      byUrl.get(offTopic.url)! < offTopic.score,
      'the off-topic candidate must be penalised'
    );
    assert.equal(byUrl.get(onTopic.url), 0.8, 'topical candidates keep their score');
    assert.ok(
      byUrl.get(onTopic.url)! > byUrl.get(offTopic.url)!,
      'after judging, the topical asset ranks above the name collision'
    );
  });
});

test('semanticRelevance degrades to 0 without usable text', () => {
  withFlag('true', () => {
    assert.equal(
      semanticRelevance(cand({ url: 'https://example.org/x.jpg', title: 'a b' }), {
        ...mechanismTopic,
        title: 'short-summary-judge-test',
        summary: 'two words',
      }),
      0
    );
    assert.equal(
      semanticRelevance(cand({ url: 'https://example.org/y.jpg', title: '' }), mechanismTopic),
      0
    );
  });
});

test('absolute similarity floor penalizes homogeneous off-topic video pools', () => {
  withFlag('true', () => {
    const auroraTopic: TopicProfile = {
      title: 'Aurora (aircraft)',
      category: 'Legend',
      clean: 'Aurora',
      disambiguator: 'aircraft',
      tokens: ['aurora'],
      aliases: [],
      summary:
        'Aurora is a rumored mid-1980s American reconnaissance aircraft with no substantial evidence it was ever built or flown.',
    };
    const clips = [1, 2, 3].map((n) => {
      const c = cand({
        url: `https://example.org/borealis-${n}.webm`,
        title: `Aurora borealis timelapse ${n}`,
        description: 'northern lights dancing over snowy forest night sky',
        kind: 'video',
      });
      c.score = 0.85;
      return c;
    });
    const judged = applySemanticJudge(clips, auroraTopic);
    for (const c of judged) {
      assert.ok(c.score <= 0.5, `expected off-topic clip penalized below floor, got ${c.score}`);
    }
  });
});

