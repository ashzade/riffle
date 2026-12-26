import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { NarrativeHookCard } from '../src/components/cards/NarrativeHookCard.js';
import { StatementTwistCard } from '../src/components/cards/StatementTwistCard.js';

// Text-only Mode B cards render copy inside the #0F231A media pane with white
// display typography (font-display font-semibold) sized by layout mode and
// extract length tier, keeping long passages comfortably legible.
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

const VIEWPORTS: [string, number, number, string, string][] = [
  ['mobile 390×844', 390, 844, 'text-[36px] leading-[1.12]', 'text-[20px] leading-[1.28]'],
  ['tablet portrait 820×1180', 820, 1180, 'text-[48px] leading-[1.12]', 'text-[24px] leading-[1.3]'],
  ['tablet landscape 1024×768', 1024, 768, 'text-[clamp(2rem,3.5vw,2.75rem)] leading-[1.14]', 'text-[21px] leading-[1.32]'],
  ['desktop 1440×900', 1440, 900, 'text-[clamp(2.5rem,3.6vw,3.5rem)] leading-[1.12]', 'text-[26px] leading-[1.3]'],
];

for (const [Component, name] of [[NarrativeHookCard, 'NarrativeHookCard'], [StatementTwistCard, 'StatementTwistCard']] as const) {
  for (const [label, width, height, expectedShort, expectedLong] of VIEWPORTS) {
    test(`${name} text-only card renders white display copy on #0F231A at ${label}`, () => {
      const shortHtml = renderAt(width, height, Component, SHORT);
      const longHtml = renderAt(width, height, Component, LONG);
      assert.ok(shortHtml.includes('bg-[#0F231A]'), 'expected #0F231A background');
      assert.ok(longHtml.includes('bg-[#0F231A]'), 'expected #0F231A background on long extract');

      const shortClass = bodyClass(shortHtml, SHORT);
      const longClass = bodyClass(longHtml, LONG);
      assert.ok(shortClass.includes('text-white') && shortClass.includes('font-display'), `expected white display text in "${shortClass}"`);
      assert.ok(longClass.includes('text-white') && longClass.includes('font-display'), `expected white display text in "${longClass}"`);
      assert.ok(shortClass.includes(expectedShort), `expected ${expectedShort} in class "${shortClass}"`);
      assert.ok(longClass.includes(expectedLong), `expected ${expectedLong} in class "${longClass}"`);
    });
  }
}
