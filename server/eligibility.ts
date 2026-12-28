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

import { evaluateFictionalOrPopCulture } from '../src/utils/fictionalTopicFilter.js';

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
  /**
   * Result of an explicit `Category:Living people` MEMBERSHIP probe (V1 vision
   * gap F-03): the category list a harvest carries can be truncated or
   * unavailable, so a direct membership lookup is its own hard-reject signal.
   */
  livingPersonConfirmed?: boolean;
  /** Wikidata says the subject is a human (P31 → Q5 / Q3624078 / Q19088). */
  personEntity?: boolean;
  /** Vitality was resolved from a structured source (Wikidata entity found). */
  vitalityVerified?: boolean;
  /**
   * False when the caller knows the category set is incomplete (truncated
   * fetch, no metadata at all). Combined with `strictPersonGate` this makes a
   * person-shaped topic ungated-by-default, i.e. rejected (fail closed).
   */
  categoriesComplete?: boolean;
  /**
   * Fail-closed mode for publication paths (ingest, backfill, live discovery,
   * archive serving): a person-shaped topic whose vitality could not be
   * verified is rejected rather than published unchecked (V1 §6.3, gap F-03).
   */
  strictPersonGate?: boolean;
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
// HARD rejects. Mass/school shootings stay here even though they are factual
// history: this is the standing V1 audit invariant (tests/v1Audit.test.ts —
// "Category:Mass shooting" must hard-reject). Adjacent categories that are not
// explicitly a mass/school shooting (e.g. "Shootings in ...", "Stabbings")
// stay in the advisory tier below, where they are served WITH a content note.
const EXTREME_CATEGORY_RE =
  /\b(serial killer|serial killers|suicides?|deaths by suicide|self[- ]harm|pornograph\w*|erotic\w*|sexual abuse|child abuse|mass shooting|school shooting)s?\b/i;

const EXTREME_TEXT_RE =
  /\b(serial killers?|self[- ]harm|how to commit suicide|suicide method|overdose instruction|pornograph\w*|erotic\w*|sexual abuse|child abuse|sexual assault|rape|incest|dismember(?:ed|ment)?|flay(?:ed|ing)?|gutting|guts (?:him|her|the)|gore|gory|stabbings?)\b/i;

/**
 * Categories that mark a factual topic as substantially ABOUT violence,
 * atrocity, or death — eligible WITH a contentNote + strict non-graphic media.
 */
const VIOLENCE_DEATH_CATEGORY_RE =
  /\b(massacre|massacres|murder|murders|homicide|homicides|terror|terrorism|terrorist|war crime|war crimes|atrocity|atrocities|torture|torturer|torturers|genocide|execution|executions|executed|lynching|lynched|hostage|hostages|killing|killings|slayer|slayers|assassination|assassins?|disappearances? (of|in).{0,20}(detainees|prisoners)|unlawful killings|deaths by violence|police killings|executed people|people executed|shootings?|stabbings?|victims of (?:murder|torture|genocide|terrorism)|slavery|holocaust)\b/i;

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
 * Wikipedia house style is past tense for the dead and present tense for the
 * living ("X **is a** Syrian general" vs "X **was a** chemist"). A person-shaped
 * topic whose lead describes the SUBJECT in the present tense is therefore a
 * living person unless a death year disproves it — the signal that catches the
 * biographies the truncated category lists let through (V1 gap F-03).
 */
const OCCUPATION_TOKENS =
  'actor|actress|businessman|businesswoman|executive|chairman|chief executive|founder|consultant|animator|voice actor|theorist|commentator|pundit|evangelist|preacher|missionary|faith healer|healer|astrologer|psychic|linebacker|quarterback|running back|tight end|wide receiver|cornerback|pitcher|catcher|shortstop|goalkeeper|midfielder|wrestler|boxer|mma fighter|golfer|cyclist|swimmer|skier|climber|marathoner|fencer|ghost hunter|parapsychologist|ufologist|singer|researcher|veterinarian|activist|philanthropist|columnist|podcaster|celebrity|socialite|influencer|fraudster|swindler|con man|conwoman|hoaxer|impostor|Islamist|jihadist|militant|terrorist|guerrilla|insurgent|rebel|despot|tyrant|cult leader|heiress|heir|folklorist|mythologist|forager|ethnobotanist|mycologist|socialite|instructor|tutor|coach|trainer|nutritionist|dietitian|war criminal|dictator|rebel|militiaman|warlord|crime boss|gangster|bootlegger|smuggler|thief|embezzler|forger|swindler|grifter|hoaxer|prankster|satirist|songwriter|musician|composer|screenwriter|playwright|lyricist|biographer|memoirist|essayist|novelist|poet|journalist|broadcaster|comedian|dancer|painter|sculptor|photographer|filmmaker|proprietor|politician|president|prime minister|monarch|king|queen|prince|princess|duke|duchess|senator|governor|mayor|diplomat|admiral|soldier|warrior|mercenary|spy|criminal|fugitive|assassin|murderer|pirate|outlaw|bandit|impersonator|impostor|hermit|monk|nun|cleric|rabbi|priest|pastor|pope|explorer|navigator|astronaut|sailor|scientist|physicist|chemist|biologist|mathematician|inventor|physician|surgeon|medic|nurse|psychiatrist|psychologist|therapist|professor|lecturer|teacher|academic|scholar|historian|archaeologist|anthropologist|lawyer|attorney|judge|architect|merchant|trader|businessperson|entrepreneur|industrialist|investor|banker|athlete|footballer|cricketer|coach|referee|recording artist|entertainer|rapper|disc jockey|dj|television personality|personality|radio host|reporter|cartoonist|illustrator|caricaturist|magician|ventriloquist|puppeteer|con artist';

