/**
 * Living-person safety probes (V1 vision gap F-03, docs/v2/v1-gap-audit-and-plan.md).
 *
 * The gate in `eligibility.ts` is pure, so it is only as good as the signals
 * the caller hands it. Every leak the V1 audit found came from a caller that
 * passed too little:
 *
 *   - the batched metadata fetch truncated categories at 20, and
 *     `Category:Living people` sits far down a biography's category list, so
 *     the gate literally never saw it;
 *   - two ingest paths (pre-narrated, verbatim expand) called the gate with NO
 *     categories at all;
 *   - the standing archive audit re-ran the gate with `categories: []` and
 *     reported `safety violations=0` — a false green;
 *   - the client fallback gate failed OPEN when the server was unreachable,
 *     which is exactly when ungated live topics got published.
 *
 * This module supplies the missing signals:
 *
 *   1. {@link fetchCompleteCategories} — full category lists (paginated with
 *      `clcontinue`, `cllimit=max`), not a truncated first page;
 *   2. {@link probeCategoryMembership} — an exact membership probe
 *      (`prop=categories&clcategories=Category:Living people`) that answers
 *      "is this page in that category?" for up to 50 titles in ONE call, with
 *      no dependence on list completeness;
 *   3. {@link resolveVitalYears} via Wikidata P569/P570 for person-shaped
 *      titles, so a biography with no `Living people` category is still caught;
 *   4. {@link assessTopicSafety} — the one call every publication path makes:
 *      gather what is missing, then run the SAME pure gate.
 *
 * Fail-closed rule (V1 §6.3): when a topic looks like a biography and vitality
 * cannot be verified, `assessTopicSafety` rejects it. Unknown is not allowed to
 * publish.
 */
import { WIKIMEDIA_USER_AGENT, fetchWikimedia } from './wikimediaShared.js';
import { resolveVitalYears } from './wikidataService.js';
import {
  evaluateTopicEligibility,
  detectDisputeLabel,
  looksLikePersonTopic,
  type DisputeLabel,
  type EligibilityInput,
  type EligibilityResult,
} from './eligibility.js';

/** The canonical Wikipedia living-person tracking category (no namespace). */
export const LIVING_PEOPLE_CATEGORY = 'Living people';

/** Extra membership probes that imply a living subject (belt and braces). */
const LIVING_MEMBERSHIP_CATEGORIES = [
  'Category:Living people',
  'Category:Possible living people',
  'Category:Year of birth missing (living people)',
];

const TITLES_PER_REQUEST = 20;
const MAX_CATEGORY_PAGES = 6;

export interface SafetySignals {
  /** Complete category list (lowercased), when available. */
  categories: string[];
  /** True when the category fetch completed without truncation. */
  categoriesComplete: boolean;
  /** Direct `Category:Living people` (or equivalent) membership confirmation. */
  livingPersonConfirmed: boolean;
  birthYear: number | null;
  deathYear: number | null;
  /** Wikidata entity says the subject is a human. */
  personEntity: boolean;
  /** Vitality was resolved from a structured source (Wikidata entity found). */
  vitalityVerified: boolean;
  qid?: string;
}

const EMPTY_SIGNALS: SafetySignals = {
  categories: [],
  categoriesComplete: false,
  livingPersonConfirmed: false,
  birthYear: null,
  deathYear: null,
  personEntity: false,
  vitalityVerified: false,
};

interface ContinueToken {
  [key: string]: string;
}

/**
 * Complete category lists for a batch of titles.
 *
 * MediaWiki returns at most `cllimit` categories per page; a biography with
 * 54 of them was previously cut to 20 — which is how `Category:Living people`
 * (sorted near the end of the list) escaped the gate. This walks `clcontinue`
 * to the end, so what the gate receives is the article's real category set.
 *
 * Returns an empty map on any upstream failure; callers must then treat the
 * category set as INCOMPLETE (`categoriesComplete: false`) rather than empty.
 */
/**
 * Map the canonical titles the API answered with back to every requested title
 * that redirected into them (`query.redirects: [{index, from, to}]`).
 */
function requestedTitles(data: any, asked: string[]): Map<string, string[]> {
  const byCanonical = new Map<string, string[]>();
  for (const r of data?.query?.redirects || []) {
    if (!r?.from || !r?.to) continue;
    const list = byCanonical.get(r.to) || [];
    list.push(r.from);
    byCanonical.set(r.to, list);
  }
  // Titles the API echoed unchanged are their own canonical form.
  for (const t of asked) {
    const canon = t.replace(/_/g, ' ').trim();
    const existing = byCanonical.get(canon) || [];
    if (!existing.includes(t)) byCanonical.set(canon, [...existing, t]);
  }
  return byCanonical;
}

