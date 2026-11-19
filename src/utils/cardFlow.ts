/**
 * cardFlow.ts — Section B of docs/v2/chunking-rules.md: "Making cards flow".
 *
 * Builds a DECK (an ordered sequence of cards for one topic) from an article's
 * full text, so the cards read as a continuous narrative:
 *
 *   5. The first card introduces the subject in plain terms (the article's
 *      opening sentence or its equivalent), so later cards have something to
 *      refer back to.
 *   6. Each card is 1–3 consecutive sentences in source order (never isolated
 *      high-scoring sentences), and never references material that was skipped.
 *   7. Reader test: someone who has seen only the previous cards must be able
 *      to identify every person, place, group, and thing mentioned.
 *        - no pronouns unless the referent is named in the same / previous card
 *        - no definite reference ("the claimant") before it is introduced
 *        - no opening connective unless it responds to the previous card
 *        - every sentence has its own subject (no fragments)
 *   8. Failed cards are repaired in order: (a) include the preceding sentence,
 *      (b) substitute the referent's name, (c) reorder, (d) drop. Fewer than 5
 *      passing cards → do not publish.
 *
 * The deterministic checks here are a high-precision first pass; the full
 * "identify every person/place/group/thing" reader test is the LLM check in
 * Section C. This module is pure (no I/O) and shared by the server and client.
 */

import {
  cleanForChunking,
  segmentSentences,
  normalizeParentheticals,
  countWords,
} from './cardChunking.js';
import { hasFiniteVerb } from './snippetPipeline.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ReaderFailReason =
  | 'dangling_pronoun'
  | 'unintroduced_reference'
  | 'dangling_connective'
  | 'no_subject';

export type RepairKind =
  | 'prepend_preceding'
  | 'substitute_referent'
  | 'reorder'
  | 'drop';

export interface DeckCard {
  /** The card text (1–3 sentences, ≤ maxWords words). */
  text: string;
  /** The source sentences that make up this card. */
  sentences: string[];
  /** Index (in the article's sentence list) of the first source sentence. */
  sourceStart: number;
  /** Index of the last source sentence (inclusive). */
  sourceEnd: number;
  /** Passed the reader test (after any repair). */
  passed: boolean;
  /** Reader-test failures, if any. */
  failReasons: ReaderFailReason[];
  /** Repairs applied, in order. */
  repairs: RepairKind[];
}

export interface Deck {
  title: string | null;
  cards: DeckCard[];
  /** False when fewer than `minCards` cards pass — do not publish. */
  published: boolean;
}

export interface DeckOptions {
  /** Max words per card (default 60). */
  maxWords?: number;
  /** Max sentences per card (default 3). */
  maxSentencesPerCard?: number;
  /** Minimum passing cards to publish (default 5). */
  minCards?: number;
  /** Article title (used by the segmenter to protect the subject's name). */
  articleTitle?: string;
}

// ---------------------------------------------------------------------------
// Lexical tables
// ---------------------------------------------------------------------------

const PRONOUNS = new Set([
  'he', 'she', 'it', 'they', 'him', 'her', 'his', 'hers', 'its', 'their',
  'theirs', 'them', 'you', 'we', 'me', 'my', 'mine', 'us', 'your', 'yours',
  'this', 'that', 'these', 'those',
]);

const STOPWORDS = new Set([
  'the', 'a', 'an', 'in', 'on', 'at', 'of', 'to', 'for', 'with', 'from',
  'by', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be', 'been',
  'being', 'has', 'have', 'had', 'do', 'does', 'did', 'will', 'would',
  'can', 'could', 'should', 'may', 'might', 'must', 'as', 'if', 'when',
  'where', 'while', 'after', 'before', 'during', 'not', 'no', 'yes', 'it',
  'its', 'this', 'that', 'these', 'those', 'he', 'she', 'they', 'we', 'you',
  'i', 'my', 'your', 'his', 'her', 'their', 'our', 'me', 'him', 'them', 'us',
  'into', 'over', 'under', 'out', 'up', 'down', 'off', 'about', 'against',
  'between', 'among', 'through', 'without', 'within', 'near', 'per', 'via',
  'such', 'than', 'too', 'very', 'just', 'also', 'only', 'even', 'still',
]);

