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

import { NARRATIVE_GROUPS } from '../data/curationConfig';
import type { NarrativeGroup } from '../data/curationConfig';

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