/**
 * Lightweight semantic relevance check for YouTube candidates.
 *
 * Embeds the topic (name + Wikipedia extract) and each candidate video
 * (title + description) with a small sentence-embedding model, then measures
 * cosine similarity. A video that merely shares the topic's NAME but is about
 * something else — a song by a same-named band, a drug ad, a different
 * "birthday effect" — has a low similarity to the topic and is down-ranked or
 * dropped. This is the general, semantic backstop behind the deterministic
 * keyword/category gates.
 *
 * The model is downloaded once (in the background) and cached. If it cannot be
 * loaded (offline, download failure, slow first run), every consumer degrades
 * gracefully to the keyword-based signals — the feed never blocks or breaks.
 */
import { pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';

export type Embedder = (texts: string[]) => Promise<number[][] | null>;

const MODEL_ID = process.env.YOUTUBE_SEMANTIC_MODEL || 'Xenova/all-MiniLM-L6-v2';
const ENABLED = (process.env.YOUTUBE_SEMANTIC_CHECK ?? 'true').toLowerCase() !== 'false';

let embedderPromise: Promise<Embedder | null> | null = null;

function createEmbedder(): Promise<Embedder | null> {
  return pipeline('feature-extraction', MODEL_ID)
    .then((extract: FeatureExtractionPipeline) => {
      return async (texts: string[]): Promise<number[][] | null> => {
        try {
          const out = await extract(texts, { pooling: 'mean', normalize: true });
          if (typeof (out as any).tolist === 'function') {
            return (out as any).tolist() as number[][];
          }
          const data = (out as any).data;
          const dims = (out as any).dims;
          if (Array.isArray(dims) && dims.length === 2) {
            const [rows, cols] = dims;
            const res: number[][] = [];
            for (let i = 0; i < rows; i++) {
              res.push(Array.from(data.slice(i * cols, (i + 1) * cols)));
            }
            return res;
          }
          return null;
        } catch (e: any) {
          console.warn('[Semantic] embed call failed:', e?.message || e);
          return null;
        }
      };
    })
    .catch((e: any) => {
      console.warn('[Semantic] embedding model unavailable; semantic relevance check disabled:', e?.message || e);
      return null;
    });
}

/** Returns the shared embedder, kicking off the one-time model load if needed. */
export function getEmbedder(): Promise<Embedder | null> {
  if (!embedderPromise) embedderPromise = createEmbedder();
  return embedderPromise;
}

export function semanticEnabled(): boolean {
  return ENABLED;
}

/** Cosine similarity between two vectors (safe for un-normalized inputs). */
export function cosine(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d === 0 ? 0 : dot / d;
}

/**
 * Resolve `p`, but return null if it does not settle within `ms`. Used so a slow
 * first-time model download never blocks a feed request — the caller degrades to
 * the keyword signals for that request and the model is ready for the next.
 */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    p,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

// Begin the one-time model download in the background at import time so it is
// likely ready before the first resolve, without blocking server startup.
if (ENABLED) {
  getEmbedder();
}
