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
// Scope is deliberately minimal: the surfaces every deck has — the narrative
// hook (first impression), the statement/twist (mid-deck), and the summary/
// takeaway (end of deck). The assertions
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
import { StatementTwistCard } from '../src/components/cards/StatementTwistCard.js';

const SOURCE_URL = 'https://en.wikipedia.org/wiki/Chernobyl';
const HOOK_COPY = 'At 1:23 a.m. the reactor exploded.';
const TWIST_COPY = 'Reactor number four ran without the guards the design demanded.';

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
    cards: [mk('c0', 'Octopuses keep changing as they grow older.'), mk('c1', 'Older octopuses stop hunting prey. More context: https://en.wikipedia.org/wiki/Octopus.'), mk('c2', 'They survive on scavenged food instead of hunting prey.')],
  };
  return { card: mk('summary', 'Key takeaways of the story.'), topic };
}

/**
 * StatementTwistCard's fixture: a text-only twist card — no media URL and
 * mediaType 'text_dominant' force the Mode B text-only branch, so the render is
 * deterministic and free of the media viewer. extractText ends in punctuation
 * and carries no citation markers, so cleanText (stripCitations +
 * ensureTerminalPunctuation) renders it verbatim. Mirrors summaryFixture's
 * minimalism — the existing tests prove CardMoreMenu/SaveButton SSR fine
 * without feedPool.
 */
