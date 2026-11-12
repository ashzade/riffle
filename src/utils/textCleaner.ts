/**
 * Utility for sanitizing encyclopedia and archive text, stripping Wikipedia citation numbers
 * (e.g., [1], [3, 4], [note 1]) and editorial cleanup tags (e.g., [better source needed], [citation needed]).
 */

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
  if (!raw) return '';
  return raw
    // Decode common entity brackets if encoded
    .replace(/&#91;/gi, '[')
    .replace(/&#93;/gi, ']')
    // Strip numeric citations like [1], [3], [1, 2], [1-3], [12, 14, 15]
    .replace(/\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]/g, '')
    // Strip single letter footnotes like [a], [b], [c]
    .replace(/\[\s*[a-z]\s*\]/gi, '')
    // Strip Wikipedia editorial tags like [better source needed], [citation needed], [clarification needed], etc.
    .replace(/\[\s*(?:better source needed|citation needed|page needed|clarification needed|verification needed|original research\?|dead link|when\?|who\?|by whom\?|note\s*\d+|nb\s*\d+|dubious|disputed|self-published source|further explanation needed)[^\]]*\]/gi, '')
    // Strip any bracket containing "needed", "citation", "source", "reference", or "clarification"
    .replace(/\[\s*[^\]]*(?:needed|citation|source|reference|clarification|when\?|who\?)[^\]]*\]/gi, '')
    // Strip edit links like [edit]
    .replace(/\[\s*edit(?:\s*\|\s*edit source)?\s*\]/gi, '')
    // Strip leading colon page citations like ": 183 " or "^: 5 "
    .replace(/^\s*\^?:\s*\d+\s*/g, '')
    .replace(/\bdoi:\s*10\.[^\s]+/gi, '')
    .replace(/\bisbn\s*[\d-]{10,}/gi, '')
    // Clean up spaces before punctuation caused by removed brackets (e.g. "Earth [3] ." -> "Earth.")
    .replace(/\s+([,.;:?!])/g, '$1')
    // Collapse multi-spaces
    .replace(/\s{2,}/g, ' ')
    .trim();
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
 * Resolves orphan leading pronouns (e.g., "He was", "She was", "His early...") to the topic subject
 * so cards remain self-contained, grammatically clear, and logical in any card sequence.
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
