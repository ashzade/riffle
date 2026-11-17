/**
 * Cheap, config-driven content filters (docs/content_sourcing_prd.md §6).
 *
 * All filters are pure functions over the verbatim passage + config so they
 * are unit-testable without network access. Blocklists use word stems:
 * "torture" matches "torture"/"tortured"/"torturing" but never "tortoise"
 * (word-boundary + optional word tail). Multi-word phrases ("war crime") are
 * matched as whole phrases.
 */

import { SourcingConfig } from './config.js';

/** Count words the way the PRD defines the 40–70 window. */
export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function isLengthOk(text: string, cfg: SourcingConfig): boolean {
  const n = countWords(text);
  return n >= cfg.minWords && n <= cfg.maxWords;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compiles a blocklist entry into a word-boundary regex. Stems match their
 * word family (`\bstem\w*`); phrases containing spaces are matched as-is
 * with boundaries on both ends.
 */
export function compileBlocklistEntry(entry: string): RegExp {
  const trimmed = entry.trim();
  if (/\s/.test(trimmed)) {
    return new RegExp(`\\b${escapeRegex(trimmed)}\\b`, 'i');
  }
  return new RegExp(`\\b${escapeRegex(trimmed)}\\w*`, 'i');
}

/** Returns the first blocklist entry that matches the text, or null. */
export function blocklistHit(text: string, entries: string[]): string | null {
  for (const entry of entries) {
    if (!entry.trim()) continue;
    if (compileBlocklistEntry(entry).test(text)) return entry;
  }
  return null;
}

/**
 * Narrative cue-word check (PRD §6 heuristic): does the passage contain at
 * least one cue word/phrase? Multi-word cues ("led to") match as phrases.
 */
export function hasNarrativeCue(text: string, cues: string[]): boolean {
  const lower = text.toLowerCase();
  for (const cue of cues) {
    const c = cue.trim().toLowerCase();
    if (!c) continue;
    const re = /\s/.test(c)
      ? new RegExp(`\\b${escapeRegex(c)}\\b`, 'i')
      : new RegExp(`\\b${escapeRegex(c)}\\w*`, 'i');
    if (re.test(lower)) return true;
  }
  return false;
}

/** Disambiguation-page detection (Wikipedia). */
export function isDisambiguationText(text: string): boolean {
  return /may refer to|could refer to|is the name of|is a disambiguation/i.test(text);
}

/**
 * Generic encyclopedic-filler opener detection (PRD §6). Patterns are regex
 * sources from config; tested against the first sentence.
 */
export function boringOpener(text: string, patterns: string[]): boolean {
  const firstSentence = text.split(/(?<=[.!?])\s+/)[0] ?? text;
  for (const p of patterns) {
    try {
      if (new RegExp(p, 'i').test(firstSentence)) return true;
    } catch {
      // Malformed pattern in config — skip rather than crash the run.
    }
  }
  return false;
}

/**
 * Wikipedia category blocklist (PRD §6). Substring match against category
 * names, case-insensitive. Deliberately does NOT include generic
 * "deaths by year" categories so historical figures remain eligible.
 */
export function blockedCategory(categories: string[], blocklist: string[]): string | null {
  for (const cat of categories) {
    const lower = cat.toLowerCase();
    for (const entry of blocklist) {
      if (entry.trim() && lower.includes(entry.toLowerCase())) return cat;
    }
  }
  return null;
}

/**
 * Runs all cheap filters in priority order. Returns the first failing
 * reason, or null if the candidate passes. (Category + license checks are
 * the expensive/external ones and run in the pipeline, after these.)
 */
export function runCheapFilters(
  text: string,
  cfg: SourcingConfig,
  opts: { source: 'wiki' | 'museum' }
): { ok: true } | { ok: false; reason: 'empty' | 'length' | 'blocklist' | 'boring_opener' | 'disambiguation' | 'narrative' | 'museum_blocklist' } {
  if (!text || !text.trim()) return { ok: false, reason: 'empty' };
  if (!isLengthOk(text, cfg)) return { ok: false, reason: 'length' };
  if (blocklistHit(text, cfg.textBlocklist)) return { ok: false, reason: 'blocklist' };
  if (opts.source === 'museum' && blocklistHit(text, cfg.museumBlocklist)) {
    return { ok: false, reason: 'museum_blocklist' };
  }
  if (opts.source === 'wiki') {
    if (isDisambiguationText(text)) return { ok: false, reason: 'disambiguation' };
    if (boringOpener(text, cfg.boringOpenerPatterns)) return { ok: false, reason: 'boring_opener' };
  }
  if (cfg.requireCueWord && !hasNarrativeCue(text, cfg.narrativeCueWords)) {
    return { ok: false, reason: 'narrative' };
  }
  return { ok: true };
}
