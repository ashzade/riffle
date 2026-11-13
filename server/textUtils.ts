/**
 * Shared server-side text sanitization & sentence utilities.
 *
 * Extracted from `contentPool.ts` so the pre-narrated source harvest
 * (`preNarrated.ts`, docs/pre-narrated-sources-plan.md) can reuse the exact
 * same cleaning rules as the Wikipedia pipeline. `contentPool.ts` re-exports
 * these to preserve its public surface.
 */

import { RiffleCard, RiffleFact } from './types.js';
import { splitIntoTargetBoundCards } from '../src/utils/sentenceChunk.js';

/**
 * Standardized deck size (docs/riffle-improvements.md §3): 5–10 fact
 * cards per topic. The 10 is a hard cap enforced in `standardizeFacts`;
 * the 5 is a hard floor enforced at every card build site (harvest
 * top-up + rejection, `cleanCard`, pre-narrated builder, feed/share gates)
 * — a topic that cannot reach 5 facts is never published.
 */
export const MIN_FACTS = 5;
export const MAX_FACTS = 10;

/**
 * True when a card meets the 5-fact floor (docs/riffle-improvements.md §3).
 * Used by the feed and share gates so a sub-5 topic can never be served,
 * regardless of how it entered the pool.
 */
export function meetsMinFacts(card: { facts?: RiffleFact[] }): boolean {
  return (card.facts?.length ?? 0) >= MIN_FACTS;
}

/**
 * Standardizes a card's fact list to the 5–10 card structure
 * (docs/riffle-improvements.md §3):
 *  - facts longer than the 160–220 char target are split at sentence
 *    boundaries into multiple facts (one idea per card) using the exact same
 *    chunker the client applies, so the deck the client builds can never grow
 *    beyond the declared total,
 *  - duplicates (content fingerprint) and hook-overlapping facts are dropped,
 *  - the list is trimmed to MAX_FACTS (hard cap),
 *  - `declaredCardCount` is (re)computed from the actual list: hook + facts +
 *    takeaways, so the declared total always matches the real card list.
 *
 * Note: this function can only shrink or split the fact list — it cannot
 * create content — so the MIN_FACTS floor is enforced by the callers (top-up
 * + rejection), not here.
 *
 * Idempotent: facts already within the target bounds pass through unchanged
 * (a trailing period may be normalized).
 */
export function standardizeFacts(card: RiffleCard): RiffleCard {
  const hookText = card.hookSection?.rawText || '';

  const expanded: RiffleFact[] = [];
  for (const fact of card.facts || []) {
    const chunks = splitIntoTargetBoundCards(fact.text, 160, 220);
    chunks.forEach((chunk, i) => {
      expanded.push({
        ...fact,
        id: i === 0 ? fact.id : `${fact.id}_part_${i + 1}`,
        text: chunk,
        // Only the first part keeps the fact's media; continuation parts are
        // text-dominant pacing cards (mirrors the client's modularization).
        mediaUrl: i === 0 ? fact.mediaUrl : undefined,
        mediaType: i === 0 ? fact.mediaType : 'text_dominant',
        videoUrl: i === 0 ? fact.videoUrl : undefined,
        videoThumbnailUrl: i === 0 ? fact.videoThumbnailUrl : undefined,
        youtubeVideoId: i === 0 ? fact.youtubeVideoId : undefined,
      });
    });
  }

  const seenFingerprints = new Set<string>();
  const facts = expanded
    .filter((f) => f.text.length > 30)
    .filter((f) => {
      const fingerprint = normalizeContentFingerprint(f.text).slice(0, 80);
      if (!fingerprint || seenFingerprints.has(fingerprint)) return false;
      seenFingerprints.add(fingerprint);
      if (hookText && hasOverviewOverlap(f.text, hookText)) return false;
      return true;
    })
    .slice(0, MAX_FACTS);

  return {
    ...card,
    facts,
    declaredCardCount: 1 + facts.length + 1, // hook + facts + takeaways
  };
}

/**
 * Normalizes a topic title, slug, or search term into a canonical alphanumeric key
 * for strict deduplication across feeds, seeds, and recommendation endpoints.
 * Strips leading articles ("the", "a", "an") and all non-alphanumeric characters.
 */
