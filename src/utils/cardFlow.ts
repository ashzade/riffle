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
  tokenize,
  FRAGMENT_OPENER_RE,
  hasVerbLikeToken,
  isBalanced,
  validateCard,
  type CardCheckFailure,
} from './cardChunking.js';
import { findMidSceneContextJump, hasFiniteVerb, type CandidateExtraction } from './snippetPipeline.js';

// §C's deterministic checks live in the canonical chunker (cardChunking) so
// every card producer shares one gate; cardFlow re-exports them for its
// existing consumers (deck builder, tests, tooling).
export { isBalanced, validateCard };
export type { CardCheckFailure };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ReaderFailReason =
  | 'dangling_pronoun'
  | 'inner_pronoun'
  | 'unintroduced_reference'
  | 'dangling_connective'
  | 'non_adjacent_connective'
  | 'no_subject';

export type RepairKind =
  | 'prepend_preceding'
  | 'substitute_referent'
  | 'reorder'
  | 'drop';

export interface StructuredSentence {
  text: string;
  sectionTitle?: string;
  paragraphId: number;
  sourceIndex: number;
}

export type CardRole = 'setup' | 'turn' | 'payoff';

export interface DeckCard {
  /** Stable pipeline card ID (v2 single pipeline). */
  id?: string;
  /** The card text (1–3 sentences, ≤ maxWords words; up to repairMaxWords after setup repair). */
  text: string;
  /** The source sentences that make up this card. */
  sentences: string[];
  /** Verbatim source sentence IDs (e.g. ["s3", "s4", "s5"]). */
  sentenceIds?: string[];
  /** Index (in the article's sentence list) of the first source sentence. */
  sourceStart: number;
  /** Index of the last source sentence (inclusive). */
  sourceEnd: number;
  /** Build-time paragraph identifier preventing merges/repairs across paragraph breaks. */
  paragraphId?: number;
  /** Wikipedia section title for the card's source paragraph. */
  sectionTitle?: string;
  /** Cleaned human-readable chapter/section heading (omitted when generic or blank). */
  chapterTitle?: string;
  /** Zero-based chapter sequence number for deterministic transition detection. */
  chapterIndex?: number;
  /** True on the first card of a new chapter/section within the deck. */
  isChapterStart?: boolean;
  /** Narrative beat role assigned by the Python deck planner (v2 single pipeline). */
  role?: CardRole;
  /**
   * Media belonging to this card rather than to a fact card at the same index. The app caps
   * its fact list at MAX_FACTS, so a deck longer than that loses every image past the cap
   * when media is carried positionally — which is why a published deck
   * (docs/v2/riffle-deck-pipeline.md §8) carries its own. Optional: app-chunked decks leave
   * it unset and keep the positional carry-over.
   */
  mediaUrl?: string;
  mediaType?: 'image' | 'video';
  mediaAttribution?: string;
  mediaCaption?: string;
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
  /** Soft max words per card during initial grouping (default 60). */
  maxWords?: number;
  /** Soft ceiling allowed when prepending setup context repairs a card (default 85). */
  repairMaxWords?: number;
  /** Max sentences per card (default 3). */
  maxSentencesPerCard?: number;
  /** Minimum passing cards to publish (default 5). */
  minCards?: number;
  /** Article title (used by the segmenter to protect the subject's name and filter duplicate chapter labels). */
  articleTitle?: string;
}

// ---------------------------------------------------------------------------
// Lexical tables
// ---------------------------------------------------------------------------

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

/**
 * Event/situation nouns that presuppose an earlier introduction when preceded
 * by "the" (e.g. "the battle", "the situation", "the siege"). Unlike proper
 * names, a sentence containing "Grant" must NOT excuse an unintroduced "the battle".
 */
const EVENT_DEFINITE_NOUNS = new Set([
  'battle', 'siege', 'conflict', 'situation', 'incident', 'attack', 'campaign',
  'treaty', 'defeat', 'victory', 'ambush', 'raid', 'crisis', 'affair',
  'disaster', 'clash', 'retreat', 'assault', 'revolt', 'uprising', 'verdict',
  'accident', 'scandal', 'offensive', 'surrender', 'invasion', 'rebellion',
  'engagement', 'negotiation', 'expedition', 'skirmish', 'massacre', 'riot',
  'strike', 'hearing', 'investigation', 'explosion', 'collapse', 'mutiny',
]);

