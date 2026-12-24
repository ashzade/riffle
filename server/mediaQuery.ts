/**
 * Topic title normalization and the per-source query ladder
 * (docs/media-improvements.md Phase 2.1).
 *
 * `normalizeTopic(title)` splits a raw Wikipedia title into:
 *   - `clean`          — the topic name without its parenthetical
 *   - `disambiguator`  — the parenthetical content ("(crater)", "1969 album")
 *   - `tokens`         — lowercase, stopword-free, diacritic-stripped tokens
 *   - `aliases`        — Wikipedia redirect targets for the exact title
 *
 * The query ladder per source is: (1) clean, (2) clean + disambiguator,
 * (3) top alias, (4) parent topic. Callers stop at the first rung that yields
 * an accepted candidate and cap the number of rungs per source to bound
 * latency and quota (see `buildQueryLadder`).
 */

import { WIKIMEDIA_USER_AGENT } from './wikimediaShared.js';

const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'for', 'and', 'or', 'to', 'by', 'with', 'at',
  'from', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'as', 'but', 'not',
  'no', 'his', 'her', 'its', 'their', 'this', 'that', 'these', 'those', 'via',
]);

/** Strip diacritics (é -> e) so "café" matches "cafe" in filenames/titles. */
function stripDiacritics(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Naive plural handling: treat a trailing "s" as equivalent when comparing. */
export function singularize(token: string): string {
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) {
    return token.slice(0, -1);
  }
  return token;
}

export function tokenizeTopic(text: string): string[] {
  return Array.from(
    new Set(
      stripDiacritics((text || '').toLowerCase())
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 2 && !STOPWORDS.has(w))
    )
  );
}

export interface NormalizedTopic {
  clean: string;
  disambiguator?: string;
  tokens: string[];
  aliases: string[];
}

/**
 * Normalizes a raw title into its query components.
 * "The Antikythera Mechanism (ancient Greek device)" ->
 *   clean: "Antikythera Mechanism", disambiguator: "ancient Greek device"
 */
export function normalizeTopic(title: string): NormalizedTopic {
  const raw = (title || '')
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/^(Category:|List of)\s*/i, '')
    .trim();

  let clean = raw;
  let disambiguator: string | undefined;
  const paren = raw.match(/\s*\(([^)]+)\)\s*$/);
  if (paren) {
    clean = raw.slice(0, paren.index).trim();
    disambiguator = paren[1].trim() || undefined;
  }
  clean = stripDiacritics(clean).trim() || stripDiacritics(raw).trim();

  return {
    clean,
    disambiguator: disambiguator ? stripDiacritics(disambiguator) : undefined,
    tokens: tokenizeTopic(clean),
    aliases: [],
  };
}

/**
 * Wikipedia redirect lookup (`prop=redirects`) — the alias source for the
 * query ladder. Cached on disk (redirects change rarely); failures return [].
 */