export async function fetchCompleteCategories(
  titles: string[],
  opts: { signal?: AbortSignal } = {}
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (titles.length === 0) return out;

  for (let i = 0; i < titles.length; i += TITLES_PER_REQUEST) {
    const chunk = titles.slice(i, i + TITLES_PER_REQUEST).filter(Boolean);
    if (chunk.length === 0) continue;
    let cont: ContinueToken | null = {};
    let pages = 0;
    try {
      do {
        const params = new URLSearchParams({
          action: 'query',
          prop: 'categories',
          titles: chunk.join('|'),
          cllimit: 'max',
          format: 'json',
          formatversion: '2',
          redirects: '1',
        });
        for (const [k, v] of Object.entries(cont || {})) params.set(k, v);
        const res = await fetchWikimedia(`https://en.wikipedia.org/w/api.php?${params.toString()}`, {
          headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
          signal: opts.signal,
        });
        if (!res.ok) break;
        const data = await res.json();
        // `redirects=1` answers with the CANONICAL title; callers look results up
        // by the title they asked for, so both keys must be populated or a
        // redirecting topic silently returns "no categories" (V1 gap F-03:
        // "Daniela Moreira" passed the sweep and failed the single lookup).
        const requestedOf = requestedTitles(data, chunk);
        for (const p of data?.query?.pages || []) {
          if (!p?.title || p.missing) continue;
          const list = out.get(p.title) || [];
          for (const c of p.categories || []) {
            const name = (c.title || '').toLowerCase();
            if (name && !list.includes(name)) list.push(name);
          }
          out.set(p.title, list);
          for (const requested of requestedOf.get(p.title) || []) {
            if (requested !== p.title) out.set(requested, list);
          }
        }
        const next = data?.continue?.clcontinue;
        cont = next ? { clcontinue: next, continue: data.continue.continue ?? '-||' } : null;
        pages += 1;
      } while (cont && pages < MAX_CATEGORY_PAGES);
    } catch {
      // Best effort — the caller marks the set incomplete and fails closed.
    }
  }
  return out;
}

/**
 * Exact membership probe: which of `titles` belong to `categoryName`?
 *
 * `prop=categories&clcategories=Category:Living people` filters the returned
 * categories server-side, so this answers the question for 20 titles in one
 * cheap call regardless of how long their category lists are — the fix for the
 * truncation bug that let living-person biographies into the archive.
 *
 * Returns the matching titles on success, or `null` when the probe failed
 * (callers must then treat membership as UNKNOWN, not as absent).
 */
export async function probeCategoryMembership(
  titles: string[],
  categoryName: string = LIVING_PEOPLE_CATEGORY,
  opts: { signal?: AbortSignal } = {}
): Promise<Set<string> | null> {
  const wanted = titles.filter(Boolean);
  if (wanted.length === 0) return new Set<string>();
  const matches = new Set<string>();
  const category = categoryName.startsWith('Category:') ? categoryName : `Category:${categoryName}`;

  try {
    for (let i = 0; i < wanted.length; i += TITLES_PER_REQUEST) {
      const chunk = wanted.slice(i, i + TITLES_PER_REQUEST);
      const params = new URLSearchParams({
        action: 'query',
        prop: 'categories',
        titles: chunk.join('|'),
        // Hidden tracking categories are exactly the ones that matter here.
        clshow: 'hidden|!hidden',
        clcategories: category,
        format: 'json',
        formatversion: '2',
        redirects: '1',
      });
      const res = await fetchWikimedia(`https://en.wikipedia.org/w/api.php?${params.toString()}`, {
        headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
        signal: opts.signal,
      });
      if (!res.ok) return null;
      const data = await res.json();
      const requestedOf = requestedTitles(data, chunk);
      for (const p of data?.query?.pages || []) {
        if (!p?.title || p.missing) continue;
        if ((p.categories || []).some((c: { title?: string }) => c.title === category)) {
          matches.add(p.title);
          // Answer for the title the caller asked about, not just the canonical
          // page the API redirected it to.
          for (const requested of requestedOf.get(p.title) || []) matches.add(requested);
        }
      }
    }
    return matches;
  } catch {
    return null;
  }
}

