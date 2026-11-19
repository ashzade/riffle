/**
 * Topic eligibility & safety gate (docs/v2/phase_2, Global Guardrails).
 *
 * One dedicated validator used across ALL ingestion sources (Wikipedia
 * harvest, pre-narrated APOD/DYK/DPLA, content sourcing, archive backfill):
 *
 *   1. ZERO violence / atrocity / death — hard reject, no content-note
 *      exception: war crimes, massacres, murder, suicide, serial killers,
 *      terrorism, torture, and mass-casualty disasters are blocked via
 *      category AND lead-text classifiers.
 *   2. ZERO living-person biographies — rejected when categories say so
 *      (`Category:Living people` & friends) or when the infobox/lead shows a
 *      birth year without a death year (contemporary living subjects).
 *   3. Minimum depth — enough vetted material to build a hook + 5 cards.
 *
 * All classifiers are pure (categories + text + optional infobox years) so
 * they are unit-testable without network access. This is a HARD gate: a
 * rejected topic is never published from any source, ever.
 */

export type DisputeLabel = 'Legend' | 'Disputed' | 'Myth' | null;

export interface EligibilityInput {
  title: string;
  /** Lead / summary / extract text (first ~2–3 sentences are what we inspect). */
  text: string;
  /** Wikipedia category names (any casing; matched case-insensitively). */
  categories?: string[];
  /** Infobox birth/death years when available (full years, e.g. 1985 / 1961). */
  birthYear?: number | string | null;
  deathYear?: number | string | null;
  /** Approximate article size in bytes — feeds the minimum-depth gate. */
  lengthBytes?: number;
  /** Number of vetted passage candidates available for deck building. */
  candidateCount?: number;
}

export interface EligibilityResult {
  ok: boolean;
  /** Stable machine-readable reject codes (empty when ok). */
  reasons: string[];
  /** Editorial content advisory when factual violence, atrocity, or death is covered (`ok: true`). */
  contentNote?: string | null;
  /** Non-fatal sensitive-subject flags triggering contentNote & strict graphic-media filtering. */
  sensitiveFlags?: string[];
}

// ---------------------------------------------------------------------------
// Category classifiers (word-boundary, case-insensitive)
// ---------------------------------------------------------------------------

/** Categories that mark a subject as a living person (hard reject). */
const LIVING_PERSON_CATEGORY_RE = /\bliving\b/i;

/**
 * Extreme/explicit categories & text patterns that remain hard-rejected
 * even under the V1 sensitive-subject contentNote tier.
 */
const EXTREME_CATEGORY_RE =
  /\b(serial killer|serial killers|suicides?|deaths by suicide|self[- ]harm|pornograph\w*|erotic\w*|sexual abuse|child abuse|mass shooting|school shooting)s?\b/i;

const EXTREME_TEXT_RE =
  /\b(serial killers?|self[- ]harm|how to commit suicide|suicide method|overdose instruction|pornograph\w*|erotic\w*|sexual abuse|child abuse|sexual assault|rape|incest|dismember(?:ed|ment)?|flay(?:ed|ing)?|gutting|guts (?:him|her|the)|gore|gory|mass shootings?|school shootings?)\b/i;

/**
 * Categories that mark a factual topic as substantially ABOUT violence,
 * atrocity, or death — eligible WITH a contentNote + strict non-graphic media.
 */
const VIOLENCE_DEATH_CATEGORY_RE =
  /\b(massacre|massacres|murder|murders|homicide|homicides|terror|terrorism|terrorist|war crime|war crimes|atrocity|atrocities|torture|torturer|torturers|genocide|execution|executions|executed|lynching|lynched|hostage|hostages|killing|killings|slayer|slayers|assassination|assassins?|disappearances? (of|in).{0,20}(detainees|prisoners)|unlawful killings|deaths by violence|police killings|executed people|people executed|victims of (?:murder|torture|genocide|terrorism)|slavery|holocaust)\b/i;

