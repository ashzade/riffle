/**
 * CARD CHUNKING RULES — docs/v2/chunking-rules.md
 *
 * Goal: every card is a complete, self-contained passage, and each card
 * follows from the one before it. The reader sees only the cards, never the
 * source article.
 *
 * This module is the canonical card chunker. It implements
 * **Section A — "Where cards may start and end"**:
 *
 *   1. Cards contain only whole sentences. Never cut a sentence, and never
 *      truncate to hit a length limit. If a sentence is too long, skip it.
 *      Target 20–60 words per card.
 *   2. A real sentence segmenter (not a split on ". ") that handles
 *      abbreviations (st., kg., Mr., Dr., St., No., c., ca., vs.), initials,
 *      decimals, ellipses, and periods inside parentheses or quotes.
 *   3. Anything inside (…), […], or "…" belongs to its sentence — a boundary
 *      is never placed inside them. If a parenthetical is a unit conversion,
 *      pronunciation, alternate spelling, or foreign-language gloss, it is
 *      removed entirely.
 *   4. Text is cleaned before chunking: stray leading/trailing quotes, orphan
 *      ) ] , characters, citation markers, empty parentheses, double spaces,
 *      and spacing left by removed links ("Ken 's" -> "Ken's").
 *
 * It also hosts the **Section C deterministic automatic checks**
 * ({@link validateCard}): a card that fails one is REJECTED before it is ever
 * accepted. `cardFlow.ts` re-exports them for its deck-building consumers.
 *
 * The entry point is {@link chunkIntoCards}.
 */

import { decodeHtmlEntities, stripDisambiguator, hasFiniteVerb } from './snippetPipeline';

// ---------------------------------------------------------------------------
// Sentinels used to protect non-boundary characters during segmentation.
// They are restored after the split.
// ---------------------------------------------------------------------------
const DOT = '\u0000d'; // a "." that is NOT a sentence boundary (decimal/abbrev/initial)
const QMARK = '\u0000q'; // a "?" that is NOT a boundary (protected title)
const BANG = '\u0000b'; // a "!" that is NOT a boundary (protected title)
const ELL = '\u0000e'; // an ellipsis — never a terminal

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Rule 4 — clean text before chunking.
// ---------------------------------------------------------------------------

/**
 * Cleans raw source text before it is segmented and chunked (rule 4).
 *
 * Removes the artifacts that otherwise leak into a card:
 *  - citation markers: [1], [1][2], [1-3], [citation needed], [a], …
 *  - empty parentheses / brackets: () [] {}
 *  - spacing left by removed links: "Ken 's" -> "Ken's"
 *  - orphan leading punctuation: a stray ) ] or , ; : with no preceding token
 *  - stray leading/trailing quote marks that are unbalanced (never a real span)
 *  - non-breaking / wide spaces, and collapsed double spaces
 *
 * It is deliberately conservative: it only removes things that are clearly
 * artifacts, never content.
 */
export function cleanForChunking(raw: string): string {
  if (!raw) return '';
  let t = decodeHtmlEntities(raw);

  // Citation markers (numeric refs, ranges, single letters, and text tags).
  t = t.replace(/\[\s*\d+(?:\s*[,–\-]\s*\d+)*\s*\]/g, ' ');
  t = t.replace(/\[\s*[a-z]\s*\]/gi, ' ');
  t = t.replace(
    /\[\s*(?:better source needed|citation needed|page needed|clarification needed|verification needed|original research\?|dead link|when\?|who\?|by whom\?|note\s*\d+|nb\s*\d+|dubious|disputed|self-published source|further explanation needed)[^\]]*\]/gi,
    ' '
  );

  // Empty parentheses / brackets.
  t = t.replace(/\(\s*\)/g, ' ').replace(/\[\s*\]/g, ' ').replace(/\{\s*\}/g, ' ');

  // Spacing left by a removed link between a name and "'s": "Ken 's" -> "Ken's".
  t = t.replace(/([A-Za-z])\s+'s\b/g, "$1's");
  t = t.replace(/([A-Za-z])\s+’s\b/g, "$1’s");

  // Normalize whitespace (nbsp, ideographic, narrow spaces) and collapse runs.
  t = t.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();

  // Orphan leading punctuation: a card must not open with a stray closer ) ] } or a dangling , ; : .
  // (an artifact of a removed link or bad extraction). { } < > are tag/attribute
  // debris — prose never legitimately opens with them. A real leading opening
  // quote/bracket is handled below.
  t = t.replace(/^[),\];:.{}<>\s]+/, '');

  // Stray closers BETWEEN sentences (". ) He" -> ". He"): an artifact of a removed
  // link or bad extraction. A real parenthetical's closer is preceded by its own
  // content, never by a sentence boundary, so this never touches a genuine (…).
  t = t.replace(/([.!?])\s*[\)\]}]\s+(?=[A-Z])/g, '$1 ');

  // Stray leading/trailing quote marks when the quotes are unbalanced overall.
  t = stripStrayQuotes(t);

  return t.replace(/\s+/g, ' ').trim();
}

