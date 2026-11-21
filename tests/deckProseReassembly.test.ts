/**
 * Deck prose reassembly — regression for "the same sentence twice on a card".
 *
 * extractParagraphsFromMediaWikiHtml emits overlapping candidates (each
 * sentence alone + each adjacent pair). The deck input used to concatenate
 * every candidate's text in source order, which repeated every sentence that
 * had a pair variant.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { reassembleProse, buildDeck } from '../src/utils/cardFlow.js';
import { extractParagraphsFromMediaWikiHtml } from '../src/utils/snippetPipeline.js';
import type { CandidateExtraction } from '../src/utils/snippetPipeline.js';

function cand(text: string, sourceOrder: number, sectionTitle = 'Lead'): CandidateExtraction {
  return { text, sectionTitle, paragraphIndex: 0, sourceKind: 'wikipedia_html', sourceOrder };
}

function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

test('reassembleProse: overlapping single/pair candidates contribute each sentence once', () => {
  const a = 'The IRA has never admitted any role in the theft.';
  const b = "The Aga Khan, Shergar's owner, sent the horse for training in Britain in 1979 and 1980.";
  const c = 'Shergar began his first season of racing in September 1980.';

  const prose = reassembleProse([
    cand(a, 0),
    cand(`${a} ${b}`, 1),
    cand(b, 2),
    cand(`${b} ${c}`, 3),
    cand(c, 4),
  ]);

  assert.equal(prose.split(b).length - 1, 1, `sentence repeated:\n${prose}`);
  assert.ok(prose.startsWith(a));
  assert.ok(prose.endsWith(c));
  const parts = sentencesOf(prose);
  assert.equal(parts.length, new Set(parts).size, 'duplicate sentences in reassembled prose');
});

test('reassembleProse: keeps the document order of the candidates', () => {
  const prose = reassembleProse([
    cand('Second sentence here.', 1),
    cand('First sentence here.', 0),
    cand('Third sentence here.', 2),
  ]);
  assert.deepEqual(sentencesOf(prose), [
    'First sentence here.',
    'Second sentence here.',
    'Third sentence here.',
  ]);
});

test('reassembleProse: tolerates unsorted and whitespace-heavy candidates', () => {
  const prose = reassembleProse([
    cand('Alpha  runs   first.', 2),
    cand('Alpha runs first. Beta runs second.', 0),
  ]);
  assert.equal(prose, 'Alpha runs first. Beta runs second.');
});

test('deck built from real HTML candidates has no repeated sentence on any card', () => {
  const html = `
    <div class="mw-parser-output">
      <p>Shergar was an Irish-bred, British-trained Thoroughbred racehorse. He is best known for his winning of the Epsom Derby in 1978 by an unprecedented ten lengths.</p>
      <h2><span>Early life</span></h2>
      <p>A Thoroughbred, he was foaled on 3 March 1978 at Sheshoon, the private stud of the Aga Khan. Shergar was sired by Great Nephew, a British stallion whose wins included the Prix du Moulin.</p>
      <h2><span>Racing career</span></h2>
      <p>Shergar began his first season of racing in September 1980 and ran two races that year. In 1981 he ran in six races, winning five of them. In June that year he won the Epsom Derby by ten lengths.</p>
      <h2><span>Theft</span></h2>
      <p>No arrests have ever been made in relation to the theft. The IRA has never admitted any role in the theft. The Aga Khan, Shergar's owner, sent the horse for training in Britain in 1979 and 1980.</p>
    </div>`;

  const candidates = extractParagraphsFromMediaWikiHtml(html, 'Shergar', 'wikipedia_html');
  assert.ok(candidates.length > 0, 'extractor produced no candidates');

  const deck = buildDeck(reassembleProse(candidates, 'Shergar'), 'Shergar');
  assert.ok(deck.cards.length > 0, 'deck is empty');

  for (const card of deck.cards) {
    const parts = sentencesOf(card.text);
    assert.equal(new Set(parts).size, parts.length, `repeated sentence on a card: ${card.text}`);
  }
});
