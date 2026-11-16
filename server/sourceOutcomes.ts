/**
 * Weekly source/tier outcome summary (docs/media-improvements.md Phase 8.3).
 *
 * Reads logs/media_resolution.jsonl (last 7 days), aggregates outcome rates
 * per source and per tier, and writes data/sourceOutcomes.json for a
 * human-in-the-loop review. Per the plan, the first iteration produces the
 * summary + recommendations only — a human decides whether to disable or
 * re-weight an underperforming source (MEDIA_SOURCE_<ID>=0 / scoring weights).
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR, LOG_DIR } from './paths.js';

const LOG_FILE = path.resolve(LOG_DIR, 'media_resolution.jsonl');
const OUT_FILE = path.resolve(DATA_DIR, 'sourceOutcomes.json');
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

interface SourceStats {
  resolutions: number;
  hits: number;
  empties: number;
  timeouts: number;
  errors: number;
  quota: number;
  avgMs: number;
  hitRate: number;
}

function emptyStats(): SourceStats {
  return { resolutions: 0, hits: 0, empties: 0, timeouts: 0, errors: 0, quota: 0, avgMs: 0, hitRate: 0 };
}

interface TierStats {
  resolutions: number;
  reached: number; // resolutions where this tier was the final tier
  final: number; // resolutions that ended at this tier
}

/**
 * Aggregates the last 7 days of resolution traces into per-source and
 * per-tier outcome rates, writes data/sourceOutcomes.json, and logs a
 * human-review summary with disable/re-weight recommendations.
 */
export async function summarizeSourceOutcomes(): Promise<{ sources: Record<string, SourceStats>; tiers: Record<string, TierStats> }> {
  let raw = '';
  try {
    raw = await fs.promises.readFile(LOG_FILE, 'utf-8');
  } catch {
    return { sources: {}, tiers: {} };
  }

  const cutoff = Date.now() - WINDOW_MS;
  const sources: Record<string, SourceStats> = {};
  const tiers: Record<string, TierStats> = {};
  const msAccum: Record<string, number> = {};

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let rec: any;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(rec.ts);
    if (!Number.isFinite(ts) || ts < cutoff) continue;

    const steps: any[] = Array.isArray(rec.steps) ? rec.steps : [];
    for (const s of steps) {
      const src = String(s.source || 'unknown');
      const st = sources[src] || (sources[src] = emptyStats());
      st.resolutions += 1;
      msAccum[src] = (msAccum[src] || 0) + (Number(s.ms) || 0);
      if (s.status === 'hit') st.hits += 1;
      else if (s.status === 'empty') st.empties += 1;
      else if (s.status === 'timeout') st.timeouts += 1;
      else if (s.status === 'error') st.errors += 1;
      else if (s.status === 'quota') st.quota += 1;
    }

    if (rec.finalTier != null) {
      const tierKey = String(rec.finalTier);
      const tt = tiers[tierKey] || (tiers[tierKey] = { resolutions: 0, reached: 0, final: 0 });
      tt.resolutions += 1;
      tt.final += 1;
    }
  }

  // Finalize rates.
  for (const [src, st] of Object.entries(sources)) {
    st.avgMs = st.resolutions > 0 ? Math.round((msAccum[src] || 0) / st.resolutions) : 0;
    st.hitRate = st.resolutions > 0 ? Number((st.hits / st.resolutions).toFixed(3)) : 0;
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    windowMs: WINDOW_MS,
    sources,
    tiers,
    recommendations: buildRecommendations(sources),
  };

  try {
    fs.mkdir(path.dirname(OUT_FILE), { recursive: true }, () => {
      fs.writeFile(OUT_FILE, JSON.stringify(summary, null, 2), (err) => {
        if (err) console.warn('[SourceOutcomes] persist failed:', err.message);
      });
    });
  } catch { /* non-fatal */ }

  console.log(`[SourceOutcomes] ${Object.keys(sources).length} sources, ${Object.keys(tiers).length} tiers summarized.`);
  if (summary.recommendations.length > 0) {
    console.log('[SourceOutcomes] Recommendations (human review):');
    for (const r of summary.recommendations) console.log(`  - ${r}`);
  }

  return { sources, tiers };
}

/**
 * Human-review recommendations: flag sources with a low hit rate and high
 * timeout/error share (candidates for MEDIA_SOURCE_<ID>=0 or re-weighting).
 */
function buildRecommendations(sources: Record<string, SourceStats>): string[] {
  const out: string[] = [];
  for (const [src, st] of Object.entries(sources)) {
    if (st.resolutions < 20) continue; // not enough sample
    const problemShare = (st.timeouts + st.errors + st.quota) / st.resolutions;
    if (st.hitRate < 0.05 && problemShare > 0.2) {
      out.push(`${src}: hit rate ${(st.hitRate * 100).toFixed(1)}%, problems ${(problemShare * 100).toFixed(0)}% over ${st.resolutions} resolutions — consider MEDIA_SOURCE_${src.toUpperCase()}=0 or re-weighting.`);
    } else if (st.hitRate < 0.05) {
      out.push(`${src}: low hit rate ${(st.hitRate * 100).toFixed(1)}% over ${st.resolutions} resolutions — review relevance gates.`);
    }
  }
  return out;
}