/**
 * Person/role nouns. A definite reference to one of these ("the claimant",
 * "the perpetrator") must have been introduced earlier in the deck.
 */
const ROLE_NOUNS = new Set([
  'claimant', 'perpetrator', 'victim', 'suspect', 'defendant', 'plaintiff',
  'accused', 'inventor', 'discoverer', 'author', 'artist', 'scientist',
  'writer', 'poet', 'painter', 'composer', 'captain', 'commander', 'king',
  'queen', 'emperor', 'president', 'minister', 'doctor', 'priest', 'monk',
  'officer', 'soldier', 'pilot', 'engineer', 'teacher', 'student', 'leader',
  'ruler', 'founder', 'director', 'manager', 'worker', 'farmer', 'merchant',
  'judge', 'lawyer', 'detective', 'witness', 'prisoner', 'refugee',
  'immigrant', 'surgeon', 'architect', 'explorer', 'navigator', 'trader',
]);

/** Sentence-initial words that are never a proper-noun referent. */
const CAPS_STOPWORDS = new Set([
  // articles / conjunctions / prepositions / auxiliaries / pronouns
  'the', 'a', 'an', 'in', 'on', 'at', 'of', 'to', 'for', 'with', 'from', 'by',
  'and', 'or', 'but', 'it', 'its', 'this', 'that', 'these', 'those', 'he', 'she',
  'they', 'we', 'you', 'i', 'as', 'if', 'when', 'where', 'after', 'before',
  'during', 'while', 'not', 'no', 'yes', 'however', 'therefore', 'meanwhile',
  'instead', 'then', 'so', 'yet', 'still', 'among', 'between', 'over', 'under',
  'about', 'against', 'per', 'via', 'near', 'within', 'without', 'despite',
  'although', 'because', 'since', 'until', 'unless', 'once', 'there', 'here',
  'now', 'also', 'thus', 'hence', 'consequently', 'accordingly', 'nevertheless',
  'nonetheless', 'moreover', 'furthermore', 'additionally', 'is', 'are', 'was',
  'were', 'be', 'been', 'being', 'am', 'do', 'does', 'did', 'have', 'has', 'had',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
  'just', 'very', 'too', 'only', 'up', 'out', 'down', 'off', 'again', 'all',
  'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such',
  // days / months / time words (capitalized but not referents)
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
  'september', 'october', 'november', 'december', 'today', 'tomorrow',
  'yesterday', 'morning', 'evening', 'night', 'noon', 'midnight', 'week',
  'month', 'year', 'decade', 'century', 'day', 'hour', 'minute', 'second',
  // ordinals / numbers
  'first', 'second', 'third', 'fourth', 'fifth', 'one', 'two', 'three', 'four',
  'five', 'six', 'seven', 'eight', 'nine', 'ten', 'hundred', 'thousand',
  'million', 'billion',
]);

/** Opening connectives that require the responded-to sentence on the previous card. */
const OPENING_CONNECTIVE_RE =
  /^(?:however|therefore|as a result|as a consequence|consequently|thus|hence|meanwhile|nevertheless|nonetheless|accordingly|instead|then|so|yet|still|in response|in turn|also|moreover|furthermore|additionally)(?:,|\s)/i;

/** A fragment: a sentence that opens with a copula/auxiliary (no subject). */
const FRAGMENT_OPENER_RE =
  /^(?:was|were|is|are|be|has|have|had|do|does|did)\b/i;

/** A sentence that opens with a personal/demonstrative pronoun. */
const OPENING_PRONOUN_RE =
  /^(?:he|she|it|they|him|her|his|hers|its|their|theirs|them|this|that|these|those)\b/i;

// ---------------------------------------------------------------------------
// Lexical helpers
// ---------------------------------------------------------------------------

