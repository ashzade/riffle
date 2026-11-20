import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSnippetText,
  extractParagraphsFromMediaWikiHtml,
  evaluateStructuralGate,
  resolveOpenerConservatively,
} from '../src/utils/snippetPipeline.js';
import { cleanForChunking } from '../src/utils/cardChunking.js';

/**
 * Regressions for cards that opened with non-prose artifacts:
 *
 *  1. `}},\"i\":0}}]'> In 1889, British ancient historian …` — the tail of an
 *     HTML ATTRIBUTE leaked into the card. Root cause: tags were stripped with
 *     a naive `<[^>]*>` AFTER `&gt;` had been decoded to a literal `>`, so the
 *     tag "closed" inside its own attribute value.
 *
 *  2. `(Later he would indicate that his transmitter was activated. Instead,
 *     at 16:45, FT-28 radioed: "We are heading 030 degrees …` — a parenthetical
 *     fragment split from its host sentence: the candidate segmenter is not
 *     paren-depth-aware, the boundary regex ate the matching `)`, and the
 *     leading `(` shielded the dangling "he" from the `^`-anchored opener gate.
 */

// The attribute-value closer from the field report, for reuse below.
const DEBRIS = "}}," + String.fromCharCode(34) + "i" + String.fromCharCode(34) + ':0}}]>' + ' ';

test('Regression 1: a > (raw &gt;) inside an HTML attribute never leaks into extracted text', () => {
  const html =
    '<div class="mw-parser-output">' +
    '<p>In 1889, British ancient historian Francis Haverfield identified the 1868 discovery of a ' +
    '<span data-mw=\'[{"t":"x &gt; y","i":0}]\' class="mw-hilight">Sator square</span> ' +
    'found in ROTAS form scratched on a plaster wall in the Roman settlement of Corinium at ' +
    'Cirencester to be of Roman origin; however, his assertion was discounted at the time by ' +
    'most academics, who considered the square to be an &quot;early medieval charm&quot;.</p>' +
    '</div>';

  const candidates = extractParagraphsFromMediaWikiHtml(html, 'Sator square', 'wikipedia_html');
  assert.ok(candidates.length > 0, 'expected at least one prose candidate');

  for (const c of candidates) {
    assert.ok(!/[{}<>]/.test(c.text), 'tag/attribute debris leaked into candidate: ' + c.text);
    assert.ok(!/\]'>/.test(c.text), 'attribute closer leaked: ' + c.text);
  }

  const gate = evaluateStructuralGate(candidates[0].text, 'Sator square');
  assert.equal(gate.passed, true);
  assert.ok(!/[{}<>]/.test(gate.text));
});

test('Regression 1b: cleanSnippetText strips a tag whose attribute contains a decoded >', () => {
  // Post-decode shape (what the old order produced): literal `>` inside the value.
  const cleaned = cleanSnippetText(
    "<span data-x='{\"a\":\"x > y\",\"i\":0}'>The lighthouse was built in 1899 and still stands on the headland today.</span>"
  );
  assert.ok(!/[{}<>]/.test(cleaned), 'debris leaked: ' + cleaned);
  assert.ok(cleaned.startsWith('The lighthouse'), 'bad opener: ' + cleaned);
});

test('Regression 2: parenthetical fragment "(Later he would …" is rejected, not displayed', () => {
  const fragment = '(Later he would indicate that his transmitter was activated.';
  const joined =
    '(Later he would indicate that his transmitter was activated. Instead, at 16:45, ' +
    'FT-28 radioed: "We are heading 030 degrees for 45 minutes, then we will fly north ' +
    'to make sure we are not over the Gulf of Mexico."';

  for (const text of [fragment, joined]) {
    const opener = resolveOpenerConservatively(text);
    assert.equal(opener.resolved, null, 'should reject: ' + text);
    const gate = evaluateStructuralGate(text, 'Transatlantic flight');
    assert.equal(gate.passed, false, 'gate should reject: ' + text);
  }

  // A balanced parenthetical that opens with a pronoun is equally rejected
  // (the leading "(" no longer shields the unresolved opener).
  const balanced = '(He later said the same about the second engine.)';
  assert.equal(resolveOpenerConservatively(balanced).resolved, null);

  // A balanced parenthetical with a clean subject still passes the opening check.
  const cleanBalanced =
    '(The following year, the square was re-cut in its original SATOR order by a visiting numismatist.)';
  assert.ok(
    resolveOpenerConservatively(cleanBalanced).resolved,
    'balanced parenthetical should not be rejected'
  );
});

test('Regression 2b: text starting with tag debris is rejected by the gate', () => {
  const gate = evaluateStructuralGate(
    DEBRIS +
      'In 1889, British ancient historian Francis Haverfield identified the 1868 discovery of a Sator square to be of Roman origin.',
    'Sator square'
  );
  assert.equal(gate.passed, false);
});

test('cleanForChunking strips leading tag/attribute debris characters', () => {
  const cleaned = cleanForChunking('}} The castle was built in 1215 and rebuilt in 1502.');
  assert.ok(cleaned.startsWith('The castle'), 'bad opener: ' + cleaned);
  const closers = cleanForChunking('>> The castle was built in 1215 and rebuilt in 1502.');
  assert.ok(closers.startsWith('The castle'), 'bad opener: ' + closers);
});
