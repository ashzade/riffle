// Audit item 6 (t_31f5501a): stale feed navigation handlers + repeated
// media-card renders. Hybrid pins per the brief: source-level structure
// (no DOM harness exists; minimal-footprint rule forbids adding one) plus
// real renders via react-dom/server — the repo's established pattern
// (tests/feedDeckSurfaceRender.test.ts, tests/adr0005SourceAffordance.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NarrativeHookCard } from '../src/components/cards/NarrativeHookCard.js';

const SRC = 'https://en.wikipedia.org/wiki/Chernobyl';
const COPY = 'At 1:23 a.m. the reactor exploded.';
const read = (p: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '..', p), 'utf-8');
const decode = (h: string) =>
  h.replace(/&#x27;/g, "'").replace(/&#x2F;/g, '/').replace(/&amp;/g, '&');

test('FeedContainer: effects reading hasFrontRow must list it in deps', () => {
  const src = read('src/components/FeedContainer.tsx');
  let readers = 0;
  const depRe = /^[ \t]*\}, \[([^\]]*)\]\);/gm;
  let m: RegExpExecArray | null;
  while ((m = depRe.exec(src))) {
    const open = src.lastIndexOf('useEffect(', m.index);
    if (open < 0) continue;
    if (src[open - 1] && /[A-Za-z0-9_$]/.test(src[open - 1])) continue; // not useLayoutEffect etc.
    // The dep array must belong to THIS effect: no closer hook opening
    // (useCallback/useMemo/useEffect) may sit between it and the array.
    const tail = src.slice(open + 'useEffect('.length, m.index);
    if (/use(Callback|Memo|Effect)\(/.test(tail)) continue;
    const body = tail;
    if (!body.includes('hasFrontRow')) continue;
    readers++;
    const deps = m[1].split(',').map((d) => d.trim());
    assert.ok(
      deps.includes('hasFrontRow'),
      `effect reading hasFrontRow must list it in deps, got [${m[1]}]`
    );
  }
  assert.ok(readers >= 2, `expected scroll + keyboard effects to read hasFrontRow, found ${readers}`);
});

test('NarrativeHookCard: mediaCard is a useMemo keyed on its inputs', () => {
  const src = read('src/components/cards/NarrativeHookCard.tsx');
  const start = src.indexOf('const mediaCard = useMemo(');
  assert.ok(start >= 0, 'mediaCard must be memoized — a bare const churns handleMediaFailed/viewer props');
  const region = src.slice(start, src.indexOf('const handleMediaFailed', start));
  const bracketRe = /\[([^\]]*)\]/g;
  let deps: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = bracketRe.exec(region))) deps = m[1];
  assert.ok(deps, 'memo must carry a dependency array');
  const list = deps!.split(',').map((d) => d.trim());
  assert.ok(
    list.includes('ownMediaUsable') && list.includes('card') && list.some((d) => d.startsWith('fallbackImage')),
    `mediaCard memo deps must cover ownMediaUsable, card, fallbackImage — got [${deps}]`
  );
});

test('TopicRow: slides memo keeps suppressionVersion (docs/media-reporting.md §5.1)', () => {
  const src = read('src/components/TopicRow.tsx');
  assert.match(
    src,
    /buildTopicDeck\(topic\)\s*,\s*\[topic,\s*suppressionVersion\]/,
    'suppressionVersion in the slides deps is intentional (§5.1) — do not remove'
  );
});

function fixture(over: Record<string, unknown> = {}) {
  const card = {
    id: 'c1', topicId: 't1', topicSlug: 'chernobyl', topicDisplayName: 'Chernobyl disaster',
    cardType: 'narrative', title: 'The Chernobyl disaster', focusTag: 'PRIMARY OVERVIEW',
    extractText: COPY, mediaType: 'text_dominant', sourceUrl: SRC, sourceRevisionId: '1385265076',
    ...over,
  };
  const topic = {
    id: 't1', cardId: 'c1', slug: 'chernobyl', displayName: 'Chernobyl disaster',
    category: 'PRIMARY OVERVIEW', searchQueries: [], articleWordCount: 12000,
    internalLinksDegree: 400, isBiography: false, rollingAttentionVelocity: 0,
    featuredQuote: '', estimatedReadSeconds: 180, leadImage: '', leadAttribution: 'Pipeline',
    wikipediaSlug: 'Chernobyl_disaster', sourceLabel: 'Wiki', cards: [card],
  };
  return { card, topic };
}

function assertReaderContract(html: string, label: string) {
  assert.ok(html.includes('<article'), `${label}: deck card surface`);
  assert.ok(html.includes(COPY), `${label}: hook copy renders`);
  assert.ok(html.includes('Chernobyl disaster'), `${label}: topic named`);
  assert.ok(html.includes('Read the full source article on Wiki'), `${label}: source affordance`);
  assert.ok(html.includes('Save this topic on this device'), `${label}: save affordance`);
}

test('hook keeps reader contract in media mode', () => {
  const { card, topic } = fixture({ mediaType: 'image', mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/3/3c/Chernobyl_example.jpg' });
  const html = decode(renderToStaticMarkup(createElement(NarrativeHookCard, { card, topic, isActive: true } as never)));
  assertReaderContract(html, 'media');
  assert.ok(html.includes('Chernobyl_example.jpg'), 'media mode routes through the viewer');
});

test('hook keeps reader contract in text-only mode', () => {
  const { card, topic } = fixture();
  const html = decode(renderToStaticMarkup(createElement(NarrativeHookCard, { card, topic, isActive: true } as never)));
  assertReaderContract(html, 'text-only');
});
