/**
 * ADR-0005 source-revision provenance (reader side).
 *
 * A pipeline-sourced card records the exact source-article revision it was cut from in
 * `metadata.sourceRevisionId` (stamped by the deck bridge). This helper turns that record into
 * the reader-facing oldid permalink — `<wiki host>/w/index.php?oldid=<revision_id>` — the one
 * Wikipedia URL shape that shows the article exactly as the deck's author saw it.
 *
 * The link is a reader affordance only (phase-0 guardrail #1, ADR-0003): callers must render it
 * as a plain anchor and never feed a click on it into any ranking signal.
 */

/** The Wikipedia-family hosts a revision permalink is meaningful for. */
const WIKI_HOST = /(^|\.)wikipedia\.org$/i;

/**
 * The oldid permalink for a card's source revision, or null when the affordance has nothing
 * honest to show (no revision recorded, no source URL, unparseable URL, or a non-Wikipedia
 * source — a revision id is a Wikipedia construct, so no other host's URL shape is invented).
 */
export function sourceRevisionUrl(
  sourceUrl: string | undefined,
  revisionId: string | undefined
): string | null {
  if (!revisionId || !sourceUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    return null;
  }
  if (!WIKI_HOST.test(parsed.hostname)) return null;
  return `${parsed.origin}/w/index.php?oldid=${encodeURIComponent(revisionId)}`;
}