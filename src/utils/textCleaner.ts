/**
 * Utility for sanitizing encyclopedia and archive text, stripping Wikipedia citation numbers
 * (e.g., [1], [3, 4], [note 1]) and editorial cleanup tags (e.g., [better source needed], [citation needed]).
 */

import { cleanSnippetText } from './snippetPipeline';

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

export function stripCitations(raw: string): string {
  return cleanSnippetText(raw);
}

/**
 * Truncates source text at a sentence boundary so excerpts are always
 * complete, unaltered sentences. Never rewords or cuts mid-sentence:
 * if no full sentence fits the limit, the first sentence is returned whole.
 * Appends "…" only when text was actually dropped.
 */
export function verbatimExcerpt(raw: string, limit = 120): string {
  const text = stripCitations(raw);
  if (!text) return '';
  if (text.length <= limit) return text;
  const sentences = text.split(/(?<=[.?!])\s+/);
  let out = '';
  for (const s of sentences) {
    if ((out ? out.length + 1 + s.length : s.length) <= limit) {
      out = out ? `${out} ${s}` : s;
    } else {
      break;
    }
  }
  if (!out) out = sentences[0]; // first sentence alone exceeds the limit — keep it whole
  return out + '…';
}

const GENERIC_SECTION_TITLES = new Set([
  'career',
  'characteristics',
  'history',
  'early history',
  'overview',
  'description',
  'background',
  'biography',
  'early life',
  'personal life',
  'works',
  'reception',
  'legacy',
  'etymology',
  'origin',
  'origins',
  'summary',
  'details',
  'general',
  'life',
  'formation',
  'discovery',
  'findings',
  'features',
  'classification',
  'taxonomy',
  'behavior',
  'structure',
  'distribution',
  'development',
  'folklore, legends, and mythology',
  'folklore',
  'mythology',
  'legends',
  'anomalies',
  'historical mysteries',
]);

/**
 * Returns a high-impact, authentic headline hook.
 * Replaces generic single-word section titles (e.g., "Career", "Characteristics", "History")
 * with the actual topic title.
 */
export function sanitizeHeadlineHook(hookTitle: string | undefined, topicTitle: string): string {
  if (!hookTitle) return topicTitle;
  const clean = stripCitations(hookTitle).trim();
  const lower = clean.toLowerCase();

  // If hook is generic or too brief, return the canonical topic title
  if (GENERIC_SECTION_TITLES.has(lower) || lower.length < 5) {
    return topicTitle;
  }

  // If hook begins with a generic section word, prefix with topic title
  if (/^(history|career|overview|description|background|characteristics|early life|biography)/i.test(lower)) {
    return `${topicTitle}: ${clean}`;
  }

  return clean;
}

/**
 * Deprecated legacy pronoun substitution (Decision 5): never guesses or substitutes
 * unverified subject referents. Use `resolveOpenerConservatively` from
 * `src/utils/snippetPipeline.ts` instead.
 */
export function resolveLeadingPronouns(rawText: string, _subjectTitle: string): string {
  return cleanSnippetText(rawText);
}
