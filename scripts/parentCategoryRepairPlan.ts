/**
 * parentCategory repair planning core — e12s02 Phase A + Phase B (ADR-0013, decision D12).
 *
 * Pure module: no I/O, no DB, no fs, no env. ONE implementation shared by
 * scripts/parentCategoryRepair.ts (the dry-run/apply driver) and
 * tests/parentCategoryRepairPlan.test.ts, so the dry-run report and the
 * --apply write loop are computed from the same deterministic plan.
 *
 * Phase A (default, unchanged): classification and repair decisions come from
 * scripts/parentCategoryClassify.ts. Mechanical classes only — editorial
 * candidates are skipped and counted for the owner-approval gate.
 *
 * Phase B (opt-in): when the caller passes `--map` entries (an owner-approved
 * editorial mapping table — an external, committed JSON file, see
 * scripts/parentCategoryEditorialMap.json), an editorial-candidate member
 * whose (group, parent) exactly hits a map entry is planned as
 * `{action: 'set-map', value: <to>}` instead of being skipped. This module
 * deliberately contains NO mapping table of its own (Phase A invariant): the
 * table is data, parsed strictly by parseEditorialMapJson() and passed in.
 *
 * Validation rules (Phase B brief, task 2 — fail loudly, zero writes on any
 * problem):
 *  - top level is a JSON object; `mappings` is an array;
 *  - each entry requires `decision`, `group`, `from` (non-empty strings)
 *    and `to` (a string starting with `Category:`);
 *  - `cards` is optional and must be a non-negative integer;
 *  - unknown keys within an entry are errors;
 *  - duplicate (group, from) pairs are errors.
 * No group-scoped canonicalization validation of `to` is performed — the
 * approved table intentionally includes targets that are canonical in other
 * groups (e.g. M3); name existence was verified at table-authoring time.
 */

import { classifyParent, planParentRepair, type ParentClass } from './parentCategoryClassify.ts';

// ---------------------------------------------------------------------------
// Editorial map (--map file) — types + strict validation
// ---------------------------------------------------------------------------

export interface EditorialMapEntry {
  /** Owner's decision id (M1–M9) that sanctioned this mapping. */
  decision: string;
  /** Card's narrative group — exact, case-sensitive match against the member's group. */
  group: string;
  /** Current `metadata.parentCategory` — exact, case-sensitive match against the member's parent. */
  from: string;
  /** New `metadata.parentCategory` — must start with `Category:`. */
  to: string;
  /** Audit snapshot card count for this pair (dry-run reporting only; may drift). */
  cards?: number;
}

const ENTRY_KEYS: readonly string[] = ['decision', 'group', 'from', 'to', 'cards'];
const REQUIRED_STRING_KEYS: readonly ('decision' | 'group' | 'from')[] = ['decision', 'group', 'from'];

/**
 * Parse + strictly validate the contents of an editorial map JSON file.
 * Throws ONE Error listing every problem found, so a bad table fails loudly
 * before any write can happen (caller exits 1 with zero writes).
 */
