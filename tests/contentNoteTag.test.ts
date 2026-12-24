import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ContentNoteTag } from '../src/components/cards/ContentNoteTag.js';
import { stripContentNotePrefix } from '../src/utils/contentNote.js';
import { NarrativeHookCard } from '../src/components/cards/NarrativeHookCard.js';
import { StatementTwistCard } from '../src/components/cards/StatementTwistCard.js';

const HOOK_COPY = 'At 1:23 a.m. the reactor exploded.';
const TWIST_COPY = 'Reactor number four ran without the guards the design demanded.';
const NOTE = 'Content note: Loss of life or disaster';

function fixture(contentNote?: string) {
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
    sourceUrl: 'https://en.wikipedia.org/wiki/Chernobyl',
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
    contentNote,
    cards: [card],
  };
  return { card, topic };
}

test('stripContentNotePrefix removes the stored prefix, keeps unprefixed values', () => {
  assert.equal(stripContentNotePrefix('Content note: Loss of life or disaster'), 'Loss of life or disaster');
  assert.equal(stripContentNotePrefix('Content note: Historical violence or loss of life'), 'Historical violence or loss of life');
  assert.equal(stripContentNotePrefix('Loss of life or disaster'), 'Loss of life or disaster');
  assert.equal(stripContentNotePrefix('content note:   Loss of life or disaster'), 'Loss of life or disaster');
});

test('ContentNoteTag shows the short label with a sr-only "Content note" prefix', () => {
  const html = renderToStaticMarkup(createElement(ContentNoteTag, { contentNote: NOTE }));
  assert.match(html, /sr-only[^>]*>Content note: <\/span>Loss of life or disaster/);
  assert.doesNotMatch(html, /font-mono|uppercase|tracking-\[/);
  assert.doesNotMatch(html, /bg-|border|rounded-full|\bpx-|\bpy-|\bp-\d/);
  assert.match(html, /text-\[#5B6B61\]/);
  assert.doesNotMatch(html, /<(button|a)[\s>]/);
  assert.equal(html.trimStart().startsWith('<span'), true);
});

test('ContentNoteTag renders nothing for a prefix-only value', () => {
  assert.equal(renderToStaticMarkup(createElement(ContentNoteTag, { contentNote: 'Content note: ' })), '');
});

test('NarrativeHookCard renders the tag before the description, without a note it renders no tag', () => {
  const warned = renderToStaticMarkup(createElement(NarrativeHookCard, fixture(NOTE) as never));
  const tagAt = warned.indexOf('Loss of life or disaster');
  const bodyAt = warned.indexOf(HOOK_COPY);
  assert.ok(tagAt > -1, 'tag label present');
  assert.ok(bodyAt > -1, 'description present');
  assert.ok(tagAt < bodyAt, 'tag precedes description');
  assert.match(warned, /sr-only[^>]*>Content note: <\/span>/);
  assert.match(warned, /flex flex-col gap-1["\s]/);
  assert.match(warned, /flex flex-col gap-4["\s]/);

  const clean = renderToStaticMarkup(createElement(NarrativeHookCard, fixture(undefined) as never));
  assert.doesNotMatch(clean, /Loss of life or disaster|sr-only[^>]*>Content note:/);
});

test('StatementTwistCard renders the tag before the description', () => {
  const { card, topic } = fixture('Content note: Historical violence or loss of life');
  const html = renderToStaticMarkup(createElement(StatementTwistCard, { card: { ...card, extractText: TWIST_COPY }, topic } as never));
  const tagAt = html.indexOf('Historical violence or loss of life');
  const bodyAt = html.indexOf(TWIST_COPY);
  assert.ok(tagAt > -1 && bodyAt > -1 && tagAt < bodyAt, 'tag precedes description');
  assert.match(html, /sr-only[^>]*>Content note: <\/span>/);
  assert.match(html, /flex flex-col gap-1["\s]/);
  assert.match(html, /flex flex-col gap-4["\s]/);
});