/** Convenience: titles confirmed to be in `Category:Living people` & friends. */
export async function probeLivingPeople(
  titles: string[],
  opts: { signal?: AbortSignal } = {}
): Promise<Set<string> | null> {
  const confirmed = new Set<string>();
  let probed = 0;
  for (const category of LIVING_MEMBERSHIP_CATEGORIES) {
    const hits = await probeCategoryMembership(titles, category, opts);
    if (hits === null) continue;
    probed += 1;
    for (const t of hits) confirmed.add(t);
  }
  // Every probe failed → membership is unknown, not "not living".
  if (probed === 0) return null;
  return confirmed;
}

export interface GatherOptions {
  /** Already-known categories (harvest metadata); completeness is asserted. */
  categories?: string[];
  /** Skip the Wikidata call even for person-shaped titles. */
  skipVitality?: boolean;
  signal?: AbortSignal;
  /** Lead text — improves the person-shape heuristic. */
  text?: string;
}

/**
 * Gather the safety signals a publication path must have before it may gate a
 * topic: complete categories, living-person membership, and (for person-shaped
 * titles) Wikidata birth/death years.
 */
export async function gatherSafetySignals(
  title: string,
  opts: GatherOptions = {}
): Promise<SafetySignals> {
  const signals: SafetySignals = {
    ...EMPTY_SIGNALS,
    categories: (opts.categories || []).map((c) => c.toLowerCase()),
    categoriesComplete: Array.isArray(opts.categories) && opts.categories.length > 0,
  };
  const key = title.trim();
  if (!key) return signals;

  // 1. Complete category list when the caller didn't have one.
  if (!signals.categoriesComplete) {
    const fetched = await fetchCompleteCategories([key], { signal: opts.signal });
    const cats = fetched.get(key);
    if (cats && cats.length > 0) {
      signals.categories = cats;
      signals.categoriesComplete = true;
    }
  }

  // 2. Direct membership probe — independent of list completeness.
  const living = await probeLivingPeople([key], { signal: opts.signal });
  if (living && living.has(key)) signals.livingPersonConfirmed = true;

  // 3. Vitality from Wikidata for person-shaped topics (P569 / P570).
  const personShaped =
    looksLikePersonTopic(key, signals.categories, opts.text) ||
    signals.categories.some((c) => /\bliving\b|births?$|deaths?$|\bpeople\b/i.test(c));
  if (!opts.skipVitality && personShaped) {
    const vital = await resolveVitalYears(key, { signal: opts.signal });
    if (vital) {
      signals.birthYear = vital.birthYear;
      signals.deathYear = vital.deathYear;
      signals.personEntity = vital.isPerson;
      signals.vitalityVerified = true;
      signals.qid = vital.qid;
    }
  }
  return signals;
}

/**
 * The one-stop gate every publication path uses. Extends the caller's input
 * with whatever signals are missing (fetching them), then runs the SAME pure
 * `evaluateTopicEligibility` the tests pin — one gate, no bypasses.
 */
export async function assessTopicSafety(
  input: EligibilityInput & { skipVitality?: boolean },
  opts: { strict?: boolean } = {}
): Promise<EligibilityResult & { signals: SafetySignals }> {
  const strict = opts.strict !== false;
  const haveCategories = Array.isArray(input.categories) && input.categories.length > 0;
  const haveVitality = input.birthYear != null || input.deathYear != null;
  const signals =
    haveCategories && haveVitality
      ? {
          ...EMPTY_SIGNALS,
          categories: input.categories!.map((c) => String(c).toLowerCase()),
          categoriesComplete: true,
          livingPersonConfirmed: input.livingPersonConfirmed ?? false,
          birthYear: (input.birthYear as number | null) ?? null,
          deathYear: (input.deathYear as number | null) ?? null,
          personEntity: input.personEntity ?? false,
          vitalityVerified: true,
        }
      : await gatherSafetySignals(input.title, {
          categories: input.categories,
          text: input.text,
          skipVitality: input.skipVitality,
        });

  const result = evaluateTopicEligibility({
    ...input,
    categories: signals.categories.length ? signals.categories : input.categories,
    categoriesComplete: signals.categoriesComplete,
    livingPersonConfirmed: signals.livingPersonConfirmed || input.livingPersonConfirmed === true,
    personEntity: signals.personEntity || input.personEntity === true,
    birthYear: input.birthYear ?? signals.birthYear,
    deathYear: input.deathYear ?? signals.deathYear,
    strictPersonGate: strict,
  });
  return { ...result, signals };
}

