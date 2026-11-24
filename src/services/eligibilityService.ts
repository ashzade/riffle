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

/** Outcome of one batched safety-gate round trip. */
export interface ServerEligibilityBatch {
  /** Verdicts keyed by normalized title (only for titles the server answered). */
  outcomes: Map<string, ServerEligibilityOutcome>;
  /**
   * True only when the SERVER gate answered. When false, a caller must not
   * publish any live topic: the client-side heuristics are a convenience, not
   * the safety gate, and V1 gap F-03 found the old fail-open behaviour was
   * exactly the condition under which ungated live topics got published.
   */
  verified: boolean;
  /** Why the gate did not answer (`verified: false` only). */
  reason?: string;
}

/** How long a throttled gate may hold a discovery pass, and no longer. */
const ELIGIBILITY_MAX_WAIT_MS = 2_500;

function retryWaitMs(res: Response): number {
  const seconds = Number(res.headers.get('retry-after'));
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, ELIGIBILITY_MAX_WAIT_MS);
  return 750;
}

/**
 * Batch-checks candidate topics against the server safety gate.
 *
 * FAILS CLOSED (V1 vision gap F-03): an unreachable server, a non-2xx, or a
 * title the server did not return a verdict for all mean "not eligible", so
 * client-discovered live topics can never be published ungated.
 *
 * A refusal to answer *right now* (429/503) is waited out once before that, because "the gate is
 * busy" and "the topic is unsafe" look identical to the caller — and both end in no topics.
 */
export async function checkTopicsEligibility(
  items: ServerEligibilityCheck[]
): Promise<ServerEligibilityBatch> {
  if (items.length === 0) return { outcomes: new Map(), verified: true };
  const requested = items.map((i) => normalizeTopicKey(i.title)).filter(Boolean);
  const request = () =>
    fetch('/api/topics/eligibility', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topics: items.slice(0, 25) }),
    });
  try {
    let res = await request();
    if (!res.ok && (res.status === 429 || res.status === 503)) {
      const wait = retryWaitMs(res);
      console.warn(`[Eligibility] Gate is throttling (${res.status}); waiting ${wait}ms and asking once more.`);
      await new Promise((r) => setTimeout(r, wait));
      res = await request();
    }
    if (!res.ok) {
      console.error(`[Eligibility] Safety gate unavailable (HTTP ${res.status}) — live topics blocked.`);
      return { outcomes: new Map(), verified: false, reason: `http_${res.status}` };
    }
    const data = (await res.json()) as { results?: ServerEligibilityOutcome[] };
    const map = new Map<string, ServerEligibilityOutcome>();
    for (const r of data.results ?? []) {
      const key = normalizeTopicKey(r.title);
      if (key) map.set(key, r);
    }
    const missing = requested.filter((k) => !map.has(k));
    if (missing.length > 0) {
      // A partial answer is not a gate: synthesize a reject for every title the
      // server did not judge, so the caller cannot publish it.
      console.warn(`[Eligibility] No verdict for ${missing.length} topic(s) — blocked.`);
      for (const key of missing) {
        map.set(key, {
          title: key,
          ok: false,
          reasons: ['eligibility_unverified'],
          contentNote: null,
          disputeLabel: null,
        });
      }
    }
    return { outcomes: map, verified: true };
  } catch (err) {
    console.error('[Eligibility] Safety gate unreachable — live topics blocked:', err);
    return {
      outcomes: new Map(
        requested.map((key) => [
          key,
          {
            title: key,
            ok: false,
            reasons: ['eligibility_unreachable'],
            contentNote: null,
            disputeLabel: null,
          } as ServerEligibilityOutcome,
        ])
      ),
      verified: false,
      reason: 'unreachable',
    };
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
