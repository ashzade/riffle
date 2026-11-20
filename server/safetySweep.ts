/**
 * Safety sweep for already-stored archive topics (V1 vision gap F-03).
 *
 * The gate got stricter, but the archive was written by the OLD gate, so the
 * ROWS themselves contain living-person biographies and topics with no stored
 * safety signals. This re-verifies what is already stored:
 *
 *   • a topic that FAILS the gate is soft-RETIRED (`retireTopic`) — never
 *     deleted: shared `/?t=<id>` links keep resolving to the retired landing,
 *     and the topic leaves the serving index immediately;
 *   • a topic that PASSES gets its verified signals written back to
 *     `topics.metadata` (complete categories, vitality, safetyVerified) so the
 *     feed gates it cheaply on every later request without re-fetching
 *     Wikipedia. An unstamped biography is NOT served until this has run for
 *     it — which is why the sweep also runs in the background at boot.
 *
 * Cost control: the category probe is one batched API call per 20 topics, and
 * `vitality: false` skips the per-topic Wikidata lookup entirely (the complete
 * category set alone settles almost every case — `Category:Living people`
 * present blocks, absent from a COMPLETE set serves). Wikidata is only worth
 * it for the residual person-shaped topics whose categories stay inconclusive,
 * which the CLI runs explicitly.
 */
import { getArchiveStore } from './archiveStore.js';
import { SAFETY_SIGNALS_VERSION } from './eligibility.js';
import { assessTopicsSafety } from './wikiSafety.js';
import { invalidateServingIndex } from './servingIndex.js';
import type { ArchiveTopicRow } from './archiveStore.js';

const CHUNK = 20;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SafetySweepResult {
  inspected: number;
  retired: Array<{ id: string; title: string; reasons: string[] }>;
  stamped: number;
  unverified: number;
  applied: boolean;
}

export async function sweepArchiveSafety(
  opts: {
    /** Write the verdicts (retire + stamp)? Default false = report only. */
    apply?: boolean;
    /** Max topics to inspect this run (0 = every candidate). */
    limit?: number;
    /** Re-verify topics that already carry verified signals. */
    all?: boolean;
    /** Pay the per-topic Wikidata P569/P570 lookup for person-shaped titles. */
    vitality?: boolean;
    /** Only sweep these titles. */
    titles?: string[];
    /** Milliseconds between batches (Wikimedia etiquette). */
    delayMs?: number;
    onProgress?: (done: number, total: number) => void;
  } = {}
): Promise<SafetySweepResult> {
  const apply = opts.apply === true;
  const store = getArchiveStore();
  const wanted = opts.titles?.length ? new Set(opts.titles.map((t) => t.trim().toLowerCase())) : null;
  const candidates = store
    .getActiveTopics()
    .filter(
      (t: ArchiveTopicRow) =>
        (!wanted || wanted.has(t.title.trim().toLowerCase())) &&
        (opts.all || t.safetyVerified !== true || (t.categories?.length ?? 0) === 0)
    )
    .slice(0, opts.limit && opts.limit > 0 ? opts.limit : undefined);

  const out: SafetySweepResult = { inspected: 0, retired: [], stamped: 0, unverified: 0, applied: apply };
  if (candidates.length === 0) return out;

  for (let i = 0; i < candidates.length; i += CHUNK) {
    const chunk = candidates.slice(i, i + CHUNK);
    let verdicts: Awaited<ReturnType<typeof assessTopicsSafety>>;
    try {
      verdicts = await assessTopicsSafety(
        chunk.map((t) => ({
          title: t.title,
          text: t.extract || '',
          // NOT t.categories: those are the signals under audit (pre-F-03 rows
          // hold a list truncated to 20). The sweep exists to replace them.
          skipVitality: opts.vitality !== true,
        })),
        { strict: true }
      );
    } catch (err) {
      console.warn(`[SafetySweep] probe failed for a batch of ${chunk.length}:`, (err as Error)?.message);
      out.unverified += chunk.length;
      continue;
    }
    for (const row of chunk) {
      out.inspected += 1;
      const v = verdicts.get(row.title.trim());
      if (!v) {
        out.unverified += 1;
        continue;
      }
      if (!v.ok) {
        out.retired.push({ id: row.id, title: row.title, reasons: v.reasons });
        console.warn(`[SafetySweep] ${apply ? 'retiring' : 'would retire'} "${row.title}": ${v.reasons.join(', ')}`);
        if (apply) await store.retireTopic(row.id, 'safety_sweep').catch(() => {});
        continue;
      }
      if (!apply) {
        out.stamped += 1;
        continue;
      }
      await store
        .stampSafetySignals(row.id, {
          categories: v.signals.categories,
          safetyVerified: v.signals.categoriesComplete || v.signals.vitalityVerified,
          safetySignalsVersion: SAFETY_SIGNALS_VERSION,
          vitalityVerified: v.signals.vitalityVerified,
          birthYear: v.signals.birthYear,
          deathYear: v.signals.deathYear,
          personEntity: v.signals.personEntity,
          safetyVerdict: { ok: true, reasons: [], checkedAt: new Date().toISOString() },
        })
        .catch(() => {});
      out.stamped += 1;
    }
    opts.onProgress?.(Math.min(i + CHUNK, candidates.length), candidates.length);
    if (i + CHUNK < candidates.length) await sleep(opts.delayMs ?? 250);
  }

  if (apply) invalidateServingIndex();
  return out;
}

