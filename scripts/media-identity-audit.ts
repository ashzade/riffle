/**
 * media-identity-audit.ts — harvest-time QA gate for YouTube-sourced media.
 *
 * Every i.ytimg / youtube.com URL referenced by data/contentPool.json is
 * resolved through the public YouTube oEmbed endpoint and the video title /
 * author is compared against the topic title. Assets that are dead (404/410)
 * or whose title shares no meaningful word with the topic are flagged so the
 * pool can be re-sourced before the deck ships. Complements `media:regression`
 * (which checks renderability, not identity).
 *
 * Usage: npm run media:identity-audit [-- --pool data/contentPool.json]
 * Exit code: 0 = clean, 1 = flagged assets.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const YT_ID = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|ytimg\.com\/vi\/)([\w-]{11})/;
const WORD = /[a-z0-9]{4,}/g;

interface PoolCard {
  id?: string;
  title?: string;
  videoUrl?: string | null;
  videoThumbnailUrl?: string | null;
  imageUrl?: string | null;
  facts?: PoolCard[];
}

function collectUrls(card: PoolCard): (string | null | undefined)[] {
  return [card.videoUrl, card.videoThumbnailUrl, card.imageUrl];
}

async function main(): Promise<void> {
  const argIdx = process.argv.indexOf('--pool');
  const poolPath = argIdx >= 0 ? process.argv[argIdx + 1] : 'data/contentPool.json';
  const abs = path.resolve(poolPath);
  if (!fs.existsSync(abs)) {
    console.error(`pool not found: ${abs}`);
    process.exit(1);
  }
  const pool = JSON.parse(fs.readFileSync(abs, 'utf8')) as PoolCard[];
  if (!Array.isArray(pool)) {
    console.error('expected an array of topic documents');
    process.exit(1);
  }

  // video id -> list of "topic (hook|fact N)" labels that reference it
  const usage = new Map<string, string[]>();
  pool.forEach((topic) => {
    const label = topic.title || topic.id || 'untitled';
    for (const u of collectUrls(topic)) {
      const m = typeof u === 'string' ? u.match(YT_ID) : null;
      if (m) usage.set(m[1], [...(usage.get(m[1]) || []), `${label} (hook)`]);
    }
    (topic.facts || []).forEach((fact, i) => {
      for (const u of collectUrls(fact)) {
        const m = typeof u === 'string' ? u.match(YT_ID) : null;
        if (m) usage.set(m[1], [...(usage.get(m[1]) || []), `${label} (fact ${i + 1})`]);
      }
    });
  });

  console.log(`pool: ${abs}`);
  console.log(`unique YouTube ids referenced: ${usage.size}`);

  const stop = new Set(['the', 'this', 'that', 'with', 'from', 'into', 'about', 'history', 'story', 'video', 'official']);
  const words = (s?: string) => new Set((s || '').toLowerCase().match(WORD)?.filter((w) => !stop.has(w)) || []);

  let flagged = 0;
  for (const [id, titles] of usage) {
    let meta: { title?: string; author_name?: string } | null = null;
    let status = 0;
    try {
      const res = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`,
        { signal: AbortSignal.timeout(8000) },
      );
      status = res.status;
      if (res.ok) meta = (await res.json()) as { title?: string; author_name?: string };
    } catch (err) {
      console.log(`  ERR       ${id}  <- ${titles.join('; ')}  (${(err as Error).name})`);
      flagged++;
      continue;
    }
    if (!meta) {
      console.log(`  DEAD      ${id}  <- ${titles.join('; ')}  (oEmbed HTTP ${status})`);
      flagged++;
      continue;
    }
    const vWords = words(meta.title);
    const aWords = words(meta.author_name);
    const matched = titles.some((t) => {
      const topicWords = words(t.split('(')[0]);
      let n = 0;
      // Prefix/substring tolerance: "deep" matches "deepest"/"superdeep".
      topicWords.forEach((w) => {
        const hit = [...vWords, ...aWords].some((v) => v.includes(w) || w.includes(v));
        if (hit) n++;
      });
      return n >= 1;
    });
    if (!matched) {
      console.log(`  MISMATCH  ${id}`);
      console.log(`     used by: ${titles.join('; ')}`);
      console.log(`     actually: "${meta.title}" by ${meta.author_name}`);
      flagged++;
    }
  }

  console.log(flagged === 0 ? 'OK — every YouTube asset resolved and matched its topic.' : `flagged: ${flagged}`);
  process.exit(flagged === 0 ? 0 : 1);
}

void main();