/**
 * Removes a leading or trailing quote mark only when the double quotes in the
 * whole string are unbalanced (i.e. the mark is a stray artifact, not a real
 * quoted span). Single quotes / apostrophes are ignored. Balanced quotes are
 * left untouched.
 */
function stripStrayQuotes(t: string): string {
  let out = t;
  const straight = (out.match(/"/g) || []).length;
  const curlyOpen = (out.match(/“/g) || []).length;
  const curlyClose = (out.match(/”/g) || []).length;
  const unbalanced = straight % 2 === 1 || curlyOpen !== curlyClose;
  if (unbalanced) {
    out = out.replace(/^["“]/, '').replace(/["”]$/, '');
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rule 2 — a real sentence segmenter.
// ---------------------------------------------------------------------------

// Abbreviations whose trailing dot is never a sentence boundary. Covers the
// doc's list (st., kg., Mr., Dr., St., No., c., ca., vs.) plus common titles,
// units, and Latin. Matched case-insensitively.
// Scripture-book abbreviations are inlined into the alternation below ("Isa.",
// "Ps.", …): a verse citation must never split at the book name's dot.
const ABBREV_REGEX =
  /\b(Jr\.|Sr\.|Dr\.|Mr\.|Mrs\.|Ms\.|Miss\.|Prof\.|St\.|Gen\.|Col\.|Capt\.|Cpt\.|Lt\.|Sgt\.|Rev\.|Hon\.|Pres\.|Gov\.|Govt\.|Sen\.|Rep\.|No\.|Vol\.|Fig\.|Eq\.|Ch\.|Sec\.|Art\.|approx\.|est\.|dept\.|univ\.|inst\.|assn\.|corp\.|inc\.|ltd\.|co\.|kg\.|lb\.|vs\.|etc\.|e\.g\.|i\.e\.|cf\.|viz\.|ca\.|c\.|d\.|a\.m\.|p\.m\.|b\.c\.|a\.d\.|u\.s\.|u\.k\.|u\.n\.|e\.u\.|Ps\.|Isa\.|Jer\.|Lam\.|Ezek\.|Dan\.|Job\.|Prov\.|Matt\.|Mk\.|Lk\.|Jn\.|Acts\.|Rom\.|Cor\.|Thess\.|Tim\.|Pet\.|Jude\.|Rev\.|Ex\.|Lev\.|Num\.|Deut\.|Josh\.|Jud\.|Ruth\.|Tob\.|Wis\.|Sir\.|Macc\.|Sam\.|Kgs\.|Chr\.|Ezr\.|Neh\.|Esth\.)/gi;

// Sequences of initials: "J. R. R." or adjacent "J.R."
const INITIALS_REGEX = /\b([A-Z])\.(?:\s+([A-Z])\.)+/g;
const ADJACENT_INITIALS_REGEX = /\b([A-Z])\.([A-Z])\./g;

/**
 * Splits prose into whole sentences using a character-level state machine
 * rather than a naive split on ". ".
 *
 * It protects, so a boundary is never placed:
 *  - inside a decimal ("3.14", "1.2.3")
 *  - on a known abbreviation or initial ("Dr.", "U.S.", "J. R. R.")
 *  - on an ellipsis ("…" / "...")
 *  - inside parentheses or brackets (tracked by depth)
 *  - on a period inside a quoted span (tracked by quote state)
 *  - on a "?" / "!" that belongs to the article title
 *
 * A boundary is a `.`, `?`, or `!` at zero paren-depth (and, for `.`, zero
 * quote-depth) that is followed by whitespace or end-of-text, optionally after
 * a run of closing quotes/brackets.
 */
export function segmentSentences(text: string, articleTitle?: string): string[] {
  if (!text) return [];
  let protectedText = text;

  // 1. Decimals: protect every digit.digit dot (loop for chains like 1.2.3).
  let prev: string;
  do {
    prev = protectedText;
    protectedText = protectedText.replace(/(\d)\.(\d)/g, `$1${DOT}$2`);
  } while (protectedText !== prev);

  // 2. Ellipses are non-terminals.
  protectedText = protectedText.replace(/…/g, ELL).replace(/\.{3,}/g, ELL);

  // 3. Abbreviations and initials.
  protectedText = protectedText
    .replace(ABBREV_REGEX, (m) => m.replace(/\./g, DOT))
    .replace(INITIALS_REGEX, (m) => m.replace(/\./g, DOT))
    .replace(ADJACENT_INITIALS_REGEX, (m) => m.replace(/\./g, DOT));

  // 4. Protect the article title's ? / ! when it is followed by a clause.
  if (articleTitle) {
    for (const variant of new Set([articleTitle.trim(), stripDisambiguator(articleTitle)])) {
      if (variant.length < 4 || !/[?!]/.test(variant)) continue;
      const re = new RegExp(escapeRegex(variant), 'gi');
      protectedText = protectedText.replace(re, (match, offset, full) => {
        const after = full.slice(offset + match.length);
        const before = offset > 0 ? full.slice(Math.max(0, offset - 2), offset) : '';
        const insideQuotes = /["'“‘]$/.test(before) || /^["'”’]/.test(after);
        const followedByClause = /^\s+(?:[a-z]|was|is|were|are|became|had|has|won|ran|featured|aired|debuted|premiered)\b/.test(after);
        if (insideQuotes || followedByClause || /^\s*[,;:\-–—)]/.test(after)) {
          return match.replace(/\?/g, QMARK).replace(/!/g, BANG);
        }
        return match;
      });
    }
  }

  const raw = scanSegments(protectedText);

  // Restore sentinels and tidy.
  return raw
    .map((s) =>
      s
        .replace(/§/g, '') // no-op guard
        .replace(new RegExp(DOT, 'g'), '.')
        .replace(new RegExp(QMARK, 'g'), '?')
        .replace(new RegExp(BANG, 'g'), '!')
        .replace(new RegExp(ELL, 'g'), '…')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean);
}

function isQuoteChar(ch: string): boolean {
  return ch === '"' || ch === '“' || ch === '”' || ch === '‘' || ch === '’' || ch === "'";
}
function isClosingBracket(ch: string): boolean {
  return ch === ')' || ch === ']' || ch === '}';
}

/**
 * The core scanner. Splits `protectedText` (with sentinels in place) into
 * segments at real sentence boundaries, tracking paren/bracket depth and quote
 * state so no boundary falls inside a (…)/[…]/"…" span.
 */
function scanSegments(protectedText: string): string[] {
  const parts: string[] = [];
  const n = protectedText.length;
  let depth = 0; // paren / bracket nesting
  let quote = 0; // quoted-span nesting
  let buf = '';
  let i = 0;

  const applyChar = (ch: string): void => {
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (isClosingBracket(ch)) depth = Math.max(0, depth - 1);
    else if (ch === '"') quote = quote === 0 ? 1 : 0;
    else if (ch === '“' || ch === '‘') quote++;
    else if (ch === '”') quote = Math.max(0, quote - 1);
    else if (ch === '’') {
      // A right single quote after a letter is an apostrophe (don't, it's).
      const prev = buf[buf.length - 1];
      if (!(prev && /[A-Za-z0-9]/.test(prev))) quote = Math.max(0, quote - 1);
    }
    // straight "'" is treated as an apostrophe — never toggles quote state.
  };

  while (i < n) {
    const ch = protectedText[i];
    applyChar(ch);
    buf += ch;
    i++;

    const isTerm = ch === '.' || ch === '?' || ch === '!';
    // A "." inside a quoted span is not a boundary; "?" / "!" are (titles are
    // already sentinelled).
    if (isTerm && depth === 0 && !(ch === '.' && quote > 0)) {
      // Consume any trailing closing quotes/brackets that belong to this term.
      let j = i;
      while (j < n && (isQuoteChar(protectedText[j]) || isClosingBracket(protectedText[j]))) {
        applyChar(protectedText[j]);
        buf += protectedText[j];
        j++;
      }
      i = j; // always advance past the consumed closers
      const next = protectedText[j];
      const boundary = next === undefined || /\s/.test(next);
      if (boundary) {
        parts.push(buf);
        buf = '';
        depth = 0;
        quote = 0;
      }
    }
  }

  if (buf.trim()) parts.push(buf);
  return parts;
}

// ---------------------------------------------------------------------------
// Rule 3 — parenthetical handling.
// ---------------------------------------------------------------------------

/**
 * Patterns for parentheticals that should be REMOVED entirely (rule 3): unit
 * conversions / measurements, pronunciations / IPA, alternate spellings, and
 * foreign-language glosses. Each matches a whole (non-nested) parenthetical.
 *
 * Units use a `(?![a-zA-Z])` lookahead (not `\\b`) so a dotted unit such as
 * "st." still terminates cleanly before a space or bracket.
 */
const UNIT =
  '(?:kilograms?|kilos?|metres?|meters?|litres?|liters?|centimetres?|centimeters?|millimetres?|millimeters?|pounds?|lbs?|ston(?:e|es)?|grams?|milligrams?|ounces?|feet|inches?|miles?|kilometers?|kilometres?|degrees?|percent|kg|lb|st|g|mg|oz|ml|km|cm|mm|mi|ft|in|gal|°[CF]|%)';
const NUM = '[\\d.,]+';

const REMOVABLE_PARENTHETICALS: RegExp[] = [
  // Unit conversions with a qualifier: "(about 5 miles)", "(≈ 120 km)".
  new RegExp(`\\(\\s*(?:about|approx\\.?|approximately|roughly|some|≈|~|c\\.|ca\\.|circa)\\s*${NUM}\\s*(?:[a-z]{1,8}\\s+)?${UNIT}(?![a-zA-Z])[^()]*\\)`, 'gi'),
  // Plain measurements, incl. two-part "(13.5 st. 86 kg)" and "(86 kg)".
  new RegExp(`\\(\\s*${NUM}\\s*${UNIT}(?![a-zA-Z])(?:\\s+${NUM}\\s*${UNIT}(?![a-zA-Z]))?[^()]*\\)`, 'gi'),
  // Pronunciation / IPA.
  /\(\s*pronounced[^()]*\)/gi,
  /\(\s*IPA[^()]*\)/gi,
  /\([^()]*[ˈˌ][^()]*\)/g,
  // Alternate spelling / name.
  /\(\s*(?:also|or)\s+(?:spelled|spelt|known\s+as|called|written|derived)[^()]*\)/gi,
  // Foreign-language gloss.
  /\(\s*(?:from|in|of)\s+(?:Greek|Latin|Arabic|Hebrew|French|German|Italian|Spanish|Japanese|Chinese|Old\s+\w+|Middle\s+\w+|Modern\s+\w+)[^()]*\)/gi,
  /\([^()]*\b(?:means|is)\s+(?:a|an|the)\b[^()]*\)/gi,
];

/**
 * Normalizes the parentheticals of a single sentence (rule 3).
 *
 * Any (…), […], or "…" belongs to its sentence and is never split (that is
 * guaranteed by {@link segmentSentences}). Here we go one step further: if a
 * parenthetical is a unit conversion, pronunciation, alternate spelling, or
 * foreign-language gloss, it is removed entirely. All other parentheticals are
 * kept in place.
 */
export function normalizeParentheticals(sentence: string): string {
  let out = sentence;
  for (const re of REMOVABLE_PARENTHETICALS) {
    out = out.replace(re, ' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Section C — deterministic automatic checks (reject on failure).
// ---------------------------------------------------------------------------

/** A fragment: a sentence that opens with a copula/auxiliary (no subject). */
export const FRAGMENT_OPENER_RE =
  /^(?:was|were|is|are|be|has|have|had|do|does|did)\b/i;

/** Split text into word tokens (letters/digits/apostrophes/hyphens). */
export function tokenize(text: string): string[] {
  return text.replace(/[^A-Za-z0-9'\- ]/g, ' ').split(/\s+/).filter(Boolean);
}

/** Common verbs in forms the -ing/-ed/-s/-es pattern misses (irregulars). */
const COMMON_VERBS = new Set([
  'was', 'were', 'is', 'are', 'am', 'be', 'been', 'being', 'have', 'has',
  'had', 'do', 'does', 'did', 'go', 'went', 'gone', 'come', 'came', 'make',
  'made', 'take', 'took', 'taken', 'know', 'knew', 'known', 'think',
  'thought', 'say', 'said', 'use', 'used', 'find', 'found', 'give', 'gave',
  'given', 'tell', 'told', 'work', 'lived', 'live', 'move', 'moved', 'hold',
  'held', 'keep', 'kept', 'let', 'bring', 'brought', 'see', 'saw', 'seen',
  'look', 'watch', 'play', 'call', 'tried', 'try', 'ask', 'need', 'felt',
  'feel', 'became', 'leave', 'left', 'put', 'mean', 'showed', 'show', 'hear',
  'heard', 'ran', 'run', 'start', 'started', 'grow', 'grew', 'stood', 'stand',
  'fell', 'fall', 'broke', 'break', 'spoke', 'speak', 'wore', 'wear', 'drove',
  'flew', 'swam', 'threw', 'wrote', 'worn', 'born', 'died', 'killed', 'built',
  'founded', 'established', 'created', 'developed', 'designed', 'discovered',
  'invented', 'published', 'studied', 'trained', 'managed', 'directed',
  'funded', 'restored', 'automated', 'dived', 'dove',
]);

/**
 * Lenient "does this sentence contain a verb?" check for the fragment test.
 * Deliberately lenient (any conjugated ending or a common verb) so it has few
 * false positives — it only flags a sentence when there is NO verb-like token
 * at all. The LLM reader test (Section C) catches the subtle fragments.
 */
export function hasVerbLikeToken(text: string): boolean {
  for (const t of tokenize(text)) {
    const lower = t.toLowerCase();
    if (lower.length < 3) continue;
    if (/(?:ing|ed|es|ies|s)$/.test(lower)) return true;
    if (COMMON_VERBS.has(lower)) return true;
  }
  return false;
}

/** Are parentheses, brackets, braces, and quotes all balanced in `text`? */
export function isBalanced(text: string): boolean {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (const c of text) {
    if (c === '(') paren++;
    else if (c === ')') {
      paren--;
      if (paren < 0) return false;
    } else if (c === '[') bracket++;
    else if (c === ']') {
      bracket--;
      if (bracket < 0) return false;
    } else if (c === '{') brace++;
    else if (c === '}') {
      brace--;
      if (brace < 0) return false;
    }
  }
  if (paren !== 0 || bracket !== 0 || brace !== 0) return false;
  const straight = (text.match(/"/g) || []).length;
  if (straight % 2 !== 0) return false;
  const curlyOpen = (text.match(/“/g) || []).length;
  const curlyClose = (text.match(/”/g) || []).length;
  return curlyOpen === curlyClose;
}

/** Does `sentence` parse as a sentence with a subject and a main verb? */
function hasSubjectAndVerb(sentence: string): boolean {
  const t = sentence.trim();
  // A verb-opener ("Was angry…") is a fragment (no subject).
  if (FRAGMENT_OPENER_RE.test(t)) return false;
  // A main verb is required.
  return hasFiniteVerb(t) || hasVerbLikeToken(t);
}

export type CardCheckFailure =
  | 'empty'
  | 'bad_start'
  | 'bad_end'
  | 'unbalanced'
  | 'leading_punct'
  | 'space_apostrophe'
  | 'double_space'
  | 'empty_brackets'
  | 'no_subject_verb';

/**
 * Runs the deterministic automatic checks (§C) for a card. Returns the list of
 * failures (empty = the card is accepted). The LLM reader check is a separate,
 * optional refinement and is not part of this gate.
 */
export function validateCard(
  card: { text: string; sentences: string[] }
): CardCheckFailure[] {
  const fails: CardCheckFailure[] = [];
  const text = card.text.trim();
  if (!text) return ['empty'];

  // 1. Starts with a capital letter or digit; ends with . ! ? or a closing quote.
  if (!/^[A-Z0-9"“]/.test(text)) fails.push('bad_start');
  if (!/[.!?""'’]$/.test(text)) fails.push('bad_end');

  // 2. Parentheses, brackets, and quotes are balanced.
  if (!isBalanced(text)) fails.push('unbalanced');

  // 3. No leading punctuation, no " 's", no double spaces, no empty brackets.
  if (/^[),\];:]/.test(text)) fails.push('leading_punct');
  if (/\s['’]s\b/.test(text)) fails.push('space_apostrophe');
  if (/\s{2,}/.test(text)) fails.push('double_space');
  if (/\(\s*\)|\[\s*\]|\{\s*\}/.test(text)) fails.push('empty_brackets');

  // 4. Every sentence parses with a subject and a main verb.
  for (const s of card.sentences) {
    if (!hasSubjectAndVerb(s)) {
      fails.push('no_subject_verb');
      break;
    }
  }

  return fails;
}

// ---------------------------------------------------------------------------
// Rule 1 — card boundaries.
// ---------------------------------------------------------------------------

/** Counts whitespace-separated words. */
export function countWords(text: string): number {
  return (text || '').split(/\s+/).filter(Boolean).length;
}

export interface ChunkOptions {
  /** Soft lower target (words). Cards are never dropped for being short. */
  minWords?: number;
  /** Hard upper bound (words). A single sentence over this is skipped, never cut. */
  maxWords?: number;
  /** Max sentences per card (§B rule 6: 1–3 consecutive sentences; default 3). */
  maxSentences?: number;
  /**
   * Run the §C automatic checks ({@link validateCard}) on every built card
   * and REJECT (drop) a card that fails one. Default true — the chunker only
   * ever emits acceptable cards.
   */
  validate?: boolean;
  /** Article title, used to protect a "?" / "!" in the title during segmentation. */
  articleTitle?: string;
}

/**
 * Splits `text` into cards, one or more whole sentences each (rule 1).
 *
 *  - Text is cleaned ({@link cleanForChunking}), segmented
 *    ({@link segmentSentences}), and each sentence's removable parentheticals
 *    are stripped ({@link normalizeParentheticals}).
 *  - 1–3 consecutive sentences are grouped (`maxSentences`, default 3 — §B
 *    rule 6) until the card would exceed `maxWords` (default 60). A card is
 *    emitted when adding the next sentence would pass either bound.
 *  - A single sentence that is already over `maxWords` is **skipped** — it is
 *    never cut or truncated to hit the limit.
 *  - Every built card runs the §C automatic checks ({@link validateCard}) and
 *    is REJECTED (dropped) on failure, unless `validate: false` is passed.
 *
 * `minWords` (default 20) is a soft target only: short cards are kept, never
 * dropped for being short, so no acceptable content is lost.
 */
export function chunkIntoCards(text: string, opts: ChunkOptions = {}): string[] {
  const { maxWords = 60, maxSentences = 3, validate = true, articleTitle } = opts;
  const clean = cleanForChunking(text);
  if (!clean) return [];

  const sentences = segmentSentences(clean, articleTitle)
    .map(normalizeParentheticals)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const groups: string[][] = [];
  let buf: string[] = [];
  let bufWords = 0;
  const flush = (): void => {
    if (buf.length) {
      groups.push(buf);
      buf = [];
      bufWords = 0;
    }
  };

  for (const sentence of sentences) {
    const wc = countWords(sentence);
    if (wc > maxWords) {
      // Rule 1: too long -> skip (never cut). Flush any pending card first.
      flush();
      continue;
    }
    if (buf.length && (buf.length >= maxSentences || bufWords + wc > maxWords)) {
      flush();
    }
    buf.push(sentence);
    bufWords += wc;
  }
  flush();

  const cards = groups.map((g) => ({ text: g.join(' '), sentences: g }));
  const kept = validate ? cards.filter((c) => validateCard(c).length === 0) : cards;
  return kept.map((c) => c.text);
}