/**
 * Batch variant used by the harvest and the archive audit: complete categories
 * + membership probe for many titles in a couple of calls, then the gate per
 * title. Wikidata vitality is only resolved for person-shaped titles.
 */
export async function assessTopicsSafety(
  items: Array<{ title: string; text?: string; categories?: string[]; skipVitality?: boolean }>,
  opts: { strict?: boolean; concurrency?: number; signal?: AbortSignal } = {}
): Promise<Map<string, EligibilityResult & { signals: SafetySignals }>> {
  const out = new Map<string, EligibilityResult & { signals: SafetySignals }>();
  const titles = items.map((i) => i.title).filter(Boolean);
  if (titles.length === 0) return out;

  const [categories, living] = await Promise.all([
    fetchCompleteCategories(titles, { signal: opts.signal }),
    probeLivingPeople(titles, { signal: opts.signal }),
  ]);

  for (const item of items) {
    const key = item.title.trim();
    const cats = (
      item.categories?.length ? item.categories : categories.get(key) || []
    ).map((c) => String(c).toLowerCase());
    const personShaped = looksLikePersonTopic(key, cats, item.text);
    const signals: SafetySignals = {
      ...EMPTY_SIGNALS,
      categories: cats,
      categoriesComplete: categories.has(key) || (item.categories?.length ?? 0) > 0,
      livingPersonConfirmed: living ? living.has(key) : cats.some((c) => /\bliving\b/i.test(c)),
    };
    if (personShaped && item.skipVitality !== true) {
      const vital = await resolveVitalYears(key, { signal: opts.signal });
      if (vital) {
        signals.birthYear = vital.birthYear;
        signals.deathYear = vital.deathYear;
        signals.personEntity = vital.isPerson;
        signals.vitalityVerified = true;
        signals.qid = vital.qid;
      }
    }
    const result = evaluateTopicEligibility({
      title: item.title,
      text: item.text || '',
      categories: signals.categories,
      categoriesComplete: signals.categoriesComplete,
      livingPersonConfirmed: signals.livingPersonConfirmed,
      personEntity: signals.personEntity,
      vitalityVerified: signals.vitalityVerified,
      birthYear: signals.birthYear,
      deathYear: signals.deathYear,
      strictPersonGate: opts.strict !== false,
    });
    out.set(key, { ...result, signals });
  }
  return out;
}

/**
 * The gate the live-topic endpoints run: hydrate the missing signals, judge
 * every title with the SAME pure validator as ingestion, and return the
 * per-title verdict + labels in the wire shape the client expects.
 *
 * Titles with no usable name are rejected (`missing_title`); a title the probe
 * could not resolve is judged with `strictPersonGate` on, so a person-shaped
 * topic with unverifiable vitality never publishes.
 */
export async function gateLiveTopics(
  items: Array<{
    title: string;
    text?: string;
    categories?: string[];
    birthYear?: number | string | null;
    deathYear?: number | string | null;
  }>
): Promise<
  Array<{
    title: string;
    ok: boolean;
    reasons: string[];
    contentNote: string | null;
    disputeLabel: DisputeLabel;
  }>
> {
  const usable = items.filter((i) => i.title);
  const verdicts = await assessTopicsSafety(
    usable.map((i) => ({ title: i.title, text: i.text || '', categories: i.categories })),
    { strict: true }
  );
  const out: Array<{
    title: string;
    ok: boolean;
    reasons: string[];
    contentNote: string | null;
    disputeLabel: DisputeLabel;
  }> = [];
  for (const item of items) {
    if (!item.title) {
      out.push({
        title: '',
        ok: false,
        reasons: ['missing_title'],
        contentNote: null,
        disputeLabel: null,
      });
      continue;
    }
    const v = verdicts.get(item.title.trim());
    // No verdict at all is a reject, never a pass (fail closed).
    const ok = v ? v.ok : false;
    const reasons = v ? v.reasons : ['eligibility_unverified'];
    const cats = v?.signals.categories?.length ? v.signals.categories : item.categories || [];
    out.push({
      title: item.title,
      ok,
      reasons,
      contentNote: v?.contentNote ?? null,
      disputeLabel: detectDisputeLabel(item.title, item.text || '', cats),
    });
  }
  return out;
}
