/**
 * ADR-0005 reader affordance: a pipeline-sourced card shows the exact source-article
 * revision it was cut from, as a small oldid permalink beside the existing source line.
 *
 * Phase-0 guardrail #1 (ADR-0003): the source link is a reader affordance, never a ranking
 * signal. The version link inherits that rule — it is a plain anchor with no telemetry
 * handler, and the tests below pin that at both the render level (the link appears, with the
 * oldid URL) and the source level (no onClick/telemetry inside the affordance block).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { sourceRevisionUrl } from '../src/utils/sourceRevision.js';
import { NarrativeHookCard } from '../src/components/cards/NarrativeHookCard.js';
import { transformCardToTopic, type RiffleCard } from '../src/services/feedService.js';
import { FeedCard, TopicDirectoryItem } from '../src/types/index.js';

const SOURCE_URL = 'https://en.wikipedia.org/wiki/Chernobyl_disaster';
const REVISION_ID = '1385265076';

test('sourceRevisionUrl builds the oldid permalink from the source URL', () => {
  assert.equal(
    sourceRevisionUrl(SOURCE_URL, REVISION_ID),
    'https://en.wikipedia.org/w/index.php?oldid=1385265076'
  );
});

test('sourceRevisionUrl returns null without a revision, a source URL, or a parseable host', () => {
  assert.equal(sourceRevisionUrl(SOURCE_URL, undefined), null);
  assert.equal(sourceRevisionUrl(undefined, REVISION_ID), null);
  assert.equal(sourceRevisionUrl('not a url', REVISION_ID), null);
});

test('sourceRevisionUrl returns null for a non-Wikipedia host', () => {
  // A revision id is a Wikipedia construct (ADR-0005 records it on the pipeline path only);
  // the oldid URL shape must not be invented for other sources.
  assert.equal(sourceRevisionUrl('https://www.britannica.com/topic/example', REVISION_ID), null);
});

function hookCardFixture(overrides: Partial<FeedCard> = {}): { card: FeedCard; topic: TopicDirectoryItem } {
  const card: FeedCard = {
    id: 'deck-card-1',
    topicId: 'topic_deck-card-1',
    topicSlug: 'chernobyl-disaster',
    topicDisplayName: 'Chernobyl disaster',
    cardType: 'narrative',
    title: 'The Chernobyl disaster',
    focusTag: 'PRIMARY OVERVIEW',
    extractText: 'At 1:23 a.m. the reactor exploded.',
    mediaType: 'text_dominant',
    sourceUrl: SOURCE_URL,
    sourceRevisionId: REVISION_ID,
    citationsCount: 120,
    historicalRevisions: 900,
    globalDailyReaders: 50000,
    wikipediaClicks: 10000,
    citationClicks: 10,
    dwellTimeSeconds: 0,
    attentionVelocity: 0.5,
    articleWordCount: 12000,
    internalLinksDegree: 400,
    ...overrides,
  };
  const topic: TopicDirectoryItem = {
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

test('the hook card renders the oldid permalink next to the source line', () => {
  const { card, topic } = hookCardFixture();
  const html = renderToStaticMarkup(
    createElement(NarrativeHookCard, { card, topic, isActive: true })
  );
  assert.ok(
    html.includes('https://en.wikipedia.org/w/index.php?oldid=1385265076'),
    'the card must expose the exact revision it was cut from'
  );
});

test('a card with no revision stamp renders no version link', () => {
  const { card, topic } = hookCardFixture({ sourceRevisionId: undefined });
  const html = renderToStaticMarkup(
    createElement(NarrativeHookCard, { card, topic, isActive: true })
  );
  assert.ok(!html.includes('oldid='));
});

test('the version link is a reader affordance, not a ranking signal', () => {
  // Source-level pin, same pattern as tests/endOfDeckHonesty.test.ts: the affordance block in
  // NarrativeHookCard.tsx must wire no click handler and touch no telemetry.
  const componentPath = path.join(import.meta.dirname, '../src/components/cards/NarrativeHookCard.tsx');
  const source = fs.readFileSync(componentPath, 'utf-8');
  const anchorStart = source.indexOf('href={sourceRevisionHref}');
  assert.ok(anchorStart > 0, 'the hook card must render the revision link');
  // The affordance's anchor JSX runs from its href prop to the closing </a>.
  const anchorEnd = source.indexOf('</a>', anchorStart);
  assert.ok(anchorEnd > anchorStart);
  const block = source.slice(anchorStart, anchorEnd);
  assert.ok(block.includes('oldid') || block.includes('sourceRevision'), 'the block is the revision link');
  assert.ok(!block.includes('onClick'), 'the version link must not fire any handler');
  assert.ok(!block.includes('telemetry'), 'the version link must not feed any ranking signal');
  assert.ok(!block.includes('recordWikiClick'), 'the version link must not count as a source click');
});

function riffleCardFixture(overrides: { sourceRevisionId?: string } = {}): RiffleCard {
  return {
    id: 'riffle-card-1',
    title: 'Chernobyl disaster',
    sourceUrl: SOURCE_URL,
    hookSection: { title: 'Overview', rawText: 'At 1:23 a.m. the reactor exploded.' },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'SCIENTIFIC_PHENOMENON',
      deckProvenance: 'riffle-pipeline',
      sourceRevisionId: overrides.sourceRevisionId,
    },
    facts: [],
  };
}

test('the feed transform carries metadata.sourceRevisionId onto the deck cards', () => {
  const topic = transformCardToTopic(riffleCardFixture({ sourceRevisionId: REVISION_ID }));
  const hook = topic.cards[0];
  assert.equal(hook.cardType, 'narrative');
  assert.equal(
    hook.sourceRevisionId,
    REVISION_ID,
    'the hook card must carry the stamped revision so the affordance can render it'
  );
});

test('the feed transform leaves sourceRevisionId undefined for unstamped cards', () => {
  const topic = transformCardToTopic(riffleCardFixture());
  assert.equal(topic.cards[0].sourceRevisionId, undefined);
});