const redirectCache = new Map<string, { at: number; aliases: string[] }>();
const REDIRECT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function fetchWikipediaAliases(title: string, signal?: AbortSignal): Promise<string[]> {
  const key = title.trim();
  const cached = redirectCache.get(key);
  if (cached && Date.now() - cached.at < REDIRECT_CACHE_TTL_MS) return cached.aliases;

  try {
    const url =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(key)}` +
      `&redirects=1&prop=redirects&format=json&formatversion=2`;
    const res = await fetch(url, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT }, signal });
    if (!res.ok) return [];
    const data = await res.json();
    const page = data?.query?.pages?.[0];
    const aliases: string[] = (page?.redirects || []).map((r: any) => String(r.title || ''))
      .filter((t: string) => t && t !== key && !t.startsWith('Category:'));
    if (redirectCache.size > 2000) redirectCache.clear();
    redirectCache.set(key, { at: Date.now(), aliases });
    return aliases;
  } catch {
    return [];
  }
}

/**
 * Builds the per-source query ladder (Phase 2.1):
 *   rung 1: clean name
 *   rung 2: clean + disambiguator (only when the disambiguator adds tokens)
 *   rung 3: top alias (if one was resolved)
 *   rung 4: parent topic (if provided — first Wikipedia category / Wikidata
 *           `instance of` / `part of` label)
 *
 * Duplicate rungs are dropped; `maxRungs` bounds latency/quota per source.
 */
export interface QueryLadderRung {
  query: string;
  rung: number;
  reason: string;
}

export function effectiveSearchQuery(topic: { clean: string; disambiguator?: string }): string {
  const clean = (topic.clean || '').trim();
  const disamb = (topic.disambiguator || '').trim();
  if (!disamb) return clean;
  return tokenizeTopic(disamb).length > 0 ? `${clean} ${disamb}`.trim() : clean;
}

/**
 * True when a topic either has no meaningful (non-stopword) disambiguator
 * tokens or the candidate text matched at least one of them. An empty
 * tokenized disambiguator (e.g. "(the)") never rejects.
 */
export function passesDisambiguatorGate(
  disambiguatorTokens: string[],
  matchedDisamb: number
): boolean {
  return disambiguatorTokens.length === 0 || matchedDisamb > 0;
}

/** Normalize text for contiguous phrase checks (strip diacritics, punctuation -> single space). */
function normalizeForPhrase(text: string): string {
  return stripDiacritics((text || '').toLowerCase())
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Stricter disambiguator gate for non-trusted videos:
 *   - Stopword-only / empty disambiguators pass (never mass-reject).
 *   - 1-token disambiguators require that token (or its singular form).
 *   - 2-token disambiguators with no dropped glue words (e.g. "Doctor Who")
 *     require the exact contiguous normalized phrase so partial hits like
 *     "Doctor's Stabbing" cannot collide with "Doctor Who"; 2-token
 *     disambiguators with dropped words (e.g. "British TV series") require
 *     all meaningful tokens.
 *   - 3-token disambiguators require all tokens; 4+ require >= 75%.
 */
export function passesVideoDisambiguatorGate(
  disambiguator: string | undefined,
  candidateText: string
): boolean {
  if (!disambiguator) return true;
  const disambTokens = tokenizeTopic(disambiguator);
  if (disambTokens.length === 0) return true;
  const { matchedDisamb } = nameCoverage(candidateText, [], disambTokens);
  if (disambTokens.length === 1) return matchedDisamb >= 1;
  if (disambTokens.length === 2) {
    const normDisamb = normalizeForPhrase(disambiguator);
    if (normDisamb === disambTokens.join(' ')) {
      const normText = ` ${normalizeForPhrase(candidateText)} `;
      return normDisamb.length > 0 && normText.includes(` ${normDisamb} `);
    }
    return matchedDisamb >= 2;
  }
  const required =
    disambTokens.length <= 3 ? disambTokens.length : Math.ceil(disambTokens.length * 0.75);
  return matchedDisamb >= required;
}

export function buildQueryLadder(
  topic: NormalizedTopic,
  opts: { alias?: string; parent?: string; maxRungs?: number } = {}
): string[] {
  const rungs: string[] = [];
  const push = (q?: string | null) => {
    const s = (q || '').trim();
    if (s && !rungs.includes(s)) rungs.push(s);
  };
  const hasMeaningfulDisamb = Boolean(topic.disambiguator && tokenizeTopic(topic.disambiguator).length > 0);
  if (hasMeaningfulDisamb) {
    // Disambiguated titles ("The Chase (Doctor Who)") must search WITH their
    // disambiguator first so ambiguous rung-0 hits never short-circuit the ladder.
    push(`${topic.clean} ${topic.disambiguator}`);
    push(topic.clean);
  } else {
    push(topic.clean);
    if (topic.disambiguator) push(`${topic.clean} ${topic.disambiguator}`);
  }
  push(opts.alias);
  push(opts.parent);
  const max = Math.max(1, opts.maxRungs ?? 3);
  return rungs.slice(0, max);
}

/**
 * Name-coverage gate input (Phase 2.1): the disambiguator is a BONUS, not a
 * requirement. A candidate matches if it covers enough of the `clean` tokens;
 * extra coverage of disambiguator tokens adds a small bonus.
 */
export function nameCoverage(
  candidateText: string,
  cleanTokens: string[],
  disambiguatorTokens: string[] = []
): { coverage: number; bonus: number; matchedDisamb: number } {
  const cands = new Set(tokenizeTopic(candidateText));
  const matched = cleanTokens.filter((t) => cands.has(t) || cands.has(singularize(t)));
  const coverage = cleanTokens.length === 0 ? 1 : matched.length / cleanTokens.length;
  const bonusMatched = disambiguatorTokens.filter((t) => cands.has(t) || cands.has(singularize(t)));
  const bonus = disambiguatorTokens.length > 0 ? 0.1 * (bonusMatched.length / disambiguatorTokens.length) : 0;
  // R5b (media-video-policy.md §3B): the raw count backs the Commons adapter's
  // hard disambiguator gate. Same concept as computeTokenOverlapCoverage's
  // matchedDisamb — reconciling the two is a follow-up, not this story.
  return { coverage, bonus, matchedDisamb: bonusMatched.length };
}

/**
 * Coverage of a normalized topic's tokens in candidate text (mediaSources
 * shim, docs/v2/phase_7): `matchedClean`/`matchedDisamb` are the raw counts
 * the sourcing reject rules compare against zero, `coverage` the ratio the
 * ranker consumes.
 */
export function computeTokenOverlapCoverage(
  topic: NormalizedTopic,
  candidateText: string
): { coverage: number; matchedClean: number; matchedDisamb: number } {
  const cands = new Set(tokenizeTopic(candidateText));
  const cleanTokens = topic.tokens.length > 0 ? topic.tokens : tokenizeTopic(topic.clean);
  const cleanMatched = cleanTokens.filter((t) => cands.has(t) || cands.has(singularize(t)));
  const disambTokens = topic.disambiguator ? tokenizeTopic(topic.disambiguator) : [];
  const disambMatched = disambTokens.filter((t) => cands.has(t) || cands.has(singularize(t)));
  const coverage = cleanTokens.length === 0 ? 1 : cleanMatched.length / cleanTokens.length;
  return { coverage, matchedClean: cleanMatched.length, matchedDisamb: disambMatched.length };
}