export function parseEditorialMapJson(text: string): EditorialMapEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`editorial map is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('editorial map top level must be a JSON object');
  }
  const mappings = (parsed as { mappings?: unknown }).mappings;
  if (!Array.isArray(mappings)) {
    throw new Error('editorial map must contain a "mappings" array');
  }

  const problems: string[] = [];
  const entries: EditorialMapEntry[] = [];
  const seenPairs = new Map<string, number>();

  mappings.forEach((raw: unknown, index: number) => {
    const where = `mappings[${index}]`;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      problems.push(`${where}: entry must be a JSON object`);
      return;
    }
    const record = raw as Record<string, unknown>;
    const entryProblems: string[] = [];

    for (const key of Object.keys(record)) {
      if (!ENTRY_KEYS.includes(key)) entryProblems.push(`${where}: unknown key "${key}"`);
    }
    for (const key of REQUIRED_STRING_KEYS) {
      const value = record[key];
      if (typeof value !== 'string' || value.length === 0) {
        entryProblems.push(`${where}: "${key}" must be a non-empty string`);
      }
    }
    const to = record.to;
    if (typeof to !== 'string' || !to.startsWith('Category:')) {
      entryProblems.push(`${where}: "to" must be a string starting with "Category:"`);
    }
    if (record.cards !== undefined) {
      const cards = record.cards;
      if (typeof cards !== 'number' || !Number.isInteger(cards) || cards < 0) {
        entryProblems.push(`${where}: "cards" must be a non-negative integer`);
      }
    }

    // Duplicate (group, from) detection — only when both halves are valid
    // strings, so a malformed entry cannot mask the real problem.
    const group = record.group;
    const from = record.from;
    if (
      typeof group === 'string' && group.length > 0 &&
      typeof from === 'string' && from.length > 0
    ) {
      const pairKey = `${group}\u0000${from}`;
      const previous = seenPairs.get(pairKey);
      if (previous !== undefined) {
        entryProblems.push(
          `${where}: duplicate (group, from) pair "${group}" / "${from}" — first seen at mappings[${previous}]`
        );
      } else {
        seenPairs.set(pairKey, index);
      }
    }

    if (entryProblems.length > 0) {
      problems.push(...entryProblems);
      return;
    }
    const entry: EditorialMapEntry = {
      decision: record.decision as string,
      group: group as string,
      from: from as string,
      to: to as string,
    };
    if (record.cards !== undefined) entry.cards = record.cards as number;
    entries.push(entry);
  });

  if (problems.length > 0) {
    throw new Error(
      `editorial map failed validation (${problems.length} problem${problems.length === 1 ? '' : 's'}):\n  - ${problems.join('\n  - ')}`
    );
  }
  return entries;
}

/**
 * Exact, case-sensitive (group, parent) lookup against the map. Absent or
 * null `mapEntries` (Phase A default — no `--map`) never matches, which is
 * what keeps the no-`--map` path byte-identical to Phase A.
 */
export function findEditorialMapEntry(
  mapEntries: readonly EditorialMapEntry[] | null | undefined,
  group: string | null | undefined,
  parent: string | null | undefined
): EditorialMapEntry | undefined {
  if (mapEntries === undefined || mapEntries === null) return undefined;
  if (typeof group !== 'string' || typeof parent !== 'string') return undefined;
  return mapEntries.find((entry) => entry.group === group && entry.from === parent);
}

// ---------------------------------------------------------------------------
// Planning core — the Phase A loop plus the Phase B map branch
// ---------------------------------------------------------------------------

export interface ServingMember {
  id: string;
  group: string | null;
  parent: string | null;
  from: 'pool' | 'archive';
}

export interface PlannedChange {
  id: string;
  group: string | null;
  parent: string | null;
  klass: ParentClass;
  /** 'set-map' is Phase B only: the owner-approved editorial value from --map. */
  action: 'reprefix' | 'set-group' | 'set-map';
  value: string;
  from: 'pool' | 'archive';
}

export interface PairAgg {
  group: string | null;
  parent: string | null;
  count: number;
  klass: ParentClass;
  planned: number;
}

export interface SkippedPairAgg {
  group: string | null;
  parent: string | null;
  count: number;
}

export interface RepairPlanResult {
  /** Planned changes, deterministically sorted by (group, parent, id). */
  planned: PlannedChange[];
  pairMap: Map<string, PairAgg>;
  editorialSkipped: Map<string, SkippedPairAgg>;
  poolOnlyNoRow: number;
  noAction: number;
}

/** Pair-map key: null-safe, collision-free (NUL separator cannot occur in group/parent). */
function pairKey(group: string | null, parent: string | null): string {
  return `${group ?? ''}\u0000${parent ?? ''}`;
}

/**
 * Build the full repair plan for one serving set. Pure: the same inputs
 * always produce the same plan, so the dry-run report and the --apply write
 * loop (which both consume this result) can never disagree.
 *
 * `mapEntries` is the validated --map table, or null/undefined for the Phase A
 * default. When absent, the map branch below is inert and the output is
 * byte-identical to the pre-Phase-B planner.
 */
export function planRepairs(
  members: readonly ServingMember[],
  activeRowIds: ReadonlySet<string>,
  mapEntries?: readonly EditorialMapEntry[] | null
): RepairPlanResult {
  const pairMap = new Map<string, PairAgg>();
  const planned: PlannedChange[] = [];
  const editorialSkipped = new Map<string, SkippedPairAgg>();
  let poolOnlyNoRow = 0;
  let noAction = 0;

  for (const m of members) {
    const klass = classifyParent({ group: m.group, parent: m.parent });
    const key = pairKey(m.group, m.parent);
    const existing = pairMap.get(key);
    if (existing) existing.count += 1;
    else pairMap.set(key, { group: m.group, parent: m.parent, count: 1, klass, planned: 0 });

    // Repair writes to the topics table; pool-only cards without an active
    // archive row have nowhere to write (data/ is never written by this story).
    if (m.from === 'pool' && !activeRowIds.has(m.id)) {
      poolOnlyNoRow += 1;
      continue;
    }

    const plan = planParentRepair({ group: m.group, parent: m.parent });
    if (plan === null) {
      noAction += 1;
      continue;
    }
    if (plan.action === 'skip') {
      // Phase B: with an approved table in play, an editorial candidate whose
      // (group, parent) hits a map entry is planned as set-map instead of
      // skipped. Without --map (mapEntries null/undefined) this is inert.
      const entry = findEditorialMapEntry(mapEntries, m.group, m.parent);
      if (entry !== undefined) {
        planned.push({
          id: m.id,
          group: m.group,
          parent: m.parent,
          klass,
          action: 'set-map',
          value: entry.to,
          from: m.from,
        });
        pairMap.get(key)!.planned += 1;
        continue;
      }
      const e = editorialSkipped.get(key);
      if (e) e.count += 1;
      else editorialSkipped.set(key, { group: m.group, parent: m.parent, count: 1 });
      continue;
    }
    planned.push({
      id: m.id,
      group: m.group,
      parent: m.parent,
      klass,
      action: plan.action,
      value: plan.value as string,
      from: m.from,
    });
    pairMap.get(key)!.planned += 1;
  }

  // Deterministic order for review + apply (group, parent, id).
  planned.sort(
    (a, b) =>
      (a.group ?? '').localeCompare(b.group ?? '') ||
      (a.parent ?? '').localeCompare(b.parent ?? '') ||
      a.id.localeCompare(b.id)
  );

  return { planned, pairMap, editorialSkipped, poolOnlyNoRow, noAction };
}
