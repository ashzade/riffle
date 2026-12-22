/**
 * Feed category cadence (Section 5 variety rule, docs/feed-improvements.md §5):
 * adjacent topics in the feed must belong to DIFFERENT categories — no two
 * "imposter" stories back to back.
 *
 * Shared by the server feed engine (`server/feedEngine.ts`) and the client
 * load-more top-up paths (`App.tsx`) so both sides compare the same key
 * space: the user-visible category (the card header's `topic.category`),
 * normalized so `Category: X`, `X`, `X_Y` and `x y` all compare equal.
 */

import { TOPIC_PICKER_SHORT_LABELS, type NarrativeGroup } from '../data/curationConfig';

/** Normalize a category string to a comparable key (case/spacing/prefix-insensitive). */
export function normalizeCategoryKey(category: string | null | undefined): string {
  if (!category) return 'UNKNOWN';
  const key = category
    .replace(/^category:\s*/i, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return key || 'UNKNOWN';
}

/**
 * The user-visible category of a card — mirrors `transformCardToTopic`
 * (`src/services/feedService.ts`): the Wikipedia parent category (prefix
 * stripped) when present, else the narrative group (underscores → spaces),
 * else the archive default.
 */
export function cardDisplayCategory(
  parentCategory?: string | null,
  narrativeGroup?: string | null
): string {
  const parent = parentCategory?.replace(/^category:\s*/i, '').trim();
  if (parent) return parent;
  if (narrativeGroup) return narrativeGroup.replace(/_/g, ' ');
  return 'Historical Archive';
}

/**
 * Formats a topic's category as a clean reader-facing pill label when no
 * dispute kicker (Legend / Myth / Disputed) is shown. Known narrative-group
 * enums map to their short picker labels; other values strip any `Category:`
 * prefix, replace underscores with spaces, and sentence-case ALL_CAPS strings.
 */
export function formatAssociatedTopicLabel(category?: string | null): string | null {
  if (!category) return null;
  const cleaned = category
    .replace(/^category:\s*/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  const enumKey = cleaned.toUpperCase().replace(/\s+/g, '_') as NarrativeGroup;
  if (Object.prototype.hasOwnProperty.call(TOPIC_PICKER_SHORT_LABELS, enumKey)) {
    return TOPIC_PICKER_SHORT_LABELS[enumKey];
  }
  const looksLikeEnum = cleaned === cleaned.toUpperCase() && /[A-Z]/.test(cleaned);
  if (looksLikeEnum) {
    const lower = cleaned.toLowerCase();
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }
  return cleaned;
}

const EXPLORED_REASON_PREFIX = 'Because you explored ';

/**
 * Formats a feed-reason badge label for readers. Ensures `Because you explored …`
 * never surfaces raw enum strings (e.g. `CULTURAL_LORE` → `Myths & Lore`), even
 * when a cached or legacy reason arrives pre-built.
 */
export function formatFeedReasonLabel(reason: string): string {
  if (!reason.startsWith(EXPLORED_REASON_PREFIX)) return reason;
  const rawTopic = reason.slice(EXPLORED_REASON_PREFIX.length);
  const formatted = formatAssociatedTopicLabel(rawTopic);
  return formatted ? `${EXPLORED_REASON_PREFIX}${formatted}` : reason;
}

interface KeyedItem<T> {
  item: T;
  key: string;
}

/**
 * Reorders `incoming` so no two adjacent entries share a category, given the
 * normalized category key of the entry immediately before the list
 * (`tailKey` — e.g. the last topic already in the feed).
 *
 * Ranking-first: a minimal local repair (forward swap with the first
 * compliant entry) runs to a fixed point; only if a violation still remains
 * does it fall back to a frequency-greedy reorganization (the classic
 * "reorganize string" pass — most-frequent-category-first, ties broken by
 * original order, i.e. rank). Returns a new array; the input is untouched.
 */
export function separateByCategory<T>(
  incoming: T[],
  tailKey: string,
  keyOf: (t: T) => string | null | undefined
): T[] {
  if (incoming.length <= 1) return [...incoming];

  const items: KeyedItem<T>[] = incoming.map((item) => ({
    item,
    key: normalizeCategoryKey(keyOf(item)),
  }));

  // max 1 consecutive: a position violates iff its key equals the previous
  // entry's key (or the tail key at index 0).
  const violatesAt = (arr: KeyedItem<T>[], idx: number): boolean => {
    const prev = idx > 0 ? arr[idx - 1].key : normalizeCategoryKey(tailKey);
    return arr[idx].key === prev;
  };

  // Stage 1 — local repair to a fixed point (minimal disruption).
  for (let pass = 0; pass < items.length + 1; pass++) {
    let progress = false;
    for (let i = 0; i < items.length; i++) {
      if (!violatesAt(items, i)) continue;
      for (let j = i + 1; j < items.length; j++) {
        if (items[j].key !== items[i].key) {
          [items[i], items[j]] = [items[j], items[i]];
          progress = true;
          break;
        }
      }
    }
    if (!progress) break;
  }

  // Stage 2 — frequency-greedy reorganization (only when the local pass
  // couldn't separate, e.g. a batch dominated by one category).
  if (items.some((it, i) => violatesAt(items, i))) {
    const remaining = [...items];
    const out: KeyedItem<T>[] = [];
    let last = normalizeCategoryKey(tailKey);
    while (remaining.length > 0) {
      const counts = new Map<string, number>();
      for (const it of remaining) counts.set(it.key, (counts.get(it.key) ?? 0) + 1);
      let bestIdx = -1;
      let bestCount = -1;
      for (let r = 0; r < remaining.length; r++) {
        const it = remaining[r];
        if (it.key === last) continue;
        const c = counts.get(it.key) ?? 0;
        if (c > bestCount) {
          bestCount = c;
          bestIdx = r;
        }
      }
      if (bestIdx === -1) bestIdx = 0; // unavoidable adjacency
      out.push(remaining.splice(bestIdx, 1)[0]);
      last = out[out.length - 1].key;
    }
    items.length = 0;
    items.push(...out);
  }

  return items.map((it) => it.item);
}