/** Mass-casualty disaster categories — eligible WITH a contentNote + strict non-graphic media. */
const MASS_CASUALTY_CATEGORY_RE =
  /\b(plague|plagues|pandemic|pandemics|epidemic|epidemics|outbreak|outbreaks|terrorist attack|terrorist attacks|air crash|plane crash|plane crashes|train crash|train crashes|shipwreck|shipwrecks|disaster|disasters|catastrophe|catastrophes)\b/i;

// ---------------------------------------------------------------------------
// Text classifiers (lead text only — the first sentences carry the signal)
// ---------------------------------------------------------------------------

const VIOLENCE_TEXT_RE =
  /\b(massacre|genocide|war crime|war crimes|terrorist attack|terrorist attacks?|terrorism|torture|tortured|torturing|beheading|beheaded|assassination|assassinated|executed (?:him|her|them|the)|lynched|slaughter|killed (?:nearly|almost|more than|over) \d|dead bodies|corpses?)\b/i;

const MASS_CASUALTY_TEXT_RE =
  /\b(plague|pandemic|epidemic|shipwreck|sinking of|deadliest (?:earthquake|disaster|eruption|famine|flood)|death toll)\b/i;

const LIVING_TEXT_RE =
  /\b(living (?:people|person)|is alive\b|as of \d{4}, (?:he|she|they) (?:is|are)|born (?:in )?(?:the )?19[5-9]\d and (?:is|are|still)|current(?:ly)? (?:serves|serving|holds|holding|lives|living))\b/i;

/**
 * Birth year without a death year on a recent birth ⇒ living subject.
 * (A topic can legitimately be about a person who died — death year present —
 * without being "substantially about death"; that is not rejected here.)
 */
function looksLikeLivingInfobox(
  birthYear: number | string | null | undefined,
  deathYear: number | string | null | undefined
): boolean {
  if (deathYear != null && String(deathYear).trim() !== '') return false;
  const b = Number(birthYear);
  if (!Number.isFinite(b)) return false;
  const nowYear = new Date().getUTCFullYear();
  // Born within the last ~100 years with no death year ⇒ living person.
  return b >= nowYear - 100 && b <= nowYear;
}

/** Minimum depth: enough bytes of article to build a hook + 5 cards. */
const MIN_DEPTH_BYTES = 6_000;
/** Minimum depth: enough vetted candidates to fill the 5-fact floor. */
export const MIN_DECK_CANDIDATES = 8;

/**
 * V1 two-tier eligibility gate (vision §6.3):
 *   - Hard-rejects living persons, extreme/explicit violence/self-harm/gore,
 *     and insufficient article depth.
 *   - Admits factual historical violence, atrocity, or disaster topics WITH
 *     `contentNote` and `sensitiveFlags` so the pipeline suppresses graphic media
 *     and surfaces an editorial advisory on the topic.
 */