/**
 * Undo the safety sweep's false positives (V1 gap F-03).
 *
 * Only topics retired BY THE SWEEP (`metadata.retiredReason = 'safety_sweep'`)
 * are considered — a curator or dedupe retirement is never touched — and only
 * ones the CURRENT gate admits come back. Run this after any change to the
 * gate, so tightening a rule can also release what an earlier, sloppier version
 * of it wrongly hid.
 */
export async function restoreSweepRetirements(
  opts: {
    apply?: boolean;
    limit?: number;
    vitality?: boolean;
    delayMs?: number;
    /**
     * Also consider retirements recorded WITHOUT a reason — the sweep wrote no
     * audit trail before `retireTopic(id, reason)` existed, so a gate that got
     * tighter afterwards could otherwise never release its own false positives.
     */
    includeUnmarkedSince?: number;
    /**
     * Restrict the unmarked candidates to these titles. Retirements made by a
     * curator or the dedupe pass look identical in the row (no reason field),
     * so an operator has to say which ones the SWEEP is responsible for rather
     * than guessing from a time window.
     */
    titles?: string[];
  } = {}
): Promise<{ inspected: number; restored: Array<{ id: string; title: string }>; applied: boolean }> {
  const apply = opts.apply === true;
  const store = getArchiveStore();
  const marked = store.getRetiredTopics('safety_sweep');
  const wantedTitles = opts.titles?.length
    ? new Set(opts.titles.map((t) => t.trim().toLowerCase()))
    : null;
  const unmarked =
    opts.includeUnmarkedSince && opts.includeUnmarkedSince > 0
      ? store
          .getRetiredTopics()
          .filter(
            (t) => !wantedTitles || wantedTitles.has(t.title.trim().toLowerCase())
          )
          .filter(
            (t) =>
              !t.retiredReason &&
              t.retiredAt !== null &&
              t.retiredAt >= Date.now() - opts.includeUnmarkedSince! * 3_600_000
          )
      : [];
  const seen = new Set<string>();
  const retired = [...marked, ...unmarked]
    .filter((t) => (seen.has(t.id) ? false : seen.add(t.id)))
    .slice(0, opts.limit && opts.limit > 0 ? opts.limit : 200);
  const out = { inspected: 0, restored: [] as Array<{ id: string; title: string }>, applied: apply };
  if (retired.length === 0) return out;

  for (let i = 0; i < retired.length; i += CHUNK) {
    const chunk = retired.slice(i, i + CHUNK);
    let verdicts: Awaited<ReturnType<typeof assessTopicsSafety>>;
    try {
      verdicts = await assessTopicsSafety(
        chunk.map((t) => ({
          title: t.title,
          text: t.extract || '',
          skipVitality: opts.vitality !== true,
        })),
        { strict: true }
      );
    } catch {
      out.inspected += chunk.length;
      continue;
    }
    for (const row of chunk) {
      out.inspected += 1;
      const v = verdicts.get(row.title.trim());
      if (v?.ok) {
        out.restored.push({ id: row.id, title: row.title });
        console.log(`[SafetySweep] ${apply ? 'restoring' : 'would restore'} "${row.title}" (current gate admits it)`);
        if (apply) await store.restoreTopic(row.id).catch(() => {});
      }
    }
    if (i + CHUNK < retired.length) await sleep(opts.delayMs ?? 250);
  }
  if (apply) invalidateServingIndex();
  return out;
}