/** Opening connectives that require the responded-to sentence on the previous card. */
export const OPENING_CONNECTIVE_RE =
  /^(?:however|therefore|as a result|as a consequence|consequently|thus|hence|meanwhile|nevertheless|nonetheless|accordingly|instead|then|so|yet|still|in response|in turn|also|moreover|furthermore|additionally|although|though|even though|despite|in spite of|whereas)(?:,|\s)/i;

/** A sentence that opens with a personal/demonstrative pronoun. */
export const OPENING_PRONOUN_RE =
  /^(?:he|she|it|they|him|her|his|hers|its|their|theirs|them|this|that|these|those)\b/i;

/** Inner-sentence object/possessive pronouns that strongly demand a distinct prior referent. */
export const INNER_OBJECT_PRONOUN_RE = /\b(him|them|hers|theirs)\b/i;

/** Generic section headings that should never render as chapter transition kickers. */
const GENERIC_CHAPTER_RE =
  /^(?:lead|\(lead\)|overview|introduction|intro|summary|fact|facts|detail\s*\d*|background|legacy|in\s+popular\s+culture|popular\s+culture|misc|miscellaneous|other|see also|references|external links|notes|further reading)$/i;

/** Cleans a raw section/chapter heading, returning undefined if generic or redundant with the topic title. */
export function cleanChapterTitle(raw?: string | null, topicTitle?: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/^Category:\s*/i, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  if (GENERIC_CHAPTER_RE.test(cleaned)) return undefined;
  if (/^.+?\s+[—–-]\s+detail\s*\d+$/i.test(cleaned)) return undefined;
  if (topicTitle) {
    const normTopic = topicTitle.trim().toLowerCase();
    const normCleaned = cleaned.toLowerCase();
    if (normCleaned === normTopic) return undefined;
  }
  return cleaned;
}

export interface ResolveChapterLabelInput {
  sectionTitle?: string | null;
  previousSectionTitle?: string | null;
  proposedTitle?: string | null;
  sourceText: string;
  articleTitle?: string | null;
}

/**
 * Stage 6 source-grounded chapter label resolver (mirrors Python `riffle.deck.labels.resolve_chapter_label`):
 * 1. If the chapter starts under a new cleaned Wikipedia section heading, use it.
 * 2. Otherwise accept a planner-proposed label ONLY if it is a literal case-insensitive
 *    substring of the beat's source text or section heading.
 * 3. Otherwise return undefined.
 * 4. Always suppress generic headings and exact article title matches.
 */
