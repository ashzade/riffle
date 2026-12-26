/**
 * topicCatalog — client fetch for the serving-groups catalog
 * (ADR-0013 D11 / §5.7; story e12s04).
 *
 * The picker's grid is data-driven: only groups the serving set can
 * actually deliver (≥1 card) are offered. This module fetches that list
 * from `/api/topics/serving-groups` and normalises it.
 *
 * Fail-open contract (decision D-b): ANY failure — network error, non-2xx,
 * malformed body, or an empty/unknown result — returns null, and the
 * caller (TopicPicker via resolveVisibleGroups) falls back to the full
 * taxonomy. The picker must never be blocked or emptied by a catalog
 * problem; showing a group that later turns out empty is recoverable,
 * showing nothing is not.
 */

import { DISCOVERY_CATEGORIES, NARRATIVE_GROUPS } from '../data/curationConfig';
import type { NarrativeGroup } from '../data/curationConfig';
import { getDeviceToken } from './telemetryService';

export interface RankedTopicCatalog {
  groups: NarrativeGroup[];
  categories: Partial<Record<NarrativeGroup, string[]>>;
}

const isNarrativeGroup = (value: unknown): value is NarrativeGroup =>
  typeof value === 'string' &&
  (NARRATIVE_GROUPS as readonly string[]).includes(value);

/**
 * Fetch the groups the serving set can deliver right now, in taxonomy
 * order. Returns null on any failure or empty result (fail-open, D-b);
 * unknown group names are dropped (staleness rule).
 */
export async function fetchServingGroups(): Promise<NarrativeGroup[] | null> {
  try {
    const res = await fetch('/api/topics/serving-groups');
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (
      typeof data !== 'object' ||
      data === null ||
      !Array.isArray((data as { groupsWithCards?: unknown }).groupsWithCards)
    ) {
      return null;
    }
    const raw = (data as { groupsWithCards: unknown[] }).groupsWithCards;
    // Catalog order, deduped, unknown names dropped.
    const known = NARRATIVE_GROUPS.filter(
      (group) => raw.some((entry) => isNarrativeGroup(entry) && entry === group)
    );
    return known.length > 0 ? known : null;
  } catch {
    return null;
  }
}

/**
 * Fetch the ranked group & subcategory catalog from `/api/topics/ranked-catalog`.
 * Strictly validates every group/category against local allowlists and preserves
 * the server's ranked order without exposing any numeric scores. Fails open
 * to `null` on any error or empty result.
 */
export async function fetchRankedCatalog(): Promise<RankedTopicCatalog | null> {
  try {
    const token = getDeviceToken();
    const res = await fetch('/api/topics/ranked-catalog', {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (typeof data !== 'object' || data === null) return null;

    const rawGroups = (data as { groups?: unknown }).groups;
    if (!Array.isArray(rawGroups)) return null;

    const seenGroups = new Set<NarrativeGroup>();
    const groups: NarrativeGroup[] = [];
    for (const entry of rawGroups) {
      if (isNarrativeGroup(entry) && !seenGroups.has(entry)) {
        seenGroups.add(entry);
        groups.push(entry);
      }
    }
    if (groups.length === 0) return null;

    const rawCategories = (data as { categories?: unknown }).categories;
    const categories: Partial<Record<NarrativeGroup, string[]>> = {};
    if (typeof rawCategories === 'object' && rawCategories !== null) {
      for (const group of groups) {
        const list = (rawCategories as Record<string, unknown>)[group];
        if (!Array.isArray(list)) continue;
        const allowed = new Set<string>(DISCOVERY_CATEGORIES[group]);
        const seenCats = new Set<string>();
        const ordered: string[] = [];
        for (const cat of list) {
          if (typeof cat === 'string' && allowed.has(cat) && !seenCats.has(cat)) {
            seenCats.add(cat);
            ordered.push(cat);
          }
        }
        if (ordered.length > 0) {
          categories[group] = ordered;
        }
      }
    }

    return { groups, categories };
  } catch {
    return null;
  }
}