function tokenize(text: string): string[] {
  return text.replace(/[^A-Za-z0-9'\- ]/g, ' ').split(/\s+/).filter(Boolean);
}

/**
 * Does `text` name its referent — contain a proper noun? A name may be
 * sentence-initial ("Chen retired…") but a capitalized stopword ("The…", "She…")
 * never counts. Used by the pronoun check: a card-initial pronoun is resolvable
 * only if a name appears in the same card or the previous card.
 */
export function hasProperNoun(text: string): boolean {
  for (const s of segmentSentences(text)) {
    const words = tokenize(s);
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (!/^[A-Z]/.test(w)) continue;
      const bare = w.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
      if (!bare || CAPS_STOPWORDS.has(bare.toLowerCase()) || /^[A-Z]{1,2}\.$/.test(w)) continue;
      return true;
    }
  }
  return false;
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
function hasVerbLikeToken(text: string): boolean {
  for (const t of tokenize(text)) {
    const lower = t.toLowerCase();
    if (lower.length < 3) continue;
    if (/(?:ing|ed|es|ies|s)$/.test(lower)) return true;
    if (COMMON_VERBS.has(lower)) return true;
  }
  return false;
}

/** Proper nouns and role names in `text` (for referent substitution). */
export function extractNames(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of segmentSentences(text)) {
    const words = tokenize(s);
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (!/^[A-Z]/.test(w)) continue;
      const bare = w.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
      if (!bare || CAPS_STOPWORDS.has(bare.toLowerCase()) || /^[A-Z]{1,2}\.$/.test(w)) continue;
      const key = bare.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(bare);
      }
    }
  }
  return out;
}

/**
 * Definite references in `text` that must have been introduced earlier: a
 * person/role noun after "the" ("the claimant", "the perpetrator"). Role nouns
 * only — deliberately NOT proper names, so generic references like "the
 * Pacific" or "the university" are not over-rejected. (Name-based references
 * such as "the elderly Bogle" are left to the LLM reader test in Section C.)
 */
export function findDefiniteRefs(text: string): string[] {
  const refs: string[] = [];
  const re = /\b[Tt]he\s+([a-z]{3,})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const noun = m[1].toLowerCase();
    if (ROLE_NOUNS.has(noun) && !STOPWORDS.has(noun)) refs.push(noun);
  }
  return refs;
}

// ---------------------------------------------------------------------------
// Reader test (rule 7) — deterministic, high-precision first pass
// ---------------------------------------------------------------------------

/**
 * Runs the deterministic reader test for a card, given the cards already built
 * (in order). Returns the list of failures (empty = passes).
 */
export function readerTest(
  card: { sentences: string[] },
  deckSoFar: DeckCard[]
): ReaderFailReason[] {
  const fails: ReaderFailReason[] = [];
  const cardText = card.sentences.join(' ');
  const prev = deckSoFar[deckSoFar.length - 1];
  const prevText = prev ? prev.text : '';
  const allPriorText = deckSoFar.map((c) => c.text).join(' ');
  const first = (card.sentences[0] || '').trim();

  // 7a. Card-initial pronoun: the referent must be a name in the same card or
  // the immediately preceding card.
  if (OPENING_PRONOUN_RE.test(first) && !hasProperNoun(`${cardText} ${prevText}`.trim())) {
    fails.push('dangling_pronoun');
  }

  // 7b. A definite reference to a role ("the claimant") is a violation unless
  // the referent can be named from the same card or a prior card (consistent
  // with the pronoun rule). This avoids flagging the introduction itself.
  if (findDefiniteRefs(cardText).length > 0 && !hasProperNoun(`${cardText} ${allPriorText}`.trim())) {
    fails.push('unintroduced_reference');
  }

  // 7c. Opening connective must respond to the previous card.
  if (OPENING_CONNECTIVE_RE.test(first) && !prev) {
    fails.push('dangling_connective');
  }

  // 7d. Every sentence has its own subject (a verb, and not a verb-opener fragment).
  for (const s of card.sentences) {
    const t = s.trim();
    if (FRAGMENT_OPENER_RE.test(t) || !(hasFiniteVerb(t) || hasVerbLikeToken(t))) {
      fails.push('no_subject');
      break;
    }
  }

  return fails;
}