function twistFixture() {
  const card = {
    id: 'twist-card-1',
    topicId: 'topic_twist-card-1',
    topicSlug: 'chernobyl-disaster',
    topicDisplayName: 'Chernobyl disaster',
    cardType: 'statement',
    title: 'A number nobody questioned',
    focusTag: 'TIMELINE',
    extractText: TWIST_COPY,
    mediaType: 'text_dominant',
    sourceUrl: SOURCE_URL,
  };
  const topic = {
    id: 'topic_twist-card-1',
    cardId: 'twist-card-1',
    displayName: 'Chernobyl disaster',
    sourceLabel: 'Wiki',
    cards: [card],
  };
  return { card, topic };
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

test('the statement/twist surface renders its copy, category label, sourcing link, and save affordance', () => {
  const { card, topic } = twistFixture();
  // Closes AUDIT-RESULTS item 4 ([QW3]): StatementTwistCard is a live deck
  // surface (src/components/TopicRow.tsx) and had no render-level net. A
  // render-time crash throws here and fails the test — the same ship-blocker
  // contract the hook and summary tests pin. No window stub ⇒ SSR default ⇒
  // the wide branch renders.
  const html = decode(
    renderToStaticMarkup(createElement(StatementTwistCard, { card, topic } as never))
  );

  assert.ok(html.includes('<article'), 'the statement card is a deck card surface (<article>)');
  // The twist IS the card's reason to exist: the copy must render verbatim —
  // stripCitations/ensureTerminalPunctuation may clean, never drop or rewrite.
  assert.ok(html.includes(TWIST_COPY), 'the twist copy the statement exists to deliver must render');
  // Content-derived category label (never positional): TIMELINE must survive.
  assert.ok(html.includes('TIMELINE'), 'the category label must render on the source row');
  // The sourcing wedge / trust guarantee: every card credits where it came from.
  assert.ok(
    html.includes('Read the full source article on Wiki'),
    'the statement must carry its source-attribution affordance (the audit\'s trust wedge)'
  );
  // V1 device-only save is a core deck affordance — SaveButton renders whenever
  // topic is present, and losing it would silently drop a save path.
  assert.ok(html.includes('Save this topic on this device'), 'the statement must carry the save affordance');
  // Class-of-bug guard (same family as BUG-2026-12-12T17-22-45Z): the
  // `// story: e06s02 …` block at StatementTwistCard.tsx:127-129 sits in a
  // valid JS-comment position inside the `{topic && (…)}` expression container
  // today, so it renders nothing — this pins that it can NEVER migrate into
  // JSX children position and leak as visible prose.
  const visibleText = html.replace(/<[^>]+>/g, ' ');
  assert.ok(!/(^|[^:])\/\//.test(visibleText), 'no // text may appear outside a :// URL scheme (statement surface)');
  assert.ok(!visibleText.includes('story: e06s02'), 'the story-comment marker must not render on the statement surface');
});

// Regression guard for BUG-2026-12-12T17-22-45Z: two `// story: e06s02 …` note
// blocks sat in JSX children position in SummaryCard's renderSourceCategoryRow,
// where `//` is literal text — they rendered as visible prose atop every Key
// Takeaways card in both layouts (fixed in c1e8afa by converting them to JSX
// comments; RED sha: 5663314, the pre-fix main). These tests pin the
// render-level contract: no `//`-prefixed metadata comment text may ever appear
// in the rendered takeaway surface, while human-readable content — including a
// legitimate `//` inside a URL — stays intact. Layout control: useLayoutMode()
// defaults to isWide under SSR (no window); the mobile case stubs a minimal
// globalThis.window so the useState initializer computes mode 'mobile'.
test('the summary surface renders no // metadata comment text (wide layout)', () => {
  const { card, topic } = summaryFixture();
  // No window stub: SSR default ⇒ isWide: true ⇒ the wide branch renders.
  const html = decode(renderToStaticMarkup(createElement(SummaryCard, { card, topic } as never)));
  const visibleText = html.replace(/<[^>]+>/g, ' ');

  // Class-of-bug guard: every `//` in visible text must be part of a `://` URL
  // scheme. Any `//`-prefixed comment leak — any story id, any position — fails.
  assert.ok(!/(^|[^:])\/\//.test(visibleText), 'no // text may appear outside a :// URL scheme (wide layout)');
  // The exact pre-fix markers, verbatim.
  assert.ok(!visibleText.includes('story: e06s02'), 'the pre-fix story-comment marker must not render (wide layout)');
  // Human content intact — headings, all three takeaways (incl. the URL-bearing one), both affordances.
  assert.ok(visibleText.includes('Key Takeaways'), 'the takeaway heading must render (wide layout)');
  assert.ok(visibleText.includes('Octopuses keep changing as they grow older.'), 'takeaway 1 must render (wide layout)');
  assert.ok(
    visibleText.includes('More context: https://en.wikipedia.org/wiki/Octopus.'),
    'the URL-bearing takeaway sentence must render verbatim (wide layout)'
  );
  assert.ok(visibleText.includes('They survive on scavenged food instead of hunting prey.'), 'takeaway 3 must render (wide layout)');
  // The affordance copy lives in aria-label/title attributes, so check the markup;
  // the // guards below run against tag-stripped visible text.
  assert.ok(html.includes('Read full article on Wiki'), 'the source affordance must render (wide layout)');
  assert.ok(html.includes('Save this topic on this device'), 'the save affordance must render (wide layout)');
  // False-positive control: a legitimate `//` inside a URL is NOT stripped or flagged.
  assert.ok(visibleText.includes('https://en.wikipedia.org/wiki/Octopus'), 'the URL-bearing takeaway keeps its :// verbatim (wide layout)');
});

test('the summary surface renders no // metadata comment text (mobile layout)', () => {
  const { card, topic } = summaryFixture();
  // Minimal window stub ⇒ useLayoutMode computes mode 'mobile' ⇒ isWide: false
  // ⇒ the mobile branch renders. useEffect never runs under SSR, so only the
  // useState initializer consumes the stub; the stub is restored in finally so
  // it cannot leak into other tests in this file.
  const hadWindow = 'window' in globalThis;
  const priorWindow = (globalThis as { window?: unknown }).window;
  try {
    (globalThis as { window?: unknown }).window = {
      innerWidth: 390,
      innerHeight: 844,
      matchMedia: () => ({ matches: false }),
    };
    const html = decode(renderToStaticMarkup(createElement(SummaryCard, { card, topic } as never)));
    const visibleText = html.replace(/<[^>]+>/g, ' ');

    assert.ok(!/(^|[^:])\/\//.test(visibleText), 'no // text may appear outside a :// URL scheme (mobile layout)');
    assert.ok(!visibleText.includes('story: e06s02'), 'the pre-fix story-comment marker must not render (mobile layout)');
    assert.ok(visibleText.includes('Key Takeaways'), 'the takeaway heading must render (mobile layout)');
    assert.ok(visibleText.includes('Octopuses keep changing as they grow older.'), 'takeaway 1 must render (mobile layout)');
    assert.ok(
      visibleText.includes('More context: https://en.wikipedia.org/wiki/Octopus.'),
      'the URL-bearing takeaway sentence must render verbatim (mobile layout)'
    );
    assert.ok(visibleText.includes('They survive on scavenged food instead of hunting prey.'), 'takeaway 3 must render (mobile layout)');
    assert.ok(html.includes('Read full article on Wiki'), 'the source affordance must render (mobile layout)');
    assert.ok(html.includes('Save this topic on this device'), 'the save affordance must render (mobile layout)');
    assert.ok(visibleText.includes('https://en.wikipedia.org/wiki/Octopus'), 'the URL-bearing takeaway keeps its :// verbatim (mobile layout)');
  } finally {
    if (hadWindow) {
      (globalThis as { window?: unknown }).window = priorWindow;
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  }
});