export function normalizeTopicKey(raw: string): string {
  if (!raw) return '';
  return raw
    .toLowerCase()
    .trim()
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Strict regex-based sanitization pipeline:
 * 1. Strip Citations: /\[\d+\]|\[citation needed\]/gi
 * 2. Interface Removal: editing handles, HTML tags, coordinates, table artifacts
 */
export function sanitizeText(raw: string): string {
  if (!raw) return '';
  let text = raw;

  // 1. Decode numeric & common named HTML entities
  text = text
    .replace(/&#91;/gi, '[')
    .replace(/&#93;/gi, ']')
    .replace(/&#160;|&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        const code = Number(dec);
        return code >= 32 ? String.fromCharCode(code) : '';
      } catch {
        return '';
      }
    });

  // 2. Strip <style> and <script> tag blocks
  text = text
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/\.mw-parser-output\b[^{]*\{[^}]*\}/gi, '');

  // 2b. Strip non-prose HTML structures: section headings, image figures
  // (with their captions), and hatnotes ("For other uses, see ...").
  // These are MediaWiki interface artifacts, not article text.
  text = text
    .replace(/<h[2-6]\b[^>]*>[\s\S]*?<\/h[2-6]>/gi, ' ')
    .replace(/<div\s[^>]*mw-heading[^>]*>[\s\S]*?<\/div>/gi, ' ')
    .replace(/<figure\b[^>]*>[\s\S]*?<\/figure>/gi, ' ')
    .replace(/<div\s[^>]*hatnote[^>]*>[\s\S]*?<\/div>/gi, ' ')
    .replace(/<div\s[^>]*mw-hatnote[^>]*>[\s\S]*?<\/div>/gi, ' ');

  // 3. Strip Wikipedia citation errors and help links
  text = text
    .replace(/\^?\s*Cite error:[^.!?\n]*([.!?\n]|$)/gi, '')
    .replace(/The named reference:[^\s]+ was invoked but never defined[^\n.]*\.?/gi, '')
    .replace(/\(see the help page \)\.?/gi, '')
    // Template link sentences are navigation, not prose.
    .replace(/\bMain articles?:\s*[^.]*\./gi, ' ')
    .replace(/\bMain topics?:\s*[^.]*\./gi, ' ')
    .replace(/\bFor other uses?,\s*see\s*[^.]*\./gi, ' ')
    .replace(/\bThis article is about\s*[^.]*\./gi, ' ');

  // 4. Strip bracket citations, numbers, and editorial cleanup tags
  text = text
    .replace(/\[\s*edit(?:\s*\|\s*edit source)?\s*\]/gi, '')
    .replace(/\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(/\[\s*[a-z]\s*\]/gi, '')
    .replace(/\[\s*(?:better source needed|citation needed|page needed|clarification needed|verification needed|original research\?|dead link|when\?|who\?|by whom\?|note\s*\d+|nb\s*\d+|dubious|disputed|self-published source|further explanation needed)[^\]]*\]/gi, '')
    .replace(/\[\s*[^\]]*(?:needed|citation|source|reference|clarification|when\?|who\?)[^\]]*\]/gi, '');

  // 5. Strip MediaWiki skin styles, stubs, and navigation tags
  text = text
    .replace(/@media[^{]*\{[^}]*\}/gi, ' ')
    .replace(/\b(?:body|html)\.skin-[^\s]+/gi, '')
    .replace(/\b(?:skin-theme-clientpref|skin-vector)[^\s]*/gi, '')
    .replace(/\bThis article about [^.]* is a stub[.]?/gi, '')
    .replace(/\bYou can help Wikipedia by adding missing information[.]?/gi, '')
    .replace(/\bv\s+t\s+e\b/gi, ' ');

  // 6. Strip remaining HTML tags
  text = text.replace(/<[^>]*>/g, ' ');

  // 7. Strip coordinate strings, leading colon page citations, and DOIs
  text = text.replace(/Coordinates:\s*[\d.°NSEW\s,;-]+/gi, '');
  text = text.replace(/^\s*\^?:\s*\d+\s*/g, '');
  text = text.replace(/\bdoi:\s*10\.[^\s]+/gi, '');
  text = text.replace(/\bisbn\s*[\d-]{10,}/gi, '');

  // 8. Fix punctuation spacing like "word , another" -> "word, another"
  text = text.replace(/\s+([,.:;?!])/g, '$1');

  // 8b. Normalize Unicode spaces (no-break etc.) that \s does not match
  text = text.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');

  // 9. Collapse whitespace and trim
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Splits text into sentences on terminal punctuation, protecting dot
 * abbreviations ("Jr.", "U.S.", "e.g.") so names like "Frank Abagnale Jr."
 * are never severed from the rest of their sentence.
 */
