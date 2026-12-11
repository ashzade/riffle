/**
 * Media funnel report (docs/media-improvements.md Phase 0.3).
 *
 * Aggregates logs/media_resolution.jsonl (one line per resolveMediaForCard
 * call) into the funnel metrics the plan tracks:
 *   - hit rate per source
 *   - rejection reasons per source (which gate loses the most)
 *   - timeout / error / quota rate per source
 *   - % of cards ending at tier 4 / text_dominant
 *   - resolve latency percentiles (p50 / p95 / max)
 *
 * Usage:
 *   tsx scripts/media-funnel-report.ts [--since 2025-01-01] [--limit 5000]
 *
 * Read-only: it never mutates pool state.
 */

import fs from 'fs';
import path from 'path';
import { LOG_DIR } from '../server/paths.js';
import { MediaOutcome, MediaRejectionReason, MediaTrace, RiffleMediaTier } from '../server/types.js';

const LOG_FILE = path.resolve(LOG_DIR, 'media_resolution.jsonl');

interface Args {
  since?: string;
  limit?: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--since' && argv[i + 1]) args.since = argv[++i];
    else if (argv[i] === '--limit' && argv[i + 1]) args.limit = Number(argv[++i]);
  }
  return args;
}

interface SourceStats {
  runs: number;
  hits: number;
  empty: number;
  timeout: number;
  error: number;
  quota: number;
  skipped: number;
  candidates: number;
  rejected: Record<MediaRejectionReason, number>;
  msTotal: number;
}

const REASONS: MediaRejectionReason[] = [
  'license', 'resolution', 'relevance_name', 'relevance_topical', 'commercial',
  'duration', 'dead', 'reported', 'blocked', 'not_gated', 'visual',
  // Adapter-internal gates (BUG-2026-12-10T19-30-00Z) — YouTube adapter
  // counter entries carry these reasons on the trace's `rejected` array.
  'farm', 'missing_detail', 'audio_language', 'slop', 'min_views',
  'channel_floor', 'judge',
];

