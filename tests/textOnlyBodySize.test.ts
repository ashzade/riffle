import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { NarrativeHookCard } from '../src/components/cards/NarrativeHookCard.js';
import { StatementTwistCard } from '../src/components/cards/StatementTwistCard.js';

// Regression for BUG-2026-12-24T13-28-21Z: text-only Mode B body size must
// depend only on layout mode (mobile 18px, tablet 20px, desktop 22px,
// leading 1.6), never on extract length. useLayoutMode's useState
// initializer reads window.innerWidth/innerHeight, so stubbing
// globalThis.window before renderToStaticMarkup drives each mode.
const SHORT = 'The reactor ran without the guards the design demanded, and nobody stopped it.';
const LONG = `${SHORT} ${'Witnesses described alarms that sounded for hours while operators debated which readings to trust, and every log entry that might have settled the question was written after the fact by people who knew what the investigation would ask. '.repeat(4)}`.slice(0, 600);

function fixture(extractText: string) {
  const card = {
    id: 'deck-card-1', topicId: 'topic_1', topicSlug: 'chernobyl-disaster',
    topicDisplayName: 'Chernobyl disaster', cardType: 'narrative',
    title: 'The Chernobyl disaster', focusTag: 'PRIMARY OVERVIEW',
    extractText, mediaType: 'text_dominant',
    sourceUrl: 'https://en.wikipedia.org/wiki/Chernobyl', sourceRevisionId: '1',
    citationsCount: 1, historicalRevisions: 1, globalDailyReaders: 1,
    wikipediaClicks: 1, citationClicks: 1, dwellTimeSeconds: 0,
    attentionVelocity: 0.5, articleWordCount: 12000, internalLinksDegree: 1,
  };
  const topic = {
    id: 'topic_1', cardId: 'deck-card-1', slug: 'chernobyl-disaster',
    displayName: 'Chernobyl disaster', category: 'PRIMARY OVERVIEW',
    searchQueries: [], articleWordCount: 12000, internalLinksDegree: 1,
    isBiography: false, rollingAttentionVelocity: 0, featuredQuote: '',
    estimatedReadSeconds: 180, leadImage: '', leadAttribution: 'Pipeline',
    wikipediaSlug: 'Chernobyl_disaster', sourceLabel: 'Wiki', cards: [card],
  };
  return { card, topic };
}

function bodyClass(html: string, needle: string): string {
  const match = html.match(new RegExp(`<p class="([^"]*)"[^>]*>[^<]*${needle.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(match, `body <p> containing "${needle.slice(0, 12)}…" found`);
  return match[1];
}

function renderAt(width: number, height: number, Component: typeof NarrativeHookCard, extractText: string) {
  const hadWindow = 'window' in globalThis;
  const priorWindow = (globalThis as { window?: unknown }).window;
  try {
    (globalThis as { window?: unknown }).window = {
      innerWidth: width, innerHeight: height, matchMedia: () => ({ matches: false }),
    };
    const { card, topic } = fixture(extractText);
    return renderToStaticMarkup(createElement(Component, { card, topic } as never));
  } finally {
    if (hadWindow) (globalThis as { window?: unknown }).window = priorWindow;
    else delete (globalThis as { window?: unknown }).window;
  }
}

const VIEWPORTS: [string, number, number, string][] = [
  ['mobile 390×844', 390, 844, 'text-[18px] leading-[1.6]'],
  ['tablet portrait 820×1180', 820, 1180, 'text-[20px] leading-[1.6]'],
  ['tablet landscape 1024×768', 1024, 768, 'text-[20px] leading-[1.6]'],
  ['desktop 1440×900', 1440, 900, 'text-[22px] leading-[1.6]'],
];

for (const [Component, name] of [[NarrativeHookCard, 'NarrativeHookCard'], [StatementTwistCard, 'StatementTwistCard']] as const) {
  for (const [label, width, height, expected] of VIEWPORTS) {
    test(`${name} text-only body size is ${expected} at ${label}, identical for short and long extracts`, () => {
      const shortClass = bodyClass(renderAt(width, height, Component, SHORT), SHORT);
      const longClass = bodyClass(renderAt(width, height, Component, LONG), LONG);
      assert.equal(shortClass, longClass, 'short and long extracts render the same body class');
      assert.ok(shortClass.includes(expected), `expected ${expected} in class "${shortClass}"`);
    });
  }
}
