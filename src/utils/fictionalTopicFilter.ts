/**
 * Fictional character & pop-culture topic filter — SINGLE SOURCE OF TRUTH.
 *
 * Excludes fictional characters, video game / anime / manga / comic characters,
 * TV episodes, and fiction-focused media entries (e.g. "Zack Fair",
 * "Category:Fictional defectors") across server eligibility/serving, harvest
 * subcategory selection, sensitivity defaults, and client live discovery.
 *
 * Deliberately preserves:
 *  - mythology, folklore, cryptids, and urban legends (CULTURAL_LORE),
 *  - alternate reality games such as Ben Drowned (ADR-0012),
 *  - historical/scientific topics that merely mention a game, film, or work
 *    of fiction in a later sentence (lead checks inspect only the first sentence).
 */

export type FictionalTopicReason =
  | 'fictional_title'
  | 'fictional_category'
  | 'fictional_lead';

export interface FictionalTopicInput {
  title: string;
  /** Lead / summary / extract text (only the first sentence is inspected). */
  text?: string;
  /** Wikipedia category names (any casing; matched case-insensitively). */
  categories?: string[];
}

export interface FictionalTopicVerdict {
  excluded: boolean;
  reason?: FictionalTopicReason;
  /** Short machine-readable detail for logs/diagnostics. */
  rule?: string;
}

/**
 * Parenthetical disambiguators that unambiguously mark a fictional character
 * or pop-culture entertainment entry (games, comics, anime/manga, TV, film).
 */
const FICTIONAL_TITLE_PAREN_RE =
  /\((?:(?:(?:fictional|video\s+game|comic(?:s|\s+book)?|anime|manga|tv|television|disney|marvel|dc|star\s+wars|final\s+fantasy|pok[eé]mon)\s+)?character|(?:(?:role[- ]playing|action(?:\s+role[- ]playing)?|arcade)\s+)?video\s+game(?:\s+series)?|game\s+series|comic(?:\s+book|\s+strip|s)?|webcomic|anime(?:\s+series)?|manga(?:\s+series)?|light\s+novel|tv\s+series|television\s+series|animated\s+series|sitcom|miniseries|soap\s+opera|game\s+show|reality\s+(?:tv|television)\s+series|episode|season\s+\d+|film\s+series|franchise|superhero|supervillain|(?:\d{4}\s+)?(?:[a-z]+\s+)?(?:film|movie)|fictional\s+[^)]+)\)\s*$/i;

/**
 * Wikipedia categories marking fictional characters, fictionalized subjects,
 * or pop-culture media entries. Tuned against real leaked categories from
 * Riffle's serving audit (e.g. "Fictional defectors", "Fictional fraudsters",
 * "Fictional ghost towns", "Video game characters introduced in 1997") while
 * leaving ADR-0012 ARG categories ("Alternate reality games", "Creepypastas",
 * "Internet meme characters", "Fictional cults", "American horror web series")
 * and mythology/folklore categories intact.
 */
const FICTIONAL_CATEGORY_RE =
  /\b(?:fictional\s+(?:characters?|people|persons?|humans?|defectors?|fraudsters?|hermits?|fugitives?|escapees?|prison\s+escapees?|feral\s+children|faked\s+deaths?|ghost\s+towns?|murdered\s+characters?|private\s+military\s+members?|human\s+test\s+subjects?|super\s*soldiers?|soldiers?|swordfighters?|warriors?|villains?|heroes?|superheroes?|supervillains?|protagonists?|antagonists?|detectives?|criminals?|impostors?|con\s+artists?|spies|assassins?|pirates?|ninjas?|(?:(?:secret|shadow|clandestine|government|paramilitary|private)\s+)?(?:organizations?|agencies|foundations?|corporations?|companies|institutions?))|characters?\s+in\s+(?:video\s+games?|anime|manga|comics?|television|film|movies?|literature|fiction|animation|cartoons?)|characters?\s+designed\s+by\s+|(?:male|female|non[- ]binary|lgbtq?|genetically\s+engineered|cyborg|robot|alien|mutant|fantasy|sci[- ]fi|science\s+fiction|horror)\s+characters?\s+in\s+|video\s+game\s+(?:characters?|bosses?|protagonists?|antagonists?|series|franchises?)|(?:final\s+fantasy|pok[eé]mon|star\s+wars|marvel|dc\s+comics?|disney|nintendo|sega|capcom|square\s+enix|dragon\s+ball|naruto|one\s+piece|bleach|zelda|mario|sonic|resident\s+evil|metal\s+gear|silent\s+hill|kingdom\s+hearts|street\s+fighter|mortal\s+kombat|harry\s+potter|lord\s+of\s+the\s+rings|game\s+of\s+thrones|stranger\s+things|walking\s+dead|simpsons|family\s+guy|south\s+park|spongebob|anime|manga|comic\s+book|comics|television|tv|film|movie|cartoon|animated|literary|novel)\s+(?:characters?|protagonists?|antagonists?|villains?|superheroes?|supervillains?|bosses?|franchises?)|(?:anime|manga|television|tv|comic\s+book|animated)\s+series\b|(?:the\s+)?simpsons\s+(?:episodes?|specials?)|treehouse\s+of\s+horror|halloween\s+television\s+specials?|television\s+(?:specials?|anthology\s+series|episodes?)|collaborative\s+fiction|scp\s+foundation|fiction\s+about\s+|biographical\s+films\s+about\s+|works\s+about\s+feral\s+children)\b/i;

