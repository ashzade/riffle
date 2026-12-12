// Audit Fix #3 ([QW3] <- [F11], docs/AUDIT_REPORT_SIMPLIFIED.md §1.3): the
// audit's second half — "add minimal component-test coverage for feed/deck
// surfaces." F11's complaint was that UI regressions were effectively unguarded:
// the only frontend verification rode on the browser-gated a11y suite (which was
// itself red at the audit commit).
//
// This branch's suite is green again (the a11y harness was repaired post-audit),
// and the repo's established component-test pattern is `react-dom/server` —
// there is no DOM harness (no jsdom, no Testing Library), and inventing one is
// exactly the heavy dependency the minimal-footprint rule says not to add. So
// this file follows that pattern (see tests/endOfDeckHonesty.test.ts,
// tests/headingOutline.test.ts, tests/adr0005SourceAffordance.test.ts): render
// the REAL deck surfaces to a markup string and assert the reader-facing
// contract they must keep carrying.
//
// Scope is deliberately minimal: the two surfaces every deck has — the narrative
// hook (first impression) and the summary/takeaway (end of deck). The assertions
// are the regressions that would silently ship: a render-time crash, the hook
// copy disappearing, or the sourcing/save affordances (the product's trust
// guarantees) dropping out. Interaction-level behaviour stays with the a11y
// browser suite; this is the render-level net underneath it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { NarrativeHookCard } from '../src/components/cards/NarrativeHookCard.js';
import { SummaryCard } from '../src/components/cards/SummaryCard.js';

const SOURCE_URL = 'https://en.wikipedia.org/wiki/Chernobyl';
const HOOK_COPY = 'At 1:23 a.m. the reactor exploded.';

function hookFixture() {
  const card = {
    id: 'deck-card-1',
    topicId: 'topic_deck-card-1',
    topicSlug: 'chernobyl-disaster',
    topicDisplayName: 'Chernobyl disaster',
    cardType: 'narrative',
    title: 'The Chernobyl disaster',
    focusTag: 'PRIMARY OVERVIEW',
    extractText: HOOK_COPY,
    mediaType: 'text_dominant',
    sourceUrl: SOURCE_URL,
    sourceRevisionId: '1385265076',
    citationsCount: 120,
    historicalRevisions: 900,
    globalDailyReaders: 50000,
    wikipediaClicks: 10000,
    citationClicks: 10,
    dwellTimeSeconds: 0,
    attentionVelocity: 0.5,
    articleWordCount: 12000,
    internalLinksDegree: 400,
  };
  const topic = {
    id: 'topic_deck-card-1',
    cardId: 'deck-card-1',
    slug: 'chernobyl-disaster',
    displayName: 'Chernobyl disaster',
    category: 'PRIMARY OVERVIEW',
    searchQueries: [],
    articleWordCount: 12000,
    internalLinksDegree: 400,
    isBiography: false,
    rollingAttentionVelocity: 0,
    featuredQuote: '',
    estimatedReadSeconds: 180,
    leadImage: '',
    leadAttribution: 'Pipeline',
    wikipediaSlug: 'Chernobyl_disaster',
    sourceLabel: 'Wiki',
    cards: [card],
  };
  return { card, topic };
}

/** SummaryCard's fixture: three content cards produce the one takeaway it renders. */
function summaryFixture() {
  const mk = (id: string, extractText: string) => ({ id, extractText, sourceUrl: SOURCE_URL });
  const topic = {
    id: 't1',
    cardId: 'card-1',
    displayName: 'Octopus',
    sourceLabel: 'Wiki',
    estimatedReadSeconds: 60,
    cards: [mk('c0', 'Octopuses keep changing as they grow older.'), mk('c1', 'Older octopuses stop hunting prey.'), mk('c2', 'They survive on scavenged food instead.')],
  };
  return { card: mk('summary', 'Key takeaways of the story.'), topic };
}

/** SSR escapes apostrophes/slashes; assert against readable copy. */
function decode(html: string): string {
  return html.replace(/&#x27;/g, "'").replace(/&#x2F;/g, '/').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

test('the hook surface renders its copy, sourcing link, and save affordance', () => {
  const { card, topic } = hookFixture();
  // A render-time crash throws here and fails the test — that is the point of a
  // render-level net: a prop-shape change that breaks the hook ship-blocks red.
  // `as never` matches the repo's existing render-test pattern (the fixture is a
  // plain object, not the strictly-typed FeedCard/TopicDirectoryItem).
  const html = decode(
    renderToStaticMarkup(createElement(NarrativeHookCard, { card, topic, isActive: true } as never))
  );

  assert.ok(html.includes('<article'), 'the hook is a deck card surface (<article>)');
  assert.ok(html.includes(HOOK_COPY), 'the hook copy the reader is captured by must render');
  assert.ok(html.includes('Chernobyl disaster'), 'the topic the hook belongs to must be named');
  // The sourcing wedge / trust guarantee: every card credits where it came from.
  assert.ok(
    html.includes('Read the full source article on Wiki'),
    'the hook must carry its source-attribution affordance (the audit\'s trust wedge)'
  );
  // V1 device-only save is a core deck affordance.
  assert.ok(html.includes('Save this topic on this device'), 'the hook must carry the save affordance');
});

test('the summary surface renders its takeaway heading, sourcing link, and save affordance', () => {
  const { card, topic } = summaryFixture();
  const html = decode(renderToStaticMarkup(createElement(SummaryCard, { card, topic } as never)));

  assert.ok(html.includes('<article'), 'the summary is a deck card surface (<article>)');
  assert.ok(
    html.includes('Key Takeaways'),
    'the end-of-deck takeaway heading is the reader\'s completion anchor — it must render'
  );
  assert.ok(
    html.includes('Read full article on Wiki'),
    'the summary must carry its source-attribution affordance'
  );
  assert.ok(html.includes('Save this topic on this device'), 'the summary must carry the save affordance');
});