function pct(n: number, d: number): string {
  return d === 0 ? '  0.0%' : `${((100 * n) / d).toFixed(1)}%`;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));

  if (!fs.existsSync(LOG_FILE)) {
    console.log(`No resolution log at ${LOG_FILE}.`);
    console.log('Resolve some cards first (the resolver appends one line per call).');
    return;
  }

  const sinceMs = args.since ? new Date(args.since).getTime() : 0;
  const lines = fs.readFileSync(LOG_FILE, 'utf-8').split('\n').filter(Boolean);

  const traces: MediaTrace[] = [];
  for (const line of lines) {
    try {
      const t = JSON.parse(line) as MediaTrace & { ts?: string };
      if (args.limit && traces.length >= args.limit) break;
      if (t.ts && sinceMs && new Date(t.ts).getTime() < sinceMs) continue;
      traces.push(t);
    } catch {
      // skip malformed line
    }
  }

  if (traces.length === 0) {
    console.log('Resolution log is empty (or all lines filtered out by --since).');
    return;
  }

  // Aggregate per source.
  const bySource = new Map<string, SourceStats>();
  const outcomeCount: Record<string, number> = {};
  const tierCount: Partial<Record<RiffleMediaTier, number>> = {};
  const latencies: number[] = [];
  let textDominant = 0;
  let tier4 = 0;

  for (const t of traces) {
    outcomeCount[t.outcome] = (outcomeCount[t.outcome] || 0) + 1;
    if (t.finalTier) tierCount[t.finalTier] = (tierCount[t.finalTier] || 0) + 1;
    if (t.outcome === 'text_dominant') textDominant++;
    if (t.finalTier === 4) tier4++;
    latencies.push(t.totalMs);

    for (const step of t.steps) {
      let s = bySource.get(step.source);
      if (!s) {
        s = { runs: 0, hits: 0, empty: 0, timeout: 0, error: 0, quota: 0, skipped: 0, candidates: 0, rejected: Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<MediaRejectionReason, number>, msTotal: 0 };
        bySource.set(step.source, s);
      }
      s.runs++;
      (s as any)[step.status as MediaOutcome] = ((s as any)[step.status as MediaOutcome] || 0) + 1;
      s.candidates += step.candidates;
      s.msTotal += step.ms;
      // Adapter gate-counter entries carry `count`; per-candidate entries do not.
      for (const r of step.rejected) s.rejected[r.reason] = (s.rejected[r.reason] || 0) + (r.count ?? 1);
    }
  }

  latencies.sort((a, b) => a - b);
  const total = traces.length;

  console.log(`\nMedia funnel report — ${total} resolution(s)`);
  if (args.since) console.log(`  since ${args.since}`);
  console.log('='.repeat(64));

  console.log('\nOutcome distribution (final media type):');
  for (const [o, n] of Object.entries(outcomeCount).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${o.padEnd(16)} ${String(n).padStart(6)}  ${pct(n, total)}`);
  }

  console.log(`\n  text_dominant: ${pct(textDominant, total)}   tier-4 final: ${pct(tier4, total)}`);
  console.log(`  video (tier 1-3): ${pct((tierCount[1] || 0) + (tierCount[2] || 0) + (tierCount[3] || 0), total)}`);

  // Split by caller — tagged from BUG-2026-12-11T14-00-00Z onward; older lines read 'untagged'.
  const callerCount: Record<string, number> = {};
  for (const t of traces) {
    const c = t.caller ?? 'untagged';
    callerCount[c] = (callerCount[c] || 0) + 1;
  }
  console.log('\nBy caller:');
  for (const [c, n] of Object.entries(callerCount).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${c.padEnd(16)} ${String(n).padStart(6)}  ${pct(n, total)}`);
  }

  console.log('\nLatency (resolveMediaForCard totalMs):');
  console.log(`  p50 ${Math.round(percentile(latencies, 50))} ms   p95 ${Math.round(percentile(latencies, 95))} ms   max ${Math.round(latencies[latencies.length - 1] || 0)} ms`);

  console.log('\nPer-source funnel:');
  console.log('  source            runs    hit    empty  timeout  error  quota  skip  cands  top-rejection');
  const sources = [...bySource.entries()].sort((a, b) => b[1].runs - a[1].runs);
  for (const [name, s] of sources) {
    const topRej = REASONS.map((r): [MediaRejectionReason, number] => [r, s.rejected[r] || 0]).sort((a, b) => b[1] - a[1])[0];
    const topRejStr = topRej[1] > 0 ? `${topRej[0]}(${topRej[1]})` : '-';
    console.log(
      `  ${name.padEnd(16)} ${String(s.runs).padStart(5)} ${String(s.hits).padStart(5)} ${String(s.empty).padStart(6)} ${String(s.timeout).padStart(7)} ${String(s.error).padStart(6)} ${String(s.quota).padStart(6)} ${String(s.skipped).padStart(5)} ${String(s.candidates).padStart(5)}  ${topRejStr}`
    );
  }

  console.log('\nRejection reasons (all sources):');
  const reasonTotals = REASONS.map((r) => [r, sources.reduce((sum, [, s]) => sum + (s.rejected[r] || 0), 0)] as const)
    .sort((a, b) => b[1] - a[1]);
  const reasonSum = reasonTotals.reduce((s, [, n]) => s + n, 0);
  for (const [r, n] of reasonTotals) {
    if (n === 0) continue;
    console.log(`  ${r.padEnd(18)} ${String(n).padStart(6)}  ${pct(n, reasonSum)}`);
  }

  console.log('\nTimeout/error rate per source (health):');
  for (const [name, s] of sources) {
    const flaky = s.timeout + s.error + s.quota;
    const rate = s.runs === 0 ? 0 : (100 * flaky) / s.runs;
    const flag = rate > 10 ? '  ⚠ >10% (plan: disable threshold)' : '';
    console.log(`  ${name.padEnd(16)} ${rate.toFixed(1)}%${flag}`);
  }

  console.log('');
}

main();