/**
 * Stricter category filter used ONLY when selecting Wikipedia subcategories
 * to walk during harvesting, so we skip entire fictional/media trees before
 * fetching a single member page.
 */
const FICTIONAL_SUBCATEGORY_RE =
  /^category:\s*(?:fictional\b|fiction\s+about\b|collaborative\s+fiction\b|scp\s+foundation\b|characters?\b|video\s+game\b|anime\b|manga\b|comic\b|comics\b|television\b|tv\b|works\s+about\b|.*films\s+about\b)/i;

/**
 * First-sentence lead classifier for fictional characters and pop-culture
 * entertainment entries. Checking only the opening sentence prevents false
 * positives when a real historical or scientific article mentions a video game,
 * movie, or novel later on (e.g. Chernobyl citing S.T.A.L.K.E.R.).
 */
const FICTIONAL_LEAD_RE =
  /\b(?:is|are|was|were)\s+(?:a|an|the)\s+(?:[a-z0-9\-'’]+\s+){0,5}(?:fictional|playable|player|non[- ]player|supporting|recurring|titular|main|primary|major|minor|central|secondary|eponymous|video\s+game|comic(?:\s+book)?|manga|anime|cartoon|animated|television|tv|film|movie|literary|superhero|supervillain|npc)\s+(?:character|protagonist|antagonist|villain|hero|superhero|supervillain|antihero|boss|detective|npc)\b|\b(?:is|are|was|were)\s+(?:a|an|the)\s+fictional\s+(?:character|person|human|detective|superhero|supervillain|villain|hero|antihero|protagonist|antagonist|soldier|pirate|spy|criminal|wizard|witch|robot|android|alien|mutant|assassin|impostor|fraudster|defector|hermit|fugitive|escapee|ninja|(?:(?:secret|shadow|clandestine|government|paramilitary|private)\s+)?(?:organization|agency|foundation|corporation|company|institution))\b|\bcollaborative\s+fiction\s+(?:project|wiki|website|series)\b|\b(?:is|are|was|were)\s+(?:a|an|the)\s+(?:[a-z0-9\-'’]+\s+){0,3}character\s+(?:in|from|appearing\s+in|created\s+(?:by|for)|featured\s+in|introduced\s+in)\s+(?:the\s+)?[a-z0-9"“‘]|\b(?:is|are|was|were)\s+(?:a|an|the)\s+(?:[a-z0-9\-'’]+\s+){0,4}(?:role[- ]playing\s+|action[- ]adventure\s+|first[- ]person\s+)?(?:video\s+game|game\s+franchise|manga(?:\s+and\s+anime)?|anime(?:\s+and\s+manga)?|comic\s+book(?:\s+series)?|webcomic|television\s+(?:series|special|anthology|episode)|tv\s+(?:series|special|episode)|halloween\s+(?:special|episode)|sitcom|animated\s+(?:series|film|movie|special|episode)|superhero\s+(?:film|movie)|science\s+fiction\s+(?:film|movie)|sci[- ]fi\s+(?:film|movie))\b|\bepisodes?\s+include\s+(?:the\s+)?recurring\s+(?:[a-z]+\s+){0,2}characters?\b|\b(?:is|are|was|were)\s+(?:a|an|the)\s+(?:superhero|supervillain)\s+(?:appearing|featured|created|published)\b/i;

/** Extracts the opening sentence of a lead/summary extract. */
function firstSentenceOf(text: string): string {
  const raw = (text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const match = /^([\s\S]{0,360}?\.(?:\s|$))/u.exec(raw);
  const sentence = (match ? match[1] : raw).trim();
  return sentence.length >= 20 ? sentence : raw.slice(0, 320);
}

/** True when a Wikipedia article title alone signals a fictional character or pop-culture entry. */
export function isFictionalOrPopCultureTitle(title: string): boolean {
  if (!title) return false;
  return FICTIONAL_TITLE_PAREN_RE.test(title.trim());
}

/** True when a Wikipedia subcategory belongs to a fictional/pop-culture tree we should never walk. */
export function isFictionalSubcategory(categoryTitle: string): boolean {
  if (!categoryTitle) return false;
  const trimmed = categoryTitle.trim();
  if (FICTIONAL_SUBCATEGORY_RE.test(trimmed)) return true;
  return FICTIONAL_CATEGORY_RE.test(trimmed);
}

/**
 * Evaluates a candidate/served topic against the fictional-character and
 * pop-culture exclusion rules (title, categories, and opening sentence).
 */
export function evaluateFictionalOrPopCulture(input: FictionalTopicInput): FictionalTopicVerdict {
  const title = (input.title || '').trim();
  if (title && FICTIONAL_TITLE_PAREN_RE.test(title)) {
    return { excluded: true, reason: 'fictional_title', rule: 'fictional_title_paren' };
  }

  const cats = (input.categories || []).map((c) => c.toLowerCase());
  const matchedCat = cats.find((c) => FICTIONAL_CATEGORY_RE.test(c));
  if (matchedCat) {
    return { excluded: true, reason: 'fictional_category', rule: matchedCat };
  }

  const opening = firstSentenceOf(input.text || '');
  if (opening && FICTIONAL_LEAD_RE.test(opening)) {
    return { excluded: true, reason: 'fictional_lead', rule: 'fictional_lead_pattern' };
  }

  return { excluded: false };
}

/** Convenience boolean wrapper around {@link evaluateFictionalOrPopCulture}. */
export function isFictionalOrPopCultureTopic(input: FictionalTopicInput): boolean {
  return evaluateFictionalOrPopCulture(input).excluded;
}
