// story: e08s01 — the served deck screen has an audible deck boundary.
//
// Story e08.1: "Every deck is named". The pre-fix tree is a flat run of
// same-level titles — every card variant renders its topic title as an <h1>,
// no deck section carries an accessible name, and the windowed adjacent slide
// duplicates the title at the same level. The decided post-fix outline
// (story spec §"Decision before code") is:
//
//   h1  Riffle            IntroCard wordmark ×2 (mutually-exclusive layouts)
//   h1  <loading title>   LoadingSlide — mutually-exclusive surface state
//     h2  <topic>         NEW sr-only deck heading per TopicRow section,
//                         id="deck-heading-<topic.id>", section aria-labelledby → it
//       h3  <card title>  the 12 card-title h1 sites demoted (tag only)
//
// This repo has no DOM harness (no jsdom, no Testing Library), so per the
// pattern set by e02s03 (endOfDeckHonesty.test.ts) the render assertions use
// react-dom/server on the real components, and the site-level pins use source
// reads on the files named in the decision table. The rendered-page gate on
// the served page is task 4 of the capsule (scripts/lib/heading-outline-page.js);
// this test pins the tree that gate will assert.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { SummaryCard } from '../src/components/cards/SummaryCard';

const repo = new URL('..', import.meta.url);
const readSrc = (p: string): string => readFileSync(new URL(p, repo), 'utf8');

/** Deck fixture — the proven shape from tests/endOfDeckHonesty.test.ts. */
function fixture() {
  const mk = (id: string, extractText: string) => ({
    id,
    extractText,
    sourceUrl: 'https://en.wikipedia.org/wiki/Octopus',
  });
  const card = mk('summary', 'Key takeaways of the story.');
  const topic = {
    id: 't1',
    cardId: 'card-1',
    displayName: 'Octopus',
    sourceLabel: 'Wiki',
    estimatedReadSeconds: 60,
    cards: [
      mk('c0', 'Octopuses keep changing as they grow older.'),
      mk('c1', 'Older octopuses stop hunting prey.'),
      mk('c2', 'They survive on scavenged food instead.'),
    ],
  };
  return { card, topic };
}

// ---------------------------------------------------------------------------
// Rendered tree — what a reader's heading list actually contains.
// ---------------------------------------------------------------------------

test('SummaryCard renders its topic title as h3, never as h1', () => {
  const { card, topic } = fixture();
  const html = renderToStaticMarkup(createElement(SummaryCard, { card, topic } as never));
  assert.ok(!html.includes('<h1'), 'SummaryCard must not render an <h1> card title');
  assert.ok(
    html.includes('<h3') && html.includes('Octopus'),
    'SummaryCard must render the topic title as an <h3> under the deck heading',
  );
});

// ---------------------------------------------------------------------------
// Site pins — the decision table from the story spec, one behavior per file.
// ---------------------------------------------------------------------------

test('card-title heading sites are demoted to h3 across the four card variants', () => {
  const cardSources: Array<[string, number]> = [
    ['src/components/cards/IntroCard.tsx', 0], // wordmark-only file: zero card-title sites
    ['src/components/cards/NarrativeHookCard.tsx', 5],
    ['src/components/cards/StatementTwistCard.tsx', 5],
    ['src/components/cards/SummaryCard.tsx', 2],
  ];
  for (const [path, h3min] of cardSources) {
    const src = readSrc(path);
    if (h3min > 0) {
      assert.ok(!src.includes('<h1'), `${path} must not keep an <h1> card title`);
    }
    const h3count = (src.match(/<h3\b/g) ?? []).length;
    assert.ok(h3count >= h3min, `${path} must carry >= ${h3min} <h3> card-title site(s)`);
  }
});

test('IntroCard keeps the wordmark as the page-level h1 — both layout variants', () => {
  const src = readSrc('src/components/cards/IntroCard.tsx');
  const h1count = (src.match(/<h1\b/g) ?? []).length;
  assert.equal(h1count, 2, 'the wordmark holds exactly two h1 sites (wide + narrow layout)');
  assert.ok(
    /\bRiffle\b/.test(src),
    'the intro h1 sites are the Riffle wordmark',
  );
});

test('TopicRow names its deck section: sr-only h2 + aria-labelledby', () => {
  const src = readSrc('src/components/TopicRow.tsx');
  assert.ok(
    /aria-labelledby=/.test(src),
    'the deck <section> must be named via aria-labelledby (the section is the deck boundary)',
  );
  assert.ok(
    /deck-heading-/.test(src) && /sr-only/.test(src) && /displayName/.test(src),
    'each TopicRow section carries an sr-only <h2 id="deck-heading-…"> with the topic display name',
  );
});

test('non-deck headings hold their decided levels', () => {
  const loading = readSrc('src/components/LoadingSlide.tsx');
  assert.ok(loading.includes('<h1'), 'LoadingSlide keeps its surface <h1>');
  assert.ok(loading.includes('<h2'), 'LoadingSlide keeps its <h2> sub-heading');
  // The gate grades this kept h1 as a surface state, not a card title — structurally, via the
  // status/live-region exclusion in the probe. Pin both halves of that bargain.
  assert.ok(
    /role="status"/.test(loading),
    'LoadingSlide keeps role="status" so the heading probe exempts its headline',
  );
  const probe = readSrc('scripts/lib/heading-outline-page.js');
  assert.ok(
    probe.includes('role="status"') && probe.includes('inStatusSurface'),
    'the heading probe exempts h1s inside status/live surfaces from the card-title finding',
  );
  const retired = readSrc('src/components/RetiredLandingCard.tsx');
  assert.ok(retired.includes('<h2'), 'RetiredLandingCard keeps its <h2>');
  const drawer = readSrc('src/components/SavedDrawer.tsx');
  assert.ok(drawer.includes('<h2'), 'SavedDrawer keeps its region <h2>');
  const header = readSrc('src/components/TopicHeader.tsx');
  assert.ok(
    header.includes('<h2') && !header.includes('<h3'),
    'TopicHeader is orphaned — untouched by this story, decision recorded in the spec',
  );
});

test('the served src tree carries aria-labelledby — the deck-boundary contract exists in code', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(new URL(dir, repo), { withFileTypes: true })) {
      const rel = dir + entry.name;
      if (entry.isDirectory()) walk(rel + '/');
      else if (entry.name.endsWith('.tsx')) files.push(rel);
    }
  };
  walk('src/');
  const labelled = files.filter((f) => readSrc(f).includes('aria-labelledby'));
  assert.ok(
    labelled.length > 0,
    'at least one served component must name a region via aria-labelledby (was: 0 hits)',
  );
});