export function resolveChapterLabel(input: ResolveChapterLabelInput): string | undefined {
  const cleanedSection = cleanChapterTitle(input.sectionTitle, input.articleTitle);
  const prevCleaned = input.previousSectionTitle
    ? cleanChapterTitle(input.previousSectionTitle, input.articleTitle)
    : undefined;

  if (cleanedSection && cleanedSection.toLowerCase() !== (prevCleaned ?? '').toLowerCase()) {
    return cleanedSection;
  }

  const cleanedProposed = cleanChapterTitle(input.proposedTitle, input.articleTitle);
  if (cleanedProposed) {
    const needle = cleanedProposed.toLowerCase();
    const haystack = `${input.sourceText} ${input.sectionTitle ?? ''}`.toLowerCase();
    if (haystack.includes(needle)) return cleanedProposed;
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// Lexical helpers
// ---------------------------------------------------------------------------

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

/**
 * Finds definite event/situation references ("the battle", "the situation")
 * that were NOT already introduced earlier in the deck or earlier in the same
 * sentence/card.
 */
export function findUnintroducedEventRefs(
  sentences: string[],
  priorText: string
): string[] {
  const priorLower = priorText.toLowerCase();
  const missing: string[] = [];
  const re = /\b[Tt]he\s+([a-z]{3,})\b/g;
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    const earlierInCard = sentences.slice(0, i).join(' ').toLowerCase();
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) {
      const noun = m[1].toLowerCase();
      if (!EVENT_DEFINITE_NOUNS.has(noun)) continue;
      // Allow self-introducing appositives/relative clauses in the same sentence
      // like "the battle of Shiloh" or "the treaty that ended the war".
      const after = s.slice(m.index + m[0].length);
      if (/^\s+(?:of|at|near|in|for|against|between|that|which|who)\s+[A-Z0-9"“‘]/i.test(after)) {
        continue;
      }
      if (/^\s+of\s+[a-z]/i.test(after)) {
        continue;
      }
      const nounRe = new RegExp(`\\b${noun}s?\\b`, 'i');
      if (nounRe.test(priorLower) || nounRe.test(earlierInCard)) continue;
      if (!missing.includes(noun)) missing.push(noun);
    }
  }
  return missing;
}

// ---------------------------------------------------------------------------
// Reader test (rule 7) — deterministic, high-precision first pass
// ---------------------------------------------------------------------------

/**
 * Checks whether a sentence contains an unresolved mid-sentence object pronoun
 * (e.g. "Utnapishtim can only tell him the secret..."). A newly introduced
 * subject inside the same sentence before the pronoun does NOT resolve a
 * non-reflexive object pronoun like "him" or "them" — a prior sentence or card
 * (excluding the topic title itself) must have introduced a referent.
 */
function hasUnresolvedInnerPronoun(
  sentences: string[],
  prevText: string,
  allPriorText: string,
  topicTitle?: string
): boolean {
  const titleTokens = new Set(
    (topicTitle || '')
      .toLowerCase()
      .split(/\s+/)
      .map((w) => w.replace(/[^a-z]/g, ''))
      .filter((w) => w.length > 2 && !STOPWORDS.has(w))
  );

  const hasNonTitleProperNoun = (text: string): boolean => {
    const names = extractNames(text);
    return names.some((n) => !titleTokens.has(n.toLowerCase()));
  };

  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i].trim();
    const match = INNER_OBJECT_PRONOUN_RE.exec(s);
    if (!match || match.index === undefined) continue;

    // Context before this sentence: earlier sentences inside the same card,
    // the immediately preceding card, or any prior card introducing names.
    const earlierInCard = sentences.slice(0, i).join(' ');
    if (hasNonTitleProperNoun(earlierInCard)) continue;
    if (hasNonTitleProperNoun(prevText)) continue;
    if (hasNonTitleProperNoun(allPriorText)) continue;

    // Allow rare intra-sentence resolution when a name appears inside a distinct
    // preceding clause separated by punctuation (e.g. "When Gilgamesh arrived, the priest told him...").
    const before = s.slice(0, match.index);
    const clauseParts = before.split(/[,;:]/);
    if (clauseParts.length > 1) {
      const priorClauses = clauseParts.slice(0, -1).join(' ');
      if (hasNonTitleProperNoun(priorClauses)) continue;
    }

    return true;
  }
  return false;
}

/**
 * @deprecated v2 Single Pipeline: Python `riffle-pipeline` owns the reader-test judge.
 * Retained only for legacy regression tests; do not call in app runtime.
 */
