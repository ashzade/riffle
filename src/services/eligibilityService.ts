/**
 * Client → server eligibility parity (Riffle V1 audit, Decision 4).
 *
 * When the server pool is exhausted the client tops the feed up with
 * live Wikipedia discovery. Those client-discovered topics must pass the
 * SAME editorial rules as server-side ingestion — living-person exclusions,
 * sensitive-subject contentNote flags, Legend/Myth/Disputed labels, and the
 * hard safety rejects — so the client batches candidates through the
 * lightweight `POST /api/topics/eligibility` endpoint (the server's single
 * source of truth: evaluateTopicEligibility + detectDisputeLabel).
 */
import { normalizeTopicKey } from '../utils/textCleaner';

export interface ServerEligibilityCheck {
  title: string;
  /** Lead / summary text inspected by the classifiers. */
  text?: string;
  /** Wikipedia category names (when the caller has them). */
  categories?: string[];
}

export interface ServerEligibilityOutcome {
  title: string;
  ok: boolean;
  reasons: string[];
  contentNote: string | null;
  disputeLabel: 'Legend' | 'Disputed' | 'Myth' | null;
}

/**
 * Batch-checks candidate topics against the server safety gate.
 *
 * Returns a map keyed by normalized title, or `null` when the server is
 * unreachable — callers then fall back to their existing client-side
 * heuristics (fail-open: without the server the recommendation feed itself
 * is already unavailable, so discovery must not die with it).
 */
export async function checkTopicsEligibility(
  items: ServerEligibilityCheck[]
): Promise<Map<string, ServerEligibilityOutcome> | null> {
  if (items.length === 0) return new Map();
  try {
    const res = await fetch('/api/topics/eligibility', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topics: items.slice(0, 25) }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { results?: ServerEligibilityOutcome[] };
    const map = new Map<string, ServerEligibilityOutcome>();
    for (const r of data.results ?? []) {
      const key = normalizeTopicKey(r.title);
      if (key) map.set(key, r);
    }
    return map;
  } catch (err) {
    console.warn('[Eligibility] Server eligibility check unavailable, using local heuristics:', err);
    return null;
  }
}

/** Applies the server's contentNote / disputeLabel to a built topic in place. */
export function applyEligibilityLabels(
  topic: { contentNote?: string | null; disputeLabel?: 'Legend' | 'Disputed' | 'Myth' },
  outcome: ServerEligibilityOutcome | undefined
): void {
  if (!outcome) return;
  if (outcome.contentNote) topic.contentNote = outcome.contentNote;
  if (outcome.disputeLabel) topic.disputeLabel = outcome.disputeLabel;
}