export function evaluateTopicEligibility(input: EligibilityInput): EligibilityResult {
  const reasons: string[] = [];
  const sensitiveFlags: string[] = [];
  const text = input.text || '';
  const lead = text.slice(0, 600);
  const cats = (input.categories || []).map((c) => c.toLowerCase());

  // 1. Living-person filter (hard reject).
  if (cats.some((c) => LIVING_PERSON_CATEGORY_RE.test(c))) {
    reasons.push('living_person_category');
  }
  if (
    looksLikeLivingInfobox(
      typeof input.birthYear === 'string' ? parseInt(input.birthYear, 10) : input.birthYear,
      typeof input.deathYear === 'string' ? parseInt(input.deathYear, 10) : input.deathYear
    )
  ) {
    reasons.push('living_person_infobox');
  }
  if (LIVING_TEXT_RE.test(lead)) {
    reasons.push('living_person_text');
  }

  // 2. Extreme / explicit content filter (hard reject).
  if (cats.some((c) => EXTREME_CATEGORY_RE.test(c))) {
    reasons.push('extreme_category');
  }
  if (EXTREME_TEXT_RE.test(lead)) {
    reasons.push('extreme_text');
  }

  if (reasons.length > 0) return { ok: false, reasons };

  // 3. Minimum-depth gate (when the caller supplied sizing signals).
  if (input.lengthBytes != null && input.candidateCount == null && input.lengthBytes < MIN_DEPTH_BYTES) {
    reasons.push('insufficient_depth');
  }
  if (input.candidateCount != null && input.candidateCount < MIN_DECK_CANDIDATES) {
    reasons.push('insufficient_candidates');
  }

  if (reasons.length > 0) return { ok: false, reasons };

  // 4. Sensitive-subject advisory tier (allowed with contentNote + no graphic media).
  if (cats.some((c) => VIOLENCE_DEATH_CATEGORY_RE.test(c))) {
    sensitiveFlags.push('violence_category');
  }
  if (VIOLENCE_TEXT_RE.test(lead)) {
    sensitiveFlags.push('violence_text');
  }
  if (cats.some((c) => MASS_CASUALTY_CATEGORY_RE.test(c))) {
    sensitiveFlags.push('mass_casualty_category');
  }
  if (MASS_CASUALTY_TEXT_RE.test(lead)) {
    sensitiveFlags.push('mass_casualty_text');
  }

  let contentNote: string | null = null;
  if (sensitiveFlags.some((f) => f.startsWith('violence_'))) {
    contentNote = 'Content note: Historical violence or loss of life';
  } else if (sensitiveFlags.length > 0) {
    contentNote = 'Content note: Loss of life or disaster';
  }

  return {
    ok: true,
    reasons: [],
    contentNote,
    ...(sensitiveFlags.length > 0 ? { sensitiveFlags } : {}),
  };
}

// ---------------------------------------------------------------------------
// Dispute / Myth detector (docs/v2/phase_2 task 5)
// ---------------------------------------------------------------------------

const MYTH_CATEGORY_RE = /\b(mythology|myth|myths|mythical|mythical creatures|fables|mythological)\b/i;
const LEGEND_CATEGORY_RE = /\b(folklore|folk tale|folk tales|urban legend|urban legends|legend|legends|legendary|traditions?|oral tradition|saga)\b/i;
const DISPUTED_CATEGORY_RE = /\b(disputed|hoax|hoaxes|hoaxing|conspiracy|conspiracies|urban legend|controversial|unverified|apocryphal|fake|fabricated|misinformation)\b/i;

const MYTH_LEAD_RE = /\b(is (?:part of|from|a figure in) .{0,40}mythology|mythical (?:beast|creature|figure|hero|monster)|in (?:\w+ )?mythology)\b/i;
const LEGEND_LEAD_RE = /\b(urban legend|folk tale|folklore|is a legend|legend (?:has it|holds|goes)|according to legend|folk belief|oral tradition)\b/i;
const DISPUTED_LEAD_RE = /\b(disputed|hoax|hoaxes|unverified|apocryphal|lacking (?:evidence|proof)|no evidence|remains (?:a|an) (?:mystery|enigma|controversy)|conspiracy (?:theory|theories)|debunked|largely unverified|of unverified origin|not (?:universally )?(?:accepted|verified))\b/i;

/**
 * Labels folklore / disputed / myth topics (docs/v2/phase_2):
 *   'Myth'     — the topic IS a mythological subject (categories/lead)
 *   'Legend'   — folklore, urban legends, oral tradition
 *   'Disputed' — hoaxes, contested claims, unverified origins
 *   null       — ordinary factual topic
 *
 * Priority: Myth > Legend > Disputed (a mythological legend is still a myth;
 * a disputed hoax is not folklore).
 */
export function detectDisputeLabel(
  title: string,
  text: string,
  categories?: string[]
): DisputeLabel {
  const cats = (categories || []).map((c) => c.toLowerCase());
  const lead = (text || '').slice(0, 800);

  if (cats.some((c) => MYTH_CATEGORY_RE.test(c)) || MYTH_LEAD_RE.test(lead)) return 'Myth';
  if (cats.some((c) => LEGEND_CATEGORY_RE.test(c)) || LEGEND_LEAD_RE.test(lead)) return 'Legend';
  if (cats.some((c) => DISPUTED_CATEGORY_RE.test(c)) || DISPUTED_LEAD_RE.test(lead)) return 'Disputed';
  return null;
}
