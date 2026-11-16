/**
 * Regression-set runner (docs/media-improvements.md Phase 0.6).
 *
 * Runs resolveMediaForCard over the fixed topic set in data/mediaRegressionTopics.json
 * and writes a compact before/after-comparable result to stdout (and, with
 * --save, to data/mediaRegressionResults/<stamp>.json). This is the offline
 * harness every later phase is evaluated against.
 *
 * Usage:
 *   tsx scripts/media-regression-run.ts [--save] [--mode ingest|interactive]
 *
 * NOTE: this makes live network calls to the media sources. Run it deliberately,
 * not in CI. It does NOT persist to the content pool.
 */

import fs from 'fs';
import path from 'path';
import { resolveMediaForCard } from '../server/mediaResolver.js';
import { DATA_DIR } from '../server/paths.js';

const TOPICS_FILE = path.resolve(DATA_DIR, 'mediaRegressionTopics.json');

interface Topic {
  title: string;
  category: string;
}

function parseArgs(argv: string[]): { save: boolean; mode: 'ingest' | 'interactive' } {
  const out = { save: false, mode: 'ingest' as 'ingest' | 'interactive' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--save') out.save = true;
    else if (argv[i] === '--mode' && argv[i + 1]) out.mode = argv[++i] as 'ingest' | 'interactive';
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (!fs.existsSync(TOPICS_FILE)) {
    console.error(`Regression topic set not found at ${TOPICS_FILE}`);
    process.exit(1);
  }

  const topics: Topic[] = JSON.parse(fs.readFileSync(TOPICS_FILE, 'utf-8'));
  console.log(`Running ${topics.length} regression topics (mode=${args.mode})...\n`);

  const results: any[] = [];
  const t0 = Date.now();

  for (const topic of topics) {
    const started = Date.now();
    try {
      const media = await resolveMediaForCard(topic.title, topic.category, false, undefined, undefined, {
        mode: args.mode,
      });
      results.push({
        title: topic.title,
        category: topic.category,
        outcome: media.mediaType,
        tier: media.mediaTier,
        source: media.mediaSource,
        pacingReason: media.pacingReason,
        ms: Date.now() - started,
        totalMs: media.trace?.totalMs,
        steps: media.trace?.steps.map((s) => ({ source: s.source, status: s.status, cands: s.candidates, rejected: s.rejected.length })),
      });
      const marker = media.mediaType === 'text_dominant' ? '·' : media.mediaTier <= 3 ? 'V' : 'I';
      console.log(`  [${marker}] ${topic.title.padEnd(38)} ${media.mediaType.padEnd(14)} t${media.mediaTier} ${media.mediaSource.padEnd(18)} ${Date.now() - started}ms`);
    } catch (err: any) {
      results.push({ title: topic.title, category: topic.category, outcome: 'error', error: err?.message, ms: Date.now() - started });
      console.log(`  [E] ${topic.title.padEnd(38)} error: ${err?.message}`);
    }
  }

  // Summary
  const video = results.filter((r) => r.tier && r.tier <= 3 && r.outcome === 'video').length;
  const image = results.filter((r) => r.outcome === 'image').length;
  const textDom = results.filter((r) => r.outcome === 'text_dominant').length;
  const errors = results.filter((r) => r.outcome === 'error').length;
  const total = results.length;
  const lat = results.map((r) => r.totalMs ?? r.ms ?? 0).sort((a, b) => a - b);
  const p95 = lat[Math.min(lat.length - 1, Math.floor(0.95 * lat.length))] ?? 0;

  console.log('\n=== Summary ===');
  console.log(`  video (tier 1-3): ${video}/${total} (${((100 * video) / total).toFixed(0)}%)`);
  console.log(`  image:            ${image}/${total} (${((100 * image) / total).toFixed(0)}%)`);
  console.log(`  text_dominant:    ${textDom}/${total} (${((100 * textDom) / total).toFixed(0)}%)`);
  console.log(`  errors:           ${errors}/${total}`);
  console.log(`  any real media:   ${((100 * (total - textDom - errors)) / total).toFixed(0)}%`);
  console.log(`  p95 latency:      ${Math.round(p95)}ms   total: ${Date.now() - t0}ms`);

  if (args.save) {
    const dir = path.resolve(DATA_DIR, 'mediaRegressionResults');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `${stamp}.json`);
    fs.writeFileSync(file, JSON.stringify({ mode: args.mode, at: new Date().toISOString(), summary: { video, image, textDom, errors, p95 }, results }, null, 2));
    console.log(`\nSaved to ${file}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
