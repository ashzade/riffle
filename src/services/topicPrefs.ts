/**
 * Client-side topic preferences store (ADR-0013, plan §5.1/§5.3).
 *
 * Persists the reader's topic selection in localStorage under `riffle:topic_prefs`.
 * The persisted shape is wire-compatible with the server's `TopicFilter` contract
 * (server/types.ts:552) and with a future device-scoped server prefs table (D3).
 *
 * Normalization rules (plan §5.1, pinned in tests/e12s03TopicPrefs.test.ts):
 * - All-picked → unrefined: if `categories[g]` contains every category of
 *   `DISCOVERY_CATEGORIES[g]`, drop the entry (the group serves unrefined).
 * - Unknown stored names ignored: drop category names not in `DISCOVERY_CATEGORIES[g]`;
 *   drop group names not in `NARRATIVE_GROUPS`.
 * - None-left → unrefined: after dropping unknowns, an empty list drops the entry.
 * - `{ groups: [] }` is a valid record (explicit show-everything, D8) — preserve as-is.
 *
 * The monotonic version counter is IN-MEMORY only (never persisted) so the stored
 * shape stays wire-clean. Version increments on every save; feedService uses it to
 * detect and discard stale responses (plan §5.4 race rules).
 */

import { getFeedConfig } from '../config/feedConfig';
import { NARRATIVE_GROUPS, DISCOVERY_CATEGORIES } from '../data/curationConfig';
import type { NarrativeGroup } from '../data/curationConfig';

/**
 * Client-side mirror of the server's TopicFilter wire contract (server/types.ts:552).
 * Structurally identical; the client is self-contained (src/ never imports from server/).
 *
 * Wire-compatibility requirement (ADR-0013 D3): the persisted shape must stay
 * compatible with a future server prefs table (device-scoped sync is out of scope
 * for e12 but the shape is designed to migrate cleanly).
 */
export interface TopicFilter {
  /** Selected narrative groups. `[]` = no filter (show everything). */
  groups: NarrativeGroup[];
  /** Per-group refined sub-topic picks. A group with no entry (or `[]`) = ALL of
   * its discovery categories. Refined picks are canonical `DISCOVERY_CATEGORIES` names. */
  categories?: Partial<Record<NarrativeGroup, string[]>>;
}

const STORAGE_KEY = 'riffle:topic_prefs';

/**
 * In-memory monotonic version counter (never persisted). Starts at 0, increments
 * by 1 on every save. feedService captures this at request start and discards
 * responses whose version is older (plan §5.4 stale-response protection).
 */
let topicFilterVersion = 0;

/**
 * Subscriber callbacks notified on every save. feedService subscribes at module
 * load to abort in-flight requests when prefs change (plan §5.4 race rules).
 */
const topicFilterSubscribers = new Set<() => void>();

/**
 * Overlay suppression state (in-memory, not persisted). e12s04/e12s05 will drive
 * this from the picker/editor/end-of-picks UI. When true, feedService suppresses
 * all `/api/feed` fetches and impression logging (ADR-0013 D10, plan §5.4).
 */
let topicOverlayOpen = false;

/**
 * Normalize a raw TopicFilter (from localStorage or user input) according to the
 * staleness rules (plan §5.1). Returns null if the input is invalid or corrupt.
 *
 * Normalization:
 * - Drop group names not in NARRATIVE_GROUPS.
 * - Drop category names not in DISCOVERY_CATEGORIES[g] for each group.
 * - If a group's category list becomes empty after dropping unknowns, drop the entry.
 * - If a group's category list equals the full DISCOVERY_CATEGORIES[g], drop the entry
 *   (all-picked → unrefined; future categories auto-include).
 * - Preserve `{ groups: [] }` as-is (explicit show-everything).
 */