export function splitProtectedSentences(text: string): string[] {
  const protectedText = (text || '')
    .replace(/\b(Jr\.|Sr\.|Dr\.|St\.|vs\.|etc\.|e\.g\.|i\.e\.|U\.S\.|Mr\.|Mrs\.|Ms\.|Prof\.|Gen\.|Col\.|Capt\.|No\.)\s/g, (m) => m.replace(/\./g, '§DOT§') + ' ')
    .replace(/([A-Z])\.(?:\s+([A-Z])\.)+/g, (m) => m.replace(/\./g, '§DOT§'));
  // Split on terminal punctuation, allowing closing quotes/brackets between
  // the punctuation and the following whitespace ("…children." The next…").
  // The capturing group keeps each boundary attached to the sentence that
  // ends with it. Decimals ("3.5") never match — no whitespace follows.
  const raw = protectedText.split(/([.!?]+["'’”)\]]*\s+)/);
  const parts: string[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    const segment = (raw[i] ?? '') + (raw[i + 1] ?? '');
    const s = segment.replace(/§DOT§/g, '.').replace(/\s+/g, ' ').trim();
    if (s) parts.push(s);
  }
  return parts;
}

export function normalizeContentFingerprint(text: string): string {
  return sanitizeText(text).toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function hasOverviewOverlap(candidate: string, overview: string): boolean {
  const normalizedCandidate = normalizeContentFingerprint(candidate);
  const normalizedOverview = normalizeContentFingerprint(overview);

  if (!normalizedCandidate || !normalizedOverview) return false;
  if (normalizedCandidate === normalizedOverview) return true;

  const minComparableLength = 40;
  if (normalizedCandidate.length < minComparableLength || normalizedOverview.length < minComparableLength) {
    return normalizedCandidate === normalizedOverview;
  }

  return normalizedOverview.includes(normalizedCandidate) || normalizedCandidate.includes(normalizedOverview);
}

/**
 * Resolves orphan leading pronouns (e.g., "He was", "She was", "His early...") to the topic subject
 * so cards remain self-contained and grammatically clear in any swiping sequence.
 */
export function resolveLeadingPronouns(rawText: string, subjectTitle: string): string {
  if (!rawText || !subjectTitle) return rawText;
  const cleanSubject = subjectTitle.replace(/\s*\([^)]*\)/g, '').trim();
  if (!cleanSubject) return rawText;

  let text = rawText.trim();
  if (/^he\s+was\b/i.test(text)) {
    return text.replace(/^he\s+was\b/i, `${cleanSubject} was`);
  }
  if (/^she\s+was\b/i.test(text)) {
    return text.replace(/^she\s+was\b/i, `${cleanSubject} was`);
  }
  if (/^he\s+/i.test(text) && !/^here\b/i.test(text)) {
    return text.replace(/^he\s+/i, `${cleanSubject} `);
  }
  if (/^she\s+/i.test(text)) {
    return text.replace(/^she\s+/i, `${cleanSubject} `);
  }
  if (/^his\s+/i.test(text) && !/^history\b/i.test(text)) {
    return text.replace(/^his\s+/i, `${cleanSubject}'s `);
  }
  if (/^her\s+/i.test(text)) {
    return text.replace(/^her\s+/i, `${cleanSubject}'s `);
  }
  if (/^it\s+was\b/i.test(text)) {
    return text.replace(/^it\s+was\b/i, `${cleanSubject} was`);
  }
  if (/^it\s+is\b/i.test(text)) {
    return text.replace(/^it\s+is\b/i, `${cleanSubject} is`);
  }
  return text;
}

/**
 * When `hookText` is a truncated prefix of `sentence` (because `boundHookText`
 * split a long opening sentence at a clause boundary), returns the remaining
 * clause formatted as a standalone sentence. Returns null if `sentence` does
 * not extend beyond `hookText`.
 */
export function extractHookRemainder(sentence: string, hookText: string): string | null {
  const cleanSentence = sanitizeText(sentence);
  const hookBase = sanitizeText(hookText).replace(/[.!?]+$/, '').trim();
  if (!cleanSentence || !hookBase) return null;
  if (cleanSentence.length <= hookBase.length + 35) return null;
  if (!cleanSentence.toLowerCase().startsWith(hookBase.toLowerCase())) return null;

  let rest = cleanSentence
    .slice(hookBase.length)
    .replace(/^[,;:\s—–-]+/, '')
    .trim();
  if (!rest) return null;
  if (/^which\b/i.test(rest)) {
    rest = rest.replace(/^which\b/i, 'This');
  } else {
    rest = rest.replace(/^(?:and|or|but)\s+/i, '').trim();
  }
  if (rest.length < 30) return null;

  const capitalized = rest.charAt(0).toUpperCase() + rest.slice(1);
  return /[.!?]["')\]]*$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