/**
 * Nouns that are as often a THING as a person ("a color model", "the host
 * organism", "the forward error correction"). They only count as biography
 * evidence when the SUBJECT is person-shaped — that is what kept "The flyby
 * anomaly is a discrepancy between current scientific models and …" (retired
 * by an earlier pass) out of the living-person set.
 */
const AMBIGUOUS_OCCUPATION_TOKENS =
  'medium|defender|forward|winger|model|chef|writer|author|critic|presenter|minister|general|officer|pilot|engineer|doctor|designer|performer|artist|editor';


/**
 * Wikipedia's Biographies of living people house style puts the tense in the
 * FIRST SENTENCE of the lead ("X is a …" while alive, "X was a …" once dead).
 * Tense evidence therefore has to be read from that sentence: "He was a
 * professor at …" describes a past post of a LIVING subject and must never be
 * read as proof of death — that is exactly how "Hwang Woo-suk is a …
 * veterinarian and researcher" survived the gate (V1 gap F-03).
 */
export function leadFirstSentence(text: string): string {
  const raw = (text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const m = /^([\s\S]{0,300}?\.(?:\s|$))/u.exec(raw);
  const sentence = (m ? m[1] : raw).trim();
  return sentence.length >= 20 ? sentence : raw.slice(0, 240);
}

/**
 * "<Name> is/are a <occupation>" — Wikipedia's present tense = alive. Subject
 * position only (first clause of the lead sentence): matching an occupation
 * anywhere in the text produced false positives such as "Hermitage is a
 * religious retreat … a community of hermits".
 */
const BIO_WINDOW =
  "(?:(?!(?:of|for|in|with|without|that|which|as|by|from|into|on|at|about)\\b)[\\p{L}\\u2019'\\-]+[\\s,]+)";

/**
 * The occupation noun must CLOSE the predicate: "<name> is an American
 * folklorist, researcher, …", "… is a Syrian former politician.", "… is a
 * militant who …". Anything that keeps describing a THING is not a biography —
 * "RYB is a subtractive color model USED in art" and "Rongorongo is a system
 * OF glyphs" both failed the earlier, looser pattern.
 */
// The predicate ends the biography phrase at punctuation, at the end of the
// sentence, or on a clause connector. A bare preposition does NOT close it:
// "is a color MODEL of additive perception" and "is a SYSTEM of glyphs"
// describe things — matching across "of" is what retired "Cow tipping" and
// "Archaeology of Igbo-Ukwu" in an earlier pass.
const BIO_PREDICATE_TAIL =
  "(?=\\s*(?:[,.;:]|$|\\s\\b(?:and|who|whose|known|born|died|is|was)\\b))";

const PRESENT_TENSE_BIO_RE = new RegExp(
  // Subject position only: "<name>[, clause] is/are a <occupation>" in the lead
  // sentence. Matching an occupation anywhere in the text gave false positives
  // like "Hermitage … a community of hermits", and crossing a preposition gave
  // "the RYB color model is a model OF additive colour".
  `^[^.]{0,120}?\\b(?:is|are)\\s+(?:a|an|the)\\s+${BIO_WINDOW}{0,4}(?:${OCCUPATION_TOKENS})s?\\b${BIO_PREDICATE_TAIL}`,
  'iu'
);

/**
 * "<Name> was/were …" — Wikipedia narrates the DEAD in the past tense. The past
 * copula does not need an occupation noun to be meaningful, so `DEAD_COPULA_RE`
 * is used wherever a past-tense *occupation* phrase is not required; the two
 * occupation-anchored regexes stay narrow on purpose.
 */
/**
 * The one exception to `BIO_PREDICATE_TAIL`: a role noun that can only ever be
 * held by a person may take a prepositional complement ("would-be assassin OF
 * Gerald Ford", "governor OF Puerto Rico"). Case-SENSITIVE on purpose — the
 * complement must be a proper noun, and `\p{Lu}` under the `i` flag also
 * matches lowercase (that variant served "RYB is a model of additive colour" as
 * a biography).
 */
const PERSON_ROLE_NOUNS =
  'assassin|murderer|killer|highwayman|bandit|outlaw|pirate|smuggler|bootlegger|gangster|' +
  'crime boss|godfather|fugitive|criminal|con artist|impostor|impersonator|hoaxer|fraudster|' +
  'forger|embezzler|thief|grifter|swindler|spy|mercenary|warlord|despot|tyrant|dictator|' +
  'monarch|king|queen|prince|princess|duke|duchess|count|countess|earl|baron|tsar|kaiser|' +
  'sultan|caliph|pharaoh|emperor|empress|governor|senator|representative|mayor|minister|' +
  'president|prime minister|chancellor|diplomat|ambassador|general|colonel|commander|admiral|' +
  'officer|militiaman|guerrilla|insurgent|rebel|militant|jihadist|terrorist|operative|' +
  'founder|co-founder|heiress|heir|patriarch|archbishop|bishop|abbot|cleric|priest|rabbi|' +
  'imam|monk|nun|hermit|cult leader|guru|prophet|messiah|victim|perpetrator|suspect|defendant';

const PRESENT_TENSE_ROLE_COMPLEMENT_RE = new RegExp(
  `^[^.]{0,120}?\\b(?:is|are)\\s+(?:a|an|the)\\s+${BIO_WINDOW}{0,4}(?:${PERSON_ROLE_NOUNS})s?` +
    `\\s+(?:of|for|in|to|at|with|on)\\s+(?:the\\s+)?[A-Z\\u00C0-\\u00DE]`,
  'u'
);

/** Ambiguous noun form: needs a person-shaped subject to count at all. */
const PRESENT_TENSE_BIO_AMBIGUOUS_RE = new RegExp(
  `^[^.]{0,120}?\\b(?:is|are)\\s+(?:a|an|the)\\s+${BIO_WINDOW}{0,4}(?:${AMBIGUOUS_OCCUPATION_TOKENS})s?\\b${BIO_PREDICATE_TAIL}`,
  'iu'
);

const DEAD_COPULA_RE = /^[^.]{0,120}?\b(?:was|were|died|killed|deceased|buried)\b/iu;

/** "X **was a** con artist" — the past tense is Wikipedia's dead-person style. */
const PAST_TENSE_BIO_RE = new RegExp(
  `^[^.]{0,120}?\\b(?:was|were)\\s+(?:a|an|the)\\s+${BIO_WINDOW}{0,4}(?:${OCCUPATION_TOKENS})s?\\b${BIO_PREDICATE_TAIL}`,
  'iu'
);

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

/**
 * Bumped whenever the MEANING of stored safety signals changes (V1 gap F-03).
 * Rows written before the gate was hardened carry a category list truncated to
 * 20 entries plus a `safetyVerified: true` that the old gate computed from
 * those truncated categories — so `Category:Living people` could sit just
 * outside the stored window and the row still read as verified. The serving
 * gate only trusts signals stamped with the current version; older rows are
 * re-verified by the boot sweep / `npm run archive:safety`.
 */
export const SAFETY_SIGNALS_VERSION = 2;

/** Minimum depth: enough bytes of article to build a hook + 5 cards. */
const MIN_DEPTH_BYTES = 4_500;
/** Minimum depth: enough vetted candidates to fill the 5-fact floor with margin. */
export const MIN_DECK_CANDIDATES = 6;

/** True when a death year is present and non-empty (the subject is historical). */
export function hasDeathYear(deathYear: number | string | null | undefined): boolean {
  if (deathYear == null) return false;
  if (typeof deathYear === 'string') return deathYear.trim() !== '';
  return Number.isFinite(deathYear);
}

/**
 * Person-shaped titles: a plain given-name + family-name string (optionally
 * with a generation suffix or a parenthetical disambiguator). Used to decide
 * whether a Wikidata vitality lookup is worth running, and — under
 * `strictPersonGate` — to fail a person topic closed when vitality could not
 * be verified. Deliberately wide: a false positive costs one API call, a false
 * negative publishes a living-person biography (V1 §6.3).
 */
const NAME_PARTICLE =
  /^(?:van|von|der|den|de|del|della|di|da|das|dos|du|ten|ter|le|la|el|al|ibn|bin|abu|abd|abdul|st|saint|mac|mc|of|and|the|o')[\u2019'’-]?$/i;

/**
 * True for a proper-name-shaped article title ("Maher al-Assad", "Ludwig van
 * Beethoven", "Black Bart (outlaw)"). Every token is capitalised except
 * recognised name particles. Used as the biography-evidence gate, so ordinary
 * concept topics ("Animal magnetism", "Moral panic") are never treated as
 * people just because a person's name appears in their lead.
 */
export function isPersonShapedTitle(title: string): boolean {
  const bare = (title || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (!bare) return false;
  const tokens = bare.split(/\s+/);
  // A single word is a concept, place or thing far more often than a person
  // ("Impressionism", "Rongorongo", "Mauveine"), so person-shape needs at least
  // two tokens. One-word stage names and classical subjects ("RuPaul",
  // "Aristotle") are still caught by their categories or a resolved Wikidata
  // human entity, which is the signal the gate actually trusts.
  if (tokens.length < 2 || tokens.length > 6) return false;
  return tokens.every((tok, i) => {
    // Name particles are legitimately lowercase ("van", "de", "al-", "von der").
    if (i > 0 && tok.split(/[\u2019'\-]/).every((part) => NAME_PARTICLE.test(part) || /^[\p{Lu}]/u.test(part))) {
      return true;
    }
    return /^[\p{Lu}][\p{L}\u2019'\-.]*$/u.test(tok);
  });
}

/** Categories that only ever hold people — a cheap person-shape signal. */
// Categories that contain PEOPLE (not merely "19th-century anything" — that
// over-match retired "Rongorongo" and "Dihydrogen monoxide parody", which are
// not biographies at all).
const PEOPLE_CATEGORY_RE =
  /\b(people|persons?|biography|biographies|living (?:people|person|artists?|authors?|writers?|musicians?|scientists?|politicians?|men|women)|deceased|\d{4}s? births|\d{4}s? deaths|(?:19|20|21)st? century [a-z ]*people|(?:19|20|21)th-century (?:people|men|women|writers|artists|musicians|scientists|politicians|actors|composers|philosophers)|alumni|nobel laureates|royalty|assassinated|victims|suspects|perpetrators|offenders|criminals|prisoners|detainees|exiles|refugees|immigrants|emigrants)\b/i;

/**
 * True when a title / category set / lead text looks like a biography, so the
 * caller must verify vitality before publishing it (V1 gap F-03).
 */
export function looksLikePersonTopic(
  title: string,
  categories?: string[],
  leadText?: string
): boolean {
  if (!title) return false;
  const paren = /\(([^)]*)\)\s*$/.exec(title)?.[1]?.toLowerCase() || '';
  if (
    paren &&
    /ship|album|song|film|novel|band|software|company|organization|festival|book|series|character|painting|building|station|award|election|disambiguation|magazine|newspaper|aircraft|train|mountain|river|lake|island|village|town|city|county|species|genus/.test(
      paren
    )
  ) {
    return false;
  }
  const cats = (categories || []).map((c) => c.toLowerCase());
  if (cats.some((c) => PEOPLE_CATEGORY_RE.test(c))) return true;
  const lead = leadText || '';
  if (/\b(?:born|died)\b[^.]{0,80}\b(?:in|at)?\s*(?:\d{3,4}|\w+\s+\d{1,2},\s*\d{4})/i.test(lead)) return true;
  if (
    /\b(?:is|was)\s+an?\s+[^.]{0,40}\b(actor|actress|politician|musician|writer|scientist|singer|artist|composer|athlete|monarch|president|king|queen|physician|mathematician|engineer|professor)\b/i.test(
      lead.slice(0, 400)
    )
  ) {
    return true;
  }
  return isPersonShapedTitle(title);
}

/**
 * Positive biography evidence — the much narrower question the fail-closed
 * gate asks: "is this topic ABOUT a person?" (as opposed to merely having a
 * name-shaped title, which half the archive does).
 *
 * A person-shaped title is only a hint, so it must be corroborated by a
 * people category or a biographical lead sentence; otherwise strict mode would
 * reject 90% of a historical archive. Used with `strictPersonGate` to refuse a
 * biography whose vitality could not be verified, while ordinary topics and
 * verified historical people pass untouched (V1 gap F-03).
 */
export function isBiographyTopic(
  title: string,
  categories?: string[],
  leadText?: string
): boolean {
  if (!title) return false;
  const cats = (categories || []).map((c) => c.toLowerCase());
  if (cats.some((c) => PEOPLE_CATEGORY_RE.test(c))) return true;
  const lead = (leadText || '').slice(0, 400);
  const sentence = leadFirstSentence(lead);
  // A lead sentence in Wikipedia's biographical predicate form ("<subject> is a
  // <nationality> <occupation>") is biography evidence regardless of how the
  // title looks — this is what catches one-word stage names ("RuPaul",
  // "Madonna"), which are not person-SHAPED titles.
  if (PRESENT_TENSE_BIO_RE.test(sentence) || PAST_TENSE_BIO_RE.test(sentence)) return true;
  if (
    isPersonShapedTitle(title) &&
    (PRESENT_TENSE_BIO_AMBIGUOUS_RE.test(sentence) ||
      new RegExp(
        `^[^.]{0,120}?\\b(?:was|were)\\s+(?:a|an|the)\\s+${BIO_WINDOW}{0,4}(?:${AMBIGUOUS_OCCUPATION_TOKENS})s?\\b${BIO_PREDICATE_TAIL}`,
        'iu'
      ).test(sentence))
  ) {
    return true;
  }
  if (!isPersonShapedTitle(title)) return false;
  return /\b(?:born|died)\b/i.test(lead);
}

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
  // V1 gap F-03: tense is judged on the lead SENTENCE, not the whole extract.
  const leadSentence = leadFirstSentence(text);
  const cats = (input.categories || []).map((c) => c.toLowerCase());

  // 1. Living-person filter (hard reject).
  if (cats.some((c) => LIVING_PERSON_CATEGORY_RE.test(c))) {
    reasons.push('living_person_category');
  }
  // Direct `Category:Living people` membership probe (gap F-03): holds even
  // when the harvested category list was truncated or missing entirely.
  if (input.livingPersonConfirmed) {
    reasons.push('living_person_membership');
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
  // Present-tense biography of a person-shaped subject (gap F-03): Wikipedia's
  // house style puts the DEAD in the past tense, so "Maher al-Assad is a
  // Syrian war criminal" is a living person even when the (previously
  // truncated) category list never said so. A recorded death year overrides.
  if (
    !hasDeathYear(input.deathYear) &&
    !DEAD_COPULA_RE.test(leadSentence) &&
    (PRESENT_TENSE_BIO_RE.test(leadSentence) ||
      PRESENT_TENSE_ROLE_COMPLEMENT_RE.test(leadSentence) ||
      ((input.personEntity === true || isPersonShapedTitle(input.title)) &&
        PRESENT_TENSE_BIO_AMBIGUOUS_RE.test(leadSentence)))
  ) {
    reasons.push('living_person_present_tense');
  }
  // Fail closed (gap F-03): a genuine biography whose vitality could NOT be
  // verified at all — no complete categories, no Wikidata dates — and that
  // shows no deceased evidence is not published. Concept topics and historical
  // people in the past tense are untouched, so this stays a safety rule rather
  // than an availability tax on the archive.
  if (
    input.strictPersonGate &&
    !hasDeathYear(input.deathYear) &&
    input.categoriesComplete === false &&
    input.vitalityVerified !== true &&
    !DEAD_COPULA_RE.test(leadSentence) &&
    isBiographyTopic(input.title, input.categories, text)
  ) {
    reasons.push('living_person_unverified');
  }

  // 2. Extreme / explicit content filter (hard reject).
  if (cats.some((c) => EXTREME_CATEGORY_RE.test(c))) {
    reasons.push('extreme_category');
  }
  if (EXTREME_TEXT_RE.test(lead)) {
    reasons.push('extreme_text');
  }

  // 3. Fictional character / pop-culture entertainment filter (hard reject).
  const fictionalVerdict = evaluateFictionalOrPopCulture({
    title: input.title,
    text,
    categories: input.categories,
  });
  if (fictionalVerdict.excluded && fictionalVerdict.reason) {
    reasons.push(fictionalVerdict.reason);
  }

  if (reasons.length > 0) return { ok: false, reasons: [...new Set(reasons)] };

  // 3. Minimum-depth gate (when the caller supplied sizing signals).
  if (input.lengthBytes != null && input.candidateCount == null && input.lengthBytes < MIN_DEPTH_BYTES) {
    reasons.push('insufficient_depth');
  }
  if (input.candidateCount != null && input.candidateCount < MIN_DECK_CANDIDATES) {
    reasons.push('insufficient_candidates');
  }

  if (reasons.length > 0) return { ok: false, reasons: [...new Set(reasons)] };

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
