/**
 * Full-article chapter extraction (docs/v2/phase_2 task 2).
 *
 * After the initial deck (hook + 5–8 narrative-ordered fact cards) is built,
 * the REMAINING vetted H2/H3 sections of the article are packaged into
 * ordered topicChapters rows so "Dive deeper" (Phase 4) can load the rest
 * of the story sequentially in the same card format.
 *
 * Pure function over CandidateExtractions — unit-testable without network.
 */

import {
  CandidateExtraction,
  evaluateStructuralGate,
  resolveOpenerConservatively,
  splitSentencesSafe,
  cleanSnippetText,
} from '../src/utils/snippetPipeline.js';

export interface BuiltChapter {
  /** 0-based index — chapter 0 is the first section after the initial deck. */
  chapterIndex: number;
  sectionTitle: string;
  /** Prose passages (2–3 sentences, ≤ 260 chars) in section order. */
  passages: string[];
}

export interface BuildChaptersOptions {
  /** Cap on chapters per topic (storage bound). */
  maxChapters?: number;
  /** Cap on passages per chapter (read-unit bound). */
  maxPassagesPerChapter?: number;
  /** Sections with fewer passages are skipped (too thin to be a chapter). */
  minPassagesPerChapter?: number;
  articleTitle?: string;
}

const DEFAULTS = {
  maxChapters: 40,
  maxPassagesPerChapter: 12,
  minPassagesPerChapter: 2,
};

function fingerprint(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80);
}

/**
 * Normalizes a topic id coming from API routes (`topic_<cardId>` vs `<cardId>`)
 * so both canonical archive ids and client-prefixed ids resolve reliably.
 */
export function resolveArchiveTopicId(
  rawId: string,
  hasEntry: (id: string) => boolean
): string {
  const trimmed = (rawId || '').trim();
  if (!trimmed) return '';
  if (hasEntry(trimmed)) return trimmed;
  if (trimmed.startsWith('topic_')) {
    const stripped = trimmed.slice('topic_'.length);
    if (stripped && hasEntry(stripped)) return stripped;
    return stripped || trimmed;
  }
  return trimmed;
}

/**
 * Merges a section's remaining sentences into natural reading passages:
 * 2–3 sentences each, ≤ maxChars total. One sentence may stand alone only
 * when it is long enough to read as a unit.
 */
function packPassages(sentences: string[], maxChars = 260): string[] {
  const passages: string[] = [];
  let buf: string[] = [];
  let bufLen = 0;

  const flush = () => {
    if (buf.length > 0) {
      passages.push(buf.join(' '));
      buf = [];
      bufLen = 0;
    }
  };

  for (const s of sentences) {
    const fullSentence = s.length >= 120;
    // Allow a single long sentence as its own passage; otherwise group 2–3.
    if (buf.length === 0 && fullSentence && s.length <= maxChars) {
      passages.push(s);
      continue;
    }
    const nextLen = bufLen + (buf.length > 0 ? 1 : 0) + s.length;
    if (buf.length >= 3 || nextLen > maxChars) flush();
    if (buf.length === 0 && fullSentence && s.length <= maxChars) {
      passages.push(s);
      continue;
    }
    bufLen = buf.length === 0 ? s.length : bufLen + 1 + s.length;
    buf.push(s);
  }
  flush();

  return passages;
}

/**
 * Builds the ordered chapter list from the article's candidates.
 *
 * - Re-runs the same conservative opener + structural gate the deck used, so
 *   chapter passages are vetted prose (no dangling pronouns, no metadata).
 * - Excludes every candidate whose text was already used in the initial deck.
 * - Groups the rest by section in first-appearance (document) order; the
 *   Lead section is skipped (the hook covers it).
 */
export function buildArticleChapters(
  candidates: CandidateExtraction[],
  deckTexts: string[],
  opts: BuildChaptersOptions = {}
): BuiltChapter[] {
  const maxChapters = opts.maxChapters ?? DEFAULTS.maxChapters;
  const maxPassages = opts.maxPassagesPerChapter ?? DEFAULTS.maxPassagesPerChapter;
  const minPassages = opts.minPassagesPerChapter ?? DEFAULTS.minPassagesPerChapter;
  const articleTitle = opts.articleTitle;

  const usedFps = new Set<string>();
  for (const dt of deckTexts) {
    const fullFp = fingerprint(dt);
    if (fullFp) usedFps.add(fullFp);
    for (const part of splitSentencesSafe(dt, articleTitle)) {
      const pFp = fingerprint(part);
      if (pFp) usedFps.add(pFp);
    }
  }

  // Group vetted sentences by section, preserving document order.
  const sections = new Map<string, string[]>();
  const seenFp = new Set<string>();

  for (const cand of [...candidates].sort((a, b) => (a.sourceOrder ?? 0) - (b.sourceOrder ?? 0))) {
    if ((cand.sectionTitle || 'Lead').trim() === 'Lead') continue; // hook covers the lead
    const opener = resolveOpenerConservatively(cand.text, cand.priorSentence);
    if (!opener.resolved) continue;
    const gate = evaluateStructuralGate(opener.resolved, articleTitle);
    if (!gate.passed) continue;

    const fp = fingerprint(gate.text);
    if (!fp || seenFp.has(fp) || usedFps.has(fp)) continue;

    const parts = splitSentencesSafe(gate.text, articleTitle)
      .map((s) => fingerprint(s))
      .filter(Boolean);
    if (parts.some((p) => seenFp.has(p) || usedFps.has(p))) continue;

    seenFp.add(fp);
    for (const p of parts) seenFp.add(p);

    const list = sections.get(cand.sectionTitle) || [];
    list.push(gate.text);
    sections.set(cand.sectionTitle, list);
  }

  const chapters: BuiltChapter[] = [];
  let index = 0;
  for (const [sectionTitle, sentences] of sections) {
    if (chapters.length >= maxChapters) break;
    const passages = packPassages(sentences).slice(0, maxPassages);
    if (passages.length < minPassages) continue; // too thin — keep the story unbroken
    chapters.push({ chapterIndex: index++, sectionTitle, passages });
  }
  return chapters;
}

/**
 * Convenience: deduped list of the deck fact texts (RiffleFact-like), for the
 * exclusion set in buildArticleChapters.
 */
export function deckTextsFromFacts(facts: Array<{ text?: string }>): string[] {
  return facts
    .map((f) => cleanSnippetText(f.text || ''))
    .filter((t) => t.length > 0);
}

/**
 * Splits a passage group by sentence boundaries when callers pass full
 * section text instead of pre-split sentences (kept for API symmetry with
 * the sentence-pipeline helpers).
 */
export function sentencesFromSectionText(text: string, articleTitle?: string): string[] {
  return splitSentencesSafe(text, articleTitle)
    .map((s) => cleanSnippetText(s))
    .filter(Boolean);
}