function normalizeTopicFilter(raw: unknown): TopicFilter | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.groups)) {
    return null;
  }

  // Drop unknown group names.
  const validGroupSet = new Set<string>(NARRATIVE_GROUPS);
  const groups = obj.groups.filter(
    (g): g is NarrativeGroup => typeof g === 'string' && validGroupSet.has(g)
  );

  // `{ groups: [] }` is a valid record (show-everything) — preserve as-is.
  if (groups.length === 0) {
    return { groups: [] };
  }

  // Process categories if present.
  const categories: Partial<Record<NarrativeGroup, string[]>> = {};
  if (obj.categories && typeof obj.categories === 'object' && !Array.isArray(obj.categories)) {
    const catObj = obj.categories as Record<string, unknown>;

    for (const group of groups) {
      const rawPicks = catObj[group];
      if (!Array.isArray(rawPicks)) {
        continue;
      }

      // Drop unknown category names for this group.
      const validCatSet = new Set(DISCOVERY_CATEGORIES[group]);
      const validPicks = rawPicks.filter(
        (p): p is string => typeof p === 'string' && validCatSet.has(p)
      );

      // None-left → drop the entry (group serves unrefined).
      if (validPicks.length === 0) {
        continue;
      }

      // All-picked → drop the entry (group serves unrefined; future categories auto-include).
      const fullCategoryList = DISCOVERY_CATEGORIES[group];
      const isAllPicked =
        validPicks.length === fullCategoryList.length &&
        fullCategoryList.every((cat) => validPicks.includes(cat));
      if (isAllPicked) {
        continue;
      }

      categories[group] = validPicks;
    }
  }

  // Only include categories if at least one group has refined picks.
  const hasCategories = Object.keys(categories).length > 0;
  return hasCategories ? { groups, categories } : { groups };
}

/**
 * Load the persisted topic filter from localStorage. Returns null if the key is
 * absent (new user) or the stored JSON is corrupt. Runs §5.1 normalization on load.
 *
 * Never throws (visitMeta pattern): corrupt JSON → treated as absent (null).
 */
export function loadTopicFilter(): TopicFilter | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    return normalizeTopicFilter(parsed);
  } catch {
    // Storage unavailable (private browsing / quota) or corrupt JSON — treat as absent.
    return null;
  }
}

/**
 * Save a topic filter to localStorage. Normalizes the input, persists it, bumps
 * the in-memory version counter, and notifies subscribers. Returns the normalized
 * record (which may differ from the input if normalization dropped entries).
 *
 * Subscribers (feedService) use the version bump + notification to abort in-flight
 * requests and refetch with the new filter (plan §5.4 race rules).
 */
export function saveTopicFilter(prefs: TopicFilter): TopicFilter {
  const normalized = normalizeTopicFilter(prefs) ?? { groups: [] };

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Storage unavailable (private browsing / quota) — still bump version and notify
    // so feedService can refetch with the in-memory prefs (best-effort persistence).
  }

  topicFilterVersion += 1;

  // Notify subscribers (feedService aborts in-flight requests on notification).
  for (const callback of topicFilterSubscribers) {
    try {
      callback();
    } catch {
      // Subscriber error — don't let it break the save flow.
    }
  }

  return normalized;
}

/**
 * Get the current in-memory version counter. feedService captures this at request
 * start and discards responses whose version is older (plan §5.4 stale-response
 * protection). Never persisted — a page reload resets it to 0.
 */
export function getTopicFilterVersion(): number {
  return topicFilterVersion;
}

/**
 * Subscribe to topic filter changes. Returns an unsubscribe function.
 *
 * feedService subscribes at module load to abort in-flight requests when prefs
 * change (plan §5.4 race rules). e12s04/e12s05 will subscribe to refetch the feed
 * after the user saves new prefs.
 */
export function onTopicFilterChange(cb: () => void): () => void {
  topicFilterSubscribers.add(cb);
  return () => {
    topicFilterSubscribers.delete(cb);
  };
}

/**
 * Check if topic onboarding is needed (plan §5.5.3). True only when the
 * FF_TOPIC_ONBOARDING flag is ON and the `riffle:topic_prefs` key is absent
 * (new user who hasn't seen the picker yet). Flag OFF → always false (zero
 * behavior change).
 *
 * SKIP writes `{ groups: [] }` so the key exists → returning users are never
 * re-prompted. The flag is read at call time (flags sync from the server after
 * boot), same as the feedService gates.
 */
export function needsTopicOnboarding(): boolean {
  if (!getFeedConfig().flags.topicOnboarding) return false;
  return loadTopicFilter() === null;
}

/**
 * Set the overlay suppression state (in-memory, not persisted). When true,
 * feedService suppresses all `/api/feed` fetches and impression logging
 * (ADR-0013 D10, plan §5.4).
 *
 * e12s04/e12s05 will drive this from the picker/editor/end-of-picks UI.
 */
export function setTopicOverlayOpen(open: boolean): void {
  topicOverlayOpen = open;
}

/**
 * Get the current overlay suppression state. feedService checks this before
 * fetching or logging impressions (ADR-0013 D10, plan §5.4).
 */
export function isTopicOverlayOpen(): boolean {
  return topicOverlayOpen;
}