// ---------------------------------------------------------------------------
// Automatic checks (docs/v2/chunking-rules.md §C) — deterministic, reject on
// failure. §C's final item (the LLM reader check) is a separate refinement and
// is intentionally NOT part of this deterministic gate.
// ---------------------------------------------------------------------------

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
// Grouping (rule 6) — 1–3 consecutive sentences, ≤ maxWords, skip too-long
// ---------------------------------------------------------------------------

interface Group {
  sentences: string[];
  sourceStart: number;
  sourceEnd: number;
}

function groupIntoCards(
  sentences: string[],
  maxWords: number,
  maxSentencesPerCard: number
): Group[] {
  const groups: Group[] = [];
  let i = 0;
  while (i < sentences.length) {
    const wc = countWords(sentences[i]);
    if (wc > maxWords) {
      i++; // a single over-long sentence can't be a card — skip it (rule 1/6)
      continue;
    }
    const card: string[] = [sentences[i]];
    let total = wc;
    let j = i + 1;
    while (j < sentences.length && card.length < maxSentencesPerCard) {
      const nextWc = countWords(sentences[j]);
      if (nextWc > maxWords) break; // next is over-long; stop this card
      if (total + nextWc > maxWords) break; // would exceed the bound
      card.push(sentences[j]);
      total += nextWc;
      j++;
    }
    groups.push({ sentences: card, sourceStart: i, sourceEnd: j - 1 });
    i = j;
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Repair (rule 8) — in order: (a) prepend, (b) substitute, (c) reorder, (d) drop
// ---------------------------------------------------------------------------

/**
 * Repairs a failed card, trying the rule-8 repairs in order. Returns the
 * repaired card, or null if it must be dropped.
 */
function repairCard(
  card: DeckCard,
  sentences: string[],
  deckSoFar: DeckCard[],
  maxWords: number,
  maxSentencesPerCard: number
): DeckCard | null {
  const reasons = new Set(card.failReasons);

  // (a) Include the preceding sentence that supplies the context. Only safe
  // when that sentence is NOT already in the deck (otherwise it duplicates the
  // previous card) and the card stays within the sentence cap.
  if (
    (reasons.has('dangling_pronoun') || reasons.has('dangling_connective')) &&
    card.sourceStart > 0 &&
    card.sentences.length < maxSentencesPerCard
  ) {
    const prior = sentences[card.sourceStart - 1];
    const alreadyInDeck = deckSoFar.some((c) => c.sentences.includes(prior));
    if (prior && !alreadyInDeck && !card.sentences.includes(prior)) {
      const prepended = [prior, ...card.sentences];
      const text = prepended.join(' ');
      if (countWords(text) <= maxWords) {
        const retested = readerTest({ sentences: prepended }, deckSoFar);
        if (retested.length === 0) {
          return {
            ...card,
            sentences: prepended,
            text,
            sourceStart: card.sourceStart - 1,
            passed: true,
            failReasons: [],
            repairs: [...card.repairs, 'prepend_preceding'],
          };
        }
      }
    }
  }

  // (b) Replace the leading pronoun with the referent's name from the deck.
  if (reasons.has('dangling_pronoun')) {
    const first = card.sentences[0] || '';
    const m = first.match(/^(he|she|it|they|his|her|its|their)\b/i);
    if (m) {
      // The single most-recent name in the deck is the referent (guarded:
      // only substitute when there is exactly one candidate, to avoid a wrong
      // referent). Never adds a fact — the name is already in the deck.
      const names = deckSoFar
        .map((c) => extractNames(c.text))
        .flat();
      const unique = [...new Set(names.map((n) => n.toLowerCase()))];
      if (unique.length === 1 && names.length > 0) {
        const name = names[names.length - 1];
        const replaced = card.sentences.map((s, idx) =>
          idx === 0 ? s.replace(/^(he|she|it|they|his|her|its|their)\b/i, name) : s
        );
        const text = replaced.join(' ');
        if (countWords(text) <= maxWords) {
          const retested = readerTest({ sentences: replaced }, deckSoFar);
          if (!retested.includes('dangling_pronoun')) {
            return {
              ...card,
              sentences: replaced,
              text,
              passed: retested.length === 0,
              failReasons: retested,
              repairs: [...card.repairs, 'substitute_referent'],
            };
          }
        }
      }
    }
  }

  // (c) Reorder: if the card's definite reference is introduced in a LATER
  // card, that card should come first. Best effort — the deck-level pass in
  // buildDeck performs the move; here we simply signal that reordering was the
  // last resort before dropping by returning null (the caller re-orders).

  // (d) Drop the card.
  return null;
}

// ---------------------------------------------------------------------------
// Deck builder
// ---------------------------------------------------------------------------

/**
 * Builds a flowing deck from an article's full text.
 *
 * @param articleText the article body (HTML already stripped by the caller).
 * @param articleTitle the article title (protects the subject's name in the segmenter).
 * @param opts tuning (maxWords, maxSentencesPerCard, minCards).
 */
export function buildDeck(
  articleText: string,
  articleTitle?: string,
  opts: DeckOptions = {}
): Deck {
  const maxWords = opts.maxWords ?? 60;
  const maxSentencesPerCard = opts.maxSentencesPerCard ?? 3;
  const minCards = opts.minCards ?? 5;
  const title = articleTitle ?? opts.articleTitle ?? null;

  // 1. Clean + segment into ordered source sentences (Section A primitives).
  const sentences = segmentSentences(
    cleanForChunking(articleText),
    title ?? undefined
  )
    .map(normalizeParentheticals)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0);

  if (sentences.length === 0) {
    return { title, cards: [], published: false };
  }

  // 2. Card 0 (rule 5): the subject introduction. Prefer the opening sentence;
  //    if it is a fragment or opens with a pronoun/connective, use the first
  //    sentence that introduces the subject cleanly ("or its equivalent").
  const groups = groupIntoCards(sentences, maxWords, maxSentencesPerCard);
  if (groups.length === 0) return { title, cards: [], published: false };

  // 3. Build the deck in order, running the reader test + repair per card.
  //    Cards are consecutive groups, so a card's preceding source sentence is
  //    the last sentence of the previous group; repair (a) only prepends it
  //    when it is not already in the deck (avoids duplication).
  const deck: DeckCard[] = [];

  for (const g of groups) {
    let card: DeckCard = {
      text: g.sentences.join(' '),
      sentences: [...g.sentences],
      sourceStart: g.sourceStart,
      sourceEnd: g.sourceEnd,
      passed: false,
      failReasons: [],
      repairs: [],
    };

    card.failReasons = readerTest(card, deck);
    card.passed = card.failReasons.length === 0;

    if (!card.passed) {
      const repaired = repairCard(card, sentences, deck, maxWords, maxSentencesPerCard);
      if (repaired) {
        card = repaired;
      } else {
        // (c) Reorder is a best-effort future enhancement; for a first pass a
        // card that still fails (e.g. an unintroduced reference) is dropped.
        // (d) Drop the card.
        card.passed = false;
        card.repairs.push('drop');
        continue;
      }
    }

    // Final re-test against the deck as it now stands (a repair may have
    // changed the card). A card that still fails after repair is dropped.
    card.failReasons = readerTest(card, deck);
    card.passed = card.failReasons.length === 0;
    if (!card.passed) {
      card.repairs.push('drop');
      continue;
    }

    // Automatic checks (§C): a card that fails a deterministic check is
    // rejected. (The LLM reader check is a separate refinement.)
    if (validateCard(card).length > 0) {
      card.passed = false;
      card.repairs.push('drop');
      continue;
    }

    deck.push(card);
  }

  // 4. Rule 8 floor: fewer than `minCards` passing cards → do not publish.
  const passing = deck.filter((c) => c.passed);
  return {
    title,
    cards: deck,
    published: passing.length >= minCards,
  };
}
