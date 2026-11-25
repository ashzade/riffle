import test from 'node:test';
import assert from 'node:assert/strict';

import { galleryToSeedCandidates } from '../server/contentPool.js';
import { gateAndScore } from '../server/mediaScoring.js';
import { ArticleMediaItem } from '../server/articleMedia.js';
import { MediaCandidate, TopicProfile } from '../server/types.js';

function item(partial: Partial<ArticleMediaItem> & { filename: string; url: string }): ArticleMediaItem {
  return {
    thumbUrl: partial.url,
    width: 1024,
    height: 768,
    mime: 'image/jpeg',
    type: 'image',
    section: '',
    caption: '',
    license: 'CC BY-SA 4.0',
    showInGallery: true,
    ...partial,
  };
}

const gearsTopic: TopicProfile = {
  title: 'The Antikythera Mechanism seed-test',
  category: 'History',
  clean: 'antikythera mechanism',
  tokens: ['antikythera', 'mechanism'],
  aliases: [],
  summary:
    'A hand-driven Bronze Age astronomical computer from ancient Greece used gear wheels ' +
    'to predict eclipses and planetary positions centuries before similar devices appeared anywhere.',
};

test('seeds carry license, dimensions, and section context through the mapping', () => {
  const seeds = galleryToSeedCandidates([
    item({
      filename: 'Antikyther_mechanism_gears.jpg',
      url: 'https://upload.wikimedia.org/wikipedia/commons/1/12/Antikyther_mechanism_gears.jpg',
      thumbUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/12/Antikyther_mechanism_gears.jpg/800px-Antikyther_mechanism_gears.jpg',
      caption: 'Bronze gear wheels of the Antikythera mechanism',
      section: 'Mechanism',
      artist: 'Test Author',
      license: 'CC BY-SA 4.0',
    }),
  ]);
  assert.equal(seeds.length, 1);
  const s = seeds[0];
  assert.equal(s.kind, 'image');
  assert.equal(s.license, 'CC BY-SA 4.0');
  assert.equal(s.width, 1024);
  assert.equal(s.height, 768);
  assert.deepEqual(s.categories, ['Mechanism']);
  assert.ok(s.title.includes(' ') && !s.title.includes('_'), 'underscores become spaces');
  assert.ok(s.attribution.startsWith('Test Author'), 'artist kept in attribution');
  assert.ok(s.keys.length >= 1, 'canonical keys present for dead/reported checks');
});

test('audio and interface artifacts never become seeds', () => {
  const seeds = galleryToSeedCandidates([
    item({ filename: 'Spoken article intro.ogg', url: 'https://upload.wikimedia.org/a/b/intro.ogg', type: 'audio', mime: 'audio/ogg' }),
    item({ filename: 'Commons-logo.png', url: 'https://upload.wikimedia.org/a/b/Commons-logo.png' }),
    item({ filename: 'Antikythera replica', url: '', type: 'image' }),
  ]);
  assert.deepEqual(seeds, []);
});

test('in-article video items map as video seeds', () => {
  const seeds = galleryToSeedCandidates([
    item({
      filename: 'Antikythera_mechanism_model.webm',
      url: 'https://upload.wikimedia.org/a/b/Antikythera_mechanism_model.webm',
      type: 'video',
      mime: 'video/webm',
      license: 'CC0',
    }),
  ]);
  assert.equal(seeds.length, 1);
  assert.equal(seeds[0].kind, 'video');
});

test('a seed competes in the shared pool and outranks a same-name decoy', () => {
  const seed = galleryToSeedCandidates([
    item({
      filename: 'Antikyther_mechanism_gears.jpg',
      url: 'https://upload.wikimedia.org/wikipedia/commons/1/12/Antikyther_mechanism_gears.jpg',
      caption: 'Bronze gear wheels of the Antikythera mechanism',
      section: 'Mechanism',
    }),
  ])[0];
  const decoy: MediaCandidate = {
    source: 'commons',
    tier: 4,
    kind: 'image',
    url: 'https://upload.wikimedia.org/wikipedia/commons/9/99/Modern_industrial_gearbox_factory.jpg',
    title: 'Modern industrial gearbox factory gears',
    description: 'Steel gears in a gearbox assembly plant',
    width: 1200,
    height: 800,
    license: 'CC BY-SA 4.0',
    attribution: 'Someone — Wikimedia Commons',
    features: { relevance: 0.9, quality: 0.9, visual: 0.9 },
    provenance: { query: 'antikythera mechanism', rung: 1, rank: 1 },
    keys: ['https://upload.wikimedia.org/wikipedia/commons/9/99/Modern_industrial_gearbox_factory.jpg'],
  };
  const scored = gateAndScore([decoy, seed], gearsTopic, { judge: false });
  assert.ok(scored.length >= 1);
  assert.equal(scored[0].url, seed.url, 'the editor-placed article image wins the shared pool');
});
