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
 *   - safety: active titles/extracts hitting the Phase 2 violence/atrocity
 *     and living-person classifiers (a hard invariant — must be zero;
 *     reported, never auto-retired, so a false positive gets human review)
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ quiet: true });

const { pool } = await import('../src/db/index.ts');
const { normalizeTopicKey } = await import('../src/utils/textCleaner.ts');
import { evaluateTopicEligibility } from '../server/eligibility.ts';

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

// Safety re-scan: the Phase 2 hard gate over title + lead text (flag only).
const safetyFlags: { title: string; reasons: string[] }[] = [];
for (const r of rows) {
  const res = evaluateTopicEligibility({
    title: String(r.title),
    text: String(r.extract || ''),
    categories: [],
    birthYear: null,
    deathYear: null,
  });
  if (!res.ok) safetyFlags.push({ title: String(r.title), reasons: res.reasons });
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
console.log(`safety   violations=${safetyFlags.length} (must be 0)`);
for (const f of safetyFlags.slice(0, 10)) console.log(`  ! ${f.title}: ${f.reasons.join(', ')}`);
console.log(`mix      ${cats.map(([c, n]) => `${c}=${n}`).join('  ')}`);
process.exit(0);