export function readerTest(
  card: { sentences: string[]; sourceStart?: number; chapterIndex?: number },
  deckSoFar: DeckCard[],
  opts?: { articleTitle?: string }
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

  // 7a-bis. Unresolved inner-sentence object pronoun ("...can only tell him...").
  // When a card starts a brand-new chapter/section without carrying the setup
  // sentence, only earlier sentences in the same card or a matching prior
  // non-title entity can supply the referent.
  const isChapterJump =
    Boolean(prev) &&
    card.chapterIndex !== undefined &&
    prev?.chapterIndex !== undefined &&
    card.chapterIndex !== prev.chapterIndex;
  const scopedPrior = isChapterJump ? '' : prevText;
  const scopedAllPrior = isChapterJump ? '' : allPriorText;
  if (hasUnresolvedInnerPronoun(card.sentences, scopedPrior, scopedAllPrior, opts?.articleTitle)) {
    fails.push('inner_pronoun');
  }

  // 7b. Definite references & pronoun-free mid-scene jumps:
  //   - Role nouns ("the claimant") require a proper noun in the card or deck so far.
  //   - Event/situation nouns ("the battle", "the situation") require the event
  //     itself to have been named earlier (or self-qualified like "the battle of Shiloh"),
  //     never excused simply because a person's name ("Grant") appears in the sentence.
  //   - Restrictive/reactive mid-scene jumps ("Utnapishtim could only reveal the secret...")
  //     require the subject to have been named earlier (or a framing sentence earlier
  //     in the same card), even when no pronoun remains.
  const hasMidSceneJump = card.sentences.some((s, idx) =>
    Boolean(
      findMidSceneContextJump(s, {
        articleTitle: opts?.articleTitle,
        priorText: scopedAllPrior,
        earlierInCard: card.sentences.slice(0, idx).join(' '),
      })
    )
  );
  if (
    hasMidSceneJump ||
    (findDefiniteRefs(cardText).length > 0 && !hasProperNoun(`${cardText} ${allPriorText}`.trim())) ||
    findUnintroducedEventRefs(card.sentences, allPriorText).length > 0
  ) {
    fails.push('unintroduced_reference');
  }

  // 7c. Opening connective must respond to the immediately preceding source sentence.
  if (OPENING_CONNECTIVE_RE.test(first)) {
    if (!prev) {
      fails.push('dangling_connective');
    } else if (
      card.sourceStart !== undefined &&
      prev.sourceEnd !== undefined &&
      card.sourceStart !== prev.sourceEnd + 1
    ) {
      fails.push('non_adjacent_connective');
    }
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

/**
 * @deprecated v2 Single Pipeline: runtime reader-test filtering is removed from the app.
 * Python `riffle-pipeline` is the single source of deck validation and ordering.
 */
export function filterCardsForFlow<T extends { extractText: string; chapterIndex?: number; chapterTitle?: string }>(
  cards: T[],
  hookText: string,
  articleTitle?: string,
  minKeep = 5
): T[] {
  if (cards.length <= 1) return cards;
  const hook = hookText.trim();
  const buildPrior = (kept: T[]): DeckCard[] => {
    const prior: DeckCard[] = hook
      ? [{
          text: hook,
          sentences: [hook],
          sourceStart: -1,
          sourceEnd: -1,
          passed: true,
          failReasons: [],
          repairs: [],
        }]
      : [];
    kept.forEach((c, idx) => {
      prior.push({
        text: c.extractText,
        sentences: segmentSentences(c.extractText, articleTitle),
        sourceStart: idx,
        sourceEnd: idx,
        ...(c.chapterIndex !== undefined ? { chapterIndex: c.chapterIndex } : {}),
        ...(c.chapterTitle ? { chapterTitle: c.chapterTitle } : {}),
        passed: true,
        failReasons: [],
        repairs: [],
      });
    });
    return prior;
  };

  const kept: T[] = [];
  const dropped: T[] = [];
  for (const c of cards) {
    const sentences = segmentSentences(c.extractText, articleTitle);
    const prior = buildPrior(kept);
    const fails = readerTest(
      {
        sentences: sentences.length > 0 ? sentences : [c.extractText],
        chapterIndex: c.chapterIndex,
      },
      prior,
      { articleTitle }
    );
    // Also reject a cold concession opener ("Although Grant had won...") immediately
    // after an unrelated hook (or when a preceding card was dropped right before it).
    const firstSentence = (sentences[0] || c.extractText).trim();
    const coldConcession =
      kept.length === 0 &&
      /^(?:although|though|even though|despite|in spite of|whereas)\b/i.test(firstSentence);

    if (fails.length === 0 && !coldConcession) {
      kept.push(c);
    } else {
      dropped.push(c);
    }
  }

  // Never drop a card list below the readable deck floor when only legacy facts exist;
  // backfill from dropped cards only AFTER keeping every passing card first, so broken
  // openers (like "Although Grant had won the battle...") move behind self-contained context.
  if (kept.length >= minKeep || dropped.length === 0) return kept;
  const needed = Math.min(minKeep, cards.length) - kept.length;
  return [...kept, ...dropped.slice(0, needed)];
}

// ---------------------------------------------------------------------------
// Grouping (rule 6) — 1–3 consecutive sentences, ≤ maxWords, skip too-long
// ---------------------------------------------------------------------------

interface Group {
  sentences: string[];
  sourceStart: number;
  sourceEnd: number;
  paragraphId?: number;
  chapterTitle?: string;
  chapterIndex?: number;
}

function groupIntoCards(
  sentences: string[],
  maxWords: number,
  maxSentencesPerCard: number,
  meta?: Array<{ paragraphId?: number; chapterTitle?: string; chapterIndex?: number }>
): Group[] {
  const groups: Group[] = [];
  let i = 0;
  while (i < sentences.length) {
    const wc = countWords(sentences[i]);
    if (wc > maxWords) {
      i++; // a single over-long sentence can't be a card — skip it (rule 1/6)
      continue;
    }
    const baseMeta = meta?.[i];
    const card: string[] = [sentences[i]];
    let total = wc;
    let j = i + 1;
    while (j < sentences.length && card.length < maxSentencesPerCard) {
      const nextMeta = meta?.[j];
      // Hard wall: never merge sentences across paragraph or chapter boundaries.
      if (
        baseMeta &&
        nextMeta &&
        ((baseMeta.paragraphId !== undefined &&
          nextMeta.paragraphId !== undefined &&
          baseMeta.paragraphId !== nextMeta.paragraphId) ||
          (baseMeta.chapterIndex !== undefined &&
            nextMeta.chapterIndex !== undefined &&
            baseMeta.chapterIndex !== nextMeta.chapterIndex))
      ) {
        break;
      }
      const nextWc = countWords(sentences[j]);
      if (nextWc > maxWords) break; // next is over-long; stop this card
      if (total + nextWc > maxWords) break; // would exceed the bound
      card.push(sentences[j]);
      total += nextWc;
      j++;
    }
    groups.push({
      sentences: card,
      sourceStart: i,
      sourceEnd: j - 1,
      paragraphId: baseMeta?.paragraphId,
      chapterTitle: baseMeta?.chapterTitle,
      chapterIndex: baseMeta?.chapterIndex,
    });
    i = j;
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Repair (rule 8) — in order: (a) prepend 1–2 setup sentences, (b) substitute, (c) reorder, (d) drop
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
  repairMaxWords: number,
  maxSentencesPerCard: number,
  meta?: Array<{ paragraphId?: number; chapterTitle?: string; chapterIndex?: number }>,
  articleTitle?: string
): DeckCard | null {
  const reasons = new Set(card.failReasons);
  const canPrepend =
    reasons.has('dangling_pronoun') ||
    reasons.has('inner_pronoun') ||
    reasons.has('unintroduced_reference') ||
    reasons.has('dangling_connective') ||
    reasons.has('non_adjacent_connective');

  // (a) Pull in 1–2 preceding setup sentences from the SAME paragraph and
  // chapter, allowing the soft repair word budget so vivid mid-story quotes
  // keep their introduction instead of being dropped or rendered cold.
  if (canPrepend && card.sourceStart > 0 && card.sentences.length < maxSentencesPerCard) {
    const maxExtra = Math.min(2, maxSentencesPerCard - card.sentences.length, card.sourceStart);
    const cardMeta = meta?.[card.sourceStart];
    for (let extra = 1; extra <= maxExtra; extra++) {
      const startIdx = card.sourceStart - extra;
      const priorSlice = sentences.slice(startIdx, card.sourceStart);
      if (priorSlice.length === 0) break;

      // Never cross a paragraph or chapter boundary when pulling setup context.
      const crossesWall = priorSlice.some((_, offset) => {
        const priorMeta = meta?.[startIdx + offset];
        if (!cardMeta || !priorMeta) return false;
        if (
          cardMeta.paragraphId !== undefined &&
          priorMeta.paragraphId !== undefined &&
          cardMeta.paragraphId !== priorMeta.paragraphId
        ) {
          return true;
        }
        if (
          cardMeta.chapterIndex !== undefined &&
          priorMeta.chapterIndex !== undefined &&
          cardMeta.chapterIndex !== priorMeta.chapterIndex
        ) {
          return true;
        }
        return false;
      });
      if (crossesWall) break;

      const alreadyInDeck = priorSlice.some(
        (prior) => deckSoFar.some((c) => c.sentences.includes(prior)) || card.sentences.includes(prior)
      );
      if (alreadyInDeck) continue;

      const prepended = [...priorSlice, ...card.sentences];
      const text = prepended.join(' ');
      if (countWords(text) > Math.max(maxWords, repairMaxWords)) continue;

      const retested = readerTest(
        { sentences: prepended, sourceStart: startIdx, chapterIndex: card.chapterIndex },
        deckSoFar,
        { articleTitle }
      );
      if (retested.length === 0) {
        return {
          ...card,
          sentences: prepended,
          text,
          sourceStart: startIdx,
          passed: true,
          failReasons: [],
          repairs: [...card.repairs, 'prepend_preceding'],
        };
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
          const retested = readerTest(
            { sentences: replaced, sourceStart: card.sourceStart, chapterIndex: card.chapterIndex },
            deckSoFar,
            { articleTitle }
          );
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
  // card, that card should come first. Best effort — drop for now when unfixable.
  // (d) Drop the card.
  return null;
}

// ---------------------------------------------------------------------------
// Source-prose reconstruction (deck input)
// ---------------------------------------------------------------------------

/**
 * Reassemble flowing article prose from ordered extraction candidates.
 *
 * The extractor offers overlapping variants of the same paragraph: every
 * sentence on its own, plus a combined candidate for each adjacent pair
 * (`snippetPipeline.extractParagraphsFromMediaWikiHtml`). Those variants are
 * alternatives for the fact-selection pipeline; concatenating them all into one
 * text repeats every sentence that had a pair variant — the bug that shows up
 * as the same sentence twice on a card.
 *
 * This keeps one sentence stream in `sourceOrder` and skips any sentence an
 * earlier candidate already contributed — so single/pair variants (and
 * genuine repetition in the article) collapse to a single copy.
 */
export function reassembleProse(candidates: CandidateExtraction[], articleTitle?: string): string {
  const ordered = [...candidates].sort(
    (a, b) => (a.sourceOrder ?? 0) - (b.sourceOrder ?? 0)
  );

  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const out: string[] = [];
  const seen = new Set<string>();

  for (const cand of ordered) {
    const text = norm(cand.text || '');
    if (!text) continue;
    for (const sentence of segmentSentences(text, articleTitle)) {
      const key = norm(sentence);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(sentence);
    }
  }

  return out.join(' ');
}

/**
 * @deprecated v2 Single Pipeline: Python `riffle-pipeline` is the only deck builder.
 * Retained only for legacy unit tests/reports; do not call in app runtime.
 */
export function reassembleStructuredProse(
  candidates: CandidateExtraction[],
  articleTitle?: string
): StructuredSentence[] {
  const ordered = [...candidates].sort(
    (a, b) => (a.sourceOrder ?? 0) - (b.sourceOrder ?? 0)
  );

  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const out: StructuredSentence[] = [];
  const seen = new Set<string>();
  const paragraphKeyToId = new Map<string, number>();
  let nextParagraphId = 0;

  for (const cand of ordered) {
    const raw = norm(cand.text || '');
    if (!raw) continue;
    const sectionTitle = cand.sectionTitle?.trim() || 'Lead';
    const paraKey = `${sectionTitle}::${cand.paragraphIndex ?? 0}`;
    let paragraphId = paragraphKeyToId.get(paraKey);
    if (paragraphId === undefined) {
      paragraphId = nextParagraphId++;
      paragraphKeyToId.set(paraKey, paragraphId);
    }

    for (const sentence of segmentSentences(raw, articleTitle)) {
      const cleaned = normalizeParentheticals(norm(sentence)).replace(/\s+/g, ' ').trim();
      const key = norm(cleaned);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        text: cleaned,
        sectionTitle,
        paragraphId,
        sourceIndex: out.length,
      });
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// Deck builder
// ---------------------------------------------------------------------------

/** Core deck construction shared by flat-text and section/paragraph-aware builders. */
function finalizeDeck(
  sentences: string[],
  meta: Array<{ paragraphId?: number; chapterTitle?: string; chapterIndex?: number }> | undefined,
  title: string | null,
  opts: DeckOptions
): Deck {
  const maxWords = opts.maxWords ?? 60;
  const repairMaxWords = opts.repairMaxWords ?? 85;
  const maxSentencesPerCard = opts.maxSentencesPerCard ?? 3;
  const minCards = opts.minCards ?? 5;

  if (sentences.length === 0) {
    return { title, cards: [], published: false };
  }

  const groups = groupIntoCards(sentences, maxWords, maxSentencesPerCard, meta);
  if (groups.length === 0) return { title, cards: [], published: false };

  const deck: DeckCard[] = [];
  let lastChapterKey: string | number | null = null;

  for (const g of groups) {
    let card: DeckCard = {
      text: g.sentences.join(' '),
      sentences: [...g.sentences],
      sourceStart: g.sourceStart,
      sourceEnd: g.sourceEnd,
      ...(g.paragraphId !== undefined ? { paragraphId: g.paragraphId } : {}),
      ...(g.chapterTitle !== undefined ? { chapterTitle: g.chapterTitle } : {}),
      ...(g.chapterIndex !== undefined ? { chapterIndex: g.chapterIndex } : {}),
      passed: false,
      failReasons: [],
      repairs: [],
    };

    card.failReasons = readerTest(card, deck, { articleTitle: title ?? undefined });
    card.passed = card.failReasons.length === 0;

    if (!card.passed) {
      const repaired = repairCard(
        card,
        sentences,
        deck,
        maxWords,
        repairMaxWords,
        maxSentencesPerCard,
        meta,
        title ?? undefined
      );
      if (repaired) {
        card = repaired;
      } else {
        card.passed = false;
        card.repairs.push('drop');
        continue;
      }
    }

    card.failReasons = readerTest(card, deck, { articleTitle: title ?? undefined });
    card.passed = card.failReasons.length === 0;
    if (!card.passed) {
      card.repairs.push('drop');
      continue;
    }

    if (validateCard(card).length > 0) {
      card.passed = false;
      card.repairs.push('drop');
      continue;
    }

    const chapterKey = card.chapterIndex ?? card.chapterTitle ?? null;
    if (card.chapterTitle && chapterKey !== null && chapterKey !== lastChapterKey) {
      card.isChapterStart = true;
      lastChapterKey = chapterKey;
    } else if (chapterKey !== null) {
      lastChapterKey = chapterKey;
    }

    deck.push(card);
  }

  const passing = deck.filter((c) => c.passed);
  return {
    title,
    cards: deck,
    published: passing.length >= minCards,
  };
}

/**
 * @deprecated v2 Single Pipeline: Python `riffle-pipeline` is the only deck builder.
 * Retained only for legacy unit tests/reports; do not call in app runtime.
 */
export function buildDeckFromStructured(
  structured: StructuredSentence[],
  articleTitle?: string,
  opts: DeckOptions = {}
): Deck {
  const title = articleTitle ?? opts.articleTitle ?? null;
  const sentences: string[] = [];
  const meta: Array<{ paragraphId: number; chapterTitle?: string; chapterIndex: number }> = [];
  const sectionToIndex = new Map<string, number>();
  let nextChapterIndex = 0;

  for (const item of structured) {
    const text = normalizeParentheticals(cleanForChunking(item.text))
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    const rawSection = item.sectionTitle?.trim() || 'Lead';
    let chapterIndex = sectionToIndex.get(rawSection);
    if (chapterIndex === undefined) {
      chapterIndex = nextChapterIndex++;
      sectionToIndex.set(rawSection, chapterIndex);
    }
    const chapterTitle = cleanChapterTitle(rawSection, title);
    sentences.push(text);
    meta.push({
      paragraphId: item.paragraphId,
      chapterTitle,
      chapterIndex,
    });
  }

  return finalizeDeck(sentences, meta, title, opts);
}

/**
 * Builds a flowing deck from an article's full text. Preserves paragraph
 * breaks when blank lines are present so separate sub-stories stay separated.
 *
 * @param articleText the article body (HTML already stripped by the caller).
 * @param articleTitle the article title (protects the subject's name in the segmenter).
 * @param opts tuning (maxWords, repairMaxWords, maxSentencesPerCard, minCards).
 */
export function buildDeck(
  articleText: string,
  articleTitle?: string,
  opts: DeckOptions = {}
): Deck {
  const title = articleTitle ?? opts.articleTitle ?? null;
  const rawParagraphs = articleText
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  if (rawParagraphs.length > 1) {
    const structured: StructuredSentence[] = [];
    rawParagraphs.forEach((para, paragraphId) => {
      const cleanedPara = cleanForChunking(para);
      for (const s of segmentSentences(cleanedPara, title ?? undefined)) {
        const text = normalizeParentheticals(s).replace(/\s+/g, ' ').trim();
        if (!text) continue;
        structured.push({ text, paragraphId, sourceIndex: structured.length });
      }
    });
    return finalizeDeck(
      structured.map((s) => s.text),
      structured.map((s) => ({ paragraphId: s.paragraphId })),
      title,
      opts
    );
  }

  const sentences = segmentSentences(
    cleanForChunking(articleText),
    title ?? undefined
  )
    .map(normalizeParentheticals)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0);

  return finalizeDeck(sentences, undefined, title, opts);
}
