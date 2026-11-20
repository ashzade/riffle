/**
 * Archive health report (docs/v2/phase_7).
 *
 * One command answers "is the archive launch-ready?":
 *
 *   npm run archive:stats
 *
 * Reports:
 *   - size: total / active / retired, distance to the 1,000-topic floor
 *   - decks: topics with slides, topics with a full 7+ slide deck
 *   - depth: chapters, related-topic graph (3+), dispute labels, contentNote tier
 *   - hygiene: duplicate-title groups (normalizeTopicKey — the app's dedupe
 *     key, so "The X" / "x!" are one group); hooks over the ≤45-word cap
 *   - safety: active topics re-run through the FULL hydrated Phase 2 gate —
 *     complete categories, the `Category:Living people` membership probe and
 *     Wikidata P569/P570 for person-shaped titles (V1 gap F-03; the old scan
 *     passed `categories: []` and so could never see a living person).
 *     Violations are reported, never auto-retired, so a false positive gets
 *     human review. `--fast` skips the network and says so.
 *   - serving: how many topics the feed can actually put in front of a reader
 *     (V1 gap F-01): active + decked to the 5-fact floor + past the gate, and
 *     why the rest are excluded (undocked / safety / unverified).
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

const { pool } = await import('../src/db/index.ts');
const { normalizeTopicKey } = await import('../src/utils/textCleaner.ts');
const { assessTopicsSafety } = await import('../server/wikiSafety.ts');
const { evaluateTopicEligibility } = await import('../server/eligibility.ts');
const { getArchiveStore } = await import('../server/archiveStore.ts');
const { getCardsInPool } = await import('../server/contentPool.ts');
const { getServingStats } = await import('../server/servingIndex.ts');

if (!pool) {
  console.error('[Stats] DB disabled (no SQL_HOST) — nothing to report.');
  process.exit(1);
}

const q = (sql: string) => pool.query(sql).then((r) => r.rows as Record<string, any>[]);

const [total, active, retired, withSlides, full7, chap, rel, withContentNote] = await Promise.all([
  q(`SELECT COUNT(*)::int n FROM topics`),
  q(`SELECT COUNT(*)::int n FROM topics WHERE retired_at IS NULL`),
  q(`SELECT COUNT(*)::int n FROM topics WHERE retired_at IS NOT NULL`),
  q(`SELECT COUNT(DISTINCT topic_id)::int n FROM topic_cards`),
  q(`SELECT COUNT(*)::int n FROM (SELECT topic_id FROM topic_cards GROUP BY topic_id HAVING COUNT(*) >= 7) t`),
  q(`SELECT COUNT(DISTINCT topic_id)::int n FROM topic_chapters`),
  q(`SELECT COUNT(*)::int n FROM topics WHERE retired_at IS NULL AND COALESCE(cardinality(related_topic_ids), 0) >= 3`),
  q(`SELECT COUNT(*)::int n FROM topics WHERE retired_at IS NULL AND content_note IS NOT NULL`),
]);

const rows = await pool
  .query(
    `SELECT t.id, t.title, t.category, t.extract, t.dispute_label,
            (SELECT COUNT(*) FROM topic_cards c WHERE c.topic_id = t.id) n_cards,
            (SELECT COUNT(*) FROM topic_chapters ch WHERE ch.topic_id = t.id) n_chap
     FROM topics t WHERE t.retired_at IS NULL ORDER BY t.title`
  )
  .then((r) => r.rows as Record<string, any>[]);

// Duplicate-title groups under the APP's dedupe key (article-stripping).
const groups = new Map<string, string[]>();
for (const r of rows) {
  const k = normalizeTopicKey(String(r.title));
  if (!k) continue;
  const list = groups.get(k) || [];
  list.push(r.title);
  groups.set(k, list);
}
const dupeGroups = [...groups.entries()].filter(([, list]) => list.length > 1);

// Safety re-scan (V1 vision gap F-03).
//
// The old audit called the gate with `categories: []`, which made the
// living-person rule structurally unable to fire — `safety violations=0` was a
// false green while living biographies sat in the archive. The scan now
// hydrates each topic's REAL signals: complete (paginated) category lists, a
// direct `Category:Living people` membership probe, and Wikidata P569/P570 for
// person-shaped titles. Pass --fast to skip the network and report the
// lead-text scan only (labelled as such, never as a clean bill).
const FAST = process.argv.includes('--fast');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const safetyFlags: { title: string; reasons: string[] }[] = [];
let safetyInspected = 0;
let safetyUnverified = 0;

if (FAST) {
  for (const r of rows) {
    safetyInspected += 1;
    const res = evaluateTopicEligibility({
      title: String(r.title),
      text: String(r.extract || ''),
      categories: [],
      categoriesComplete: false,
      strictPersonGate: true,
    });
    if (!res.ok) safetyFlags.push({ title: String(r.title), reasons: res.reasons });
  }
} else {
  const CH = 20;
  for (let i = 0; i < rows.length; i += CH) {
    const chunk = rows.slice(i, i + CH);
    let verdicts: Awaited<ReturnType<typeof assessTopicsSafety>>;
    try {
      verdicts = await assessTopicsSafety(
        chunk.map((r) => ({ title: String(r.title), text: String(r.extract || '') })),
        { strict: true }
      );
    } catch (err) {
      console.warn(`[Stats] safety probe failed for a chunk:`, (err as Error)?.message);
      safetyUnverified += chunk.length;
      continue;
    }
    for (const r of chunk) {
      safetyInspected += 1;
      const v = verdicts.get(String(r.title).trim());
      if (!v) {
        safetyUnverified += 1;
        continue;
      }
      if (!v.ok) safetyFlags.push({ title: String(r.title), reasons: v.reasons });
    }
    await sleep(200); // Wikimedia etiquette (docs/v2/phase_6 guardrails)
  }
}

// Hook-length hygiene (vision §5.2): the narrative hook is capped at
// ≤45 words at ingest; anything archived past the cap is reported (never
// auto-fixed) so an old row gets an editorial pass.
const hookRows = await q(
  `SELECT t.title,
          (LENGTH(c.body) - LENGTH(REPLACE(c.body, ' ', '')) + 1) words
   FROM topic_cards c JOIN topics t ON t.id = c.topic_id
   WHERE c.card_type = 'hook' AND t.retired_at IS NULL AND c.body IS NOT NULL`
);
const longHooks = hookRows
  .map((r) => ({ title: String(r.title), words: Number(r.words) }))
  .filter((r) => r.words > 45)
  .sort((a, b) => b.words - a.words);

// Category mix (top 8).
const catMix = new Map<string, number>();
for (const r of rows) catMix.set(String(r.category), (catMix.get(String(r.category)) || 0) + 1);
const cats = [...catMix.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);

const activeN = active[0].n;
const FLOOR = 1000;
console.log('=== Riffle archive health (docs/v2/phase_7) ===');
console.log(`size     total=${total[0].n} active=${activeN} retired=${retired[0].n}  →  ${Math.max(0, FLOOR - activeN)} to the ${FLOOR}-topic floor`);
console.log(`decks    withSlides=${withSlides[0].n} full7=${full7[0].n}  (${Math.round((100 * full7[0].n) / Math.max(1, activeN))}% of active)`);
console.log(`depth    chapters=${chap[0].n} related3=${rel[0].n} disputed=${rows.filter((r) => r.dispute_label).length} contentNote=${withContentNote[0].n}`);
console.log(`hygiene  duplicateTitleGroups=${dupeGroups.length} longHooks=${longHooks.length} (≤45-word cap)`);
for (const [k, list] of dupeGroups.slice(0, 10)) console.log(`  dupe "${list[0]}" ×${list.length}`);
for (const h of longHooks.slice(0, 10)) console.log(`  ! long hook (${h.words}w) "${h.title}"`);
console.log(
  `safety   inspected=${safetyInspected} violations=${safetyFlags.length} (must be 0)` +
    (FAST ? '  [FAST: lead-text scan only — NOT a clean bill]' : '') +
    (safetyUnverified ? `  unverified=${safetyUnverified}` : '')
);
for (const f of safetyFlags.slice(0, 20)) console.log(`  ! ${f.title}: ${f.reasons.join(', ')}`);

// Serving set (V1 vision gap F-01): how many archive topics the feed can
// actually put in front of a reader — active, decked to the 5-fact floor, and
// past the safety gate.
try {
  const archive = getArchiveStore();
  await archive.hydrate();
  const stats = getServingStats(getCardsInPool());
  console.log(
    `serving  servable=${stats.servable} (pool=${stats.poolCards} archive-only=${stats.archiveOnly})` +
      ` decked=${stats.deckedTopics} safety-excluded=${stats.safetyExcluded}` +
      ` unverified=${stats.unverifiedExcluded} undocked=${Math.max(0, activeN - stats.deckedTopics - stats.safetyExcluded - stats.unverifiedExcluded)}`
  );
} catch (err) {
  console.warn('[Stats] serving-set report failed:', (err as Error)?.message);
}
console.log(`mix      ${cats.map(([c, n]) => `${c}=${n}`).join('  ')}`);
process.exit(0);
