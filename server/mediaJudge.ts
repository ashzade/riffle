/**
 * Phase 2.4: Semantic relevance judge (flagged via MEDIA_FLAG_SEMANTIC_JUDGE).
 * Computes lexical/semantic similarity between topic context and top K candidates,
 * optionally calling server-side Gemini (@google/genai) for borderline scores only.
 * Results are cached by (topic, assetKey).
 */

import { GoogleGenAI, Type } from '@google/genai';
import { getMediaFlags } from './mediaConfig.js';
import { tokenizeNormalized } from './mediaQuery.js';
import { getAiCurationModels, isModelUnavailableError } from './aiCurator.js';

export interface JudgeCandidateInput {
  assetKey: string;
  title: string;
  description?: string;
  categories?: string[];
  baseRelevance: number;
}

export interface JudgeDecision {
  assetKey: string;
  similarity: number; // 0..1
  verdict: 'relevant' | 'irrelevant' | 'uncertain';
  usedLlm: boolean;
}

export interface SemanticLlmAdapter {
  judgeRelevance(params: {
    topic: string;
    summary: string;
    candidateTitle: string;
    candidateDescription: string;
  }): Promise<boolean | null>;
}

const judgeCache = new Map<string, { at: number; decision: JudgeDecision }>();
const JUDGE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export function clearSemanticJudgeCacheForTesting(): void {
  judgeCache.clear();
}

/**
 * Relevance judging is a tiny boolean classification task, so it prefers the cheapest
 * model in the chain. `MEDIA_JUDGE_MODEL` (single id or comma-separated preference list)
 * wins; otherwise the AI curation chain is reused.
 */
export function getMediaJudgeModels(): string[] {
  const raw = (process.env.MEDIA_JUDGE_MODEL || '').trim();
  if (!raw) return getAiCurationModels();
  const models = raw
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  return models.length ? models : getAiCurationModels();
}

export function computeSummarySimilarity(
  topicTitle: string,
  topicSummary: string | undefined,
  candidateTitle: string,
  candidateDescription?: string,
  candidateCategories?: string[]
): number {
  const refTokens = tokenizeNormalized(`${topicTitle} ${topicSummary || ''}`, { minLen: 3 });
  const candTokens = tokenizeNormalized(
    `${candidateTitle} ${candidateDescription || ''} ${(candidateCategories || []).join(' ')}`,
    { minLen: 3 }
  );

  if (refTokens.length === 0 || candTokens.length === 0) return 0;

  const refFreq = new Map<string, number>();
  for (const t of refTokens) {
    refFreq.set(t, (refFreq.get(t) || 0) + 1);
  }
  const candFreq = new Map<string, number>();
  for (const t of candTokens) {
    candFreq.set(t, (candFreq.get(t) || 0) + 1);
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [tok, wA] of refFreq) {
    normA += wA * wA;
    const wB = candFreq.get(tok);
    if (wB) dot += wA * wB;
  }
  for (const wB of candFreq.values()) {
    normB += wB * wB;
  }

  if (normA === 0 || normB === 0) return 0;
  const cosine = dot / (Math.sqrt(normA) * Math.sqrt(normB));

  // Combine cosine similarity with topic-summary containment of candidate tokens
  const refSet = new Set(refTokens);
  const hits = candTokens.filter((t) => refSet.has(t)).length;
  const containment = hits / Math.min(candTokens.length, 16);

  return Math.max(0, Math.min(1, Number((cosine * 0.55 + containment * 0.45).toFixed(4))));
}

function createDefaultLlmAdapter(): SemanticLlmAdapter | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  return {
    async judgeRelevance({ topic, summary, candidateTitle, candidateDescription }) {
      try {
        const prompt = [
          `Topic: ${topic}`,
          summary ? `Article summary: ${summary.slice(0, 450)}` : '',
          `Candidate media title: ${candidateTitle}`,
          candidateDescription ? `Candidate description: ${candidateDescription.slice(0, 350)}` : '',
          'Is this media asset genuinely depicting or directly about this topic (not an unrelated namesake or generic clip)? Reply JSON.',
        ]
          .filter(Boolean)
          .join('\n');

        // Walk the preference chain: cheapest model first, next one when the current
        // key/project cannot serve that model (billing-blocked, unknown id, ...).
        let json: unknown = null;
        for (const model of getMediaJudgeModels()) {
          try {
            const response = await ai.models.generateContent({
              model,
              contents: prompt,
              config: {
                systemInstruction:
                  'You are a strict archival media editor checking if an image or video matches an encyclopedia topic.',
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    relevant: { type: Type.BOOLEAN },
                  },
                  required: ['relevant'],
                },
              },
            });
            json = JSON.parse(response.text || '{}');
            break;
          } catch (err) {
            if (!isModelUnavailableError(err)) throw err;
          }
        }
        const parsed = (json || {}) as { relevant?: unknown };
        return typeof parsed?.relevant === 'boolean' ? parsed.relevant : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * Evaluates top K (3-5) candidates with semantic relevance scoring and optional
 * LLM tie-breaker for borderline candidates. Cached per (topic, assetKey).
 */
export async function relevanceJudge(
  topicTitle: string,
  topicSummary: string | undefined,
  candidates: JudgeCandidateInput[],
  options: {
    topK?: number;
    llmAdapter?: SemanticLlmAdapter | null;
    forceLlm?: boolean;
  } = {}
): Promise<Map<string, JudgeDecision>> {
  const results = new Map<string, JudgeDecision>();
  const flags = getMediaFlags();
  if (!flags.semanticJudge || candidates.length === 0) return results;

  const topK = Math.max(1, Math.min(5, options.topK ?? 5));
  const shortlist = candidates.slice(0, topK);
  const topicKey = topicTitle.trim().toLowerCase();

  let llmAdapter: SemanticLlmAdapter | null | undefined = options.llmAdapter;
  const allowLlm = options.forceLlm || flags.semanticJudgeLlm;

  for (const cand of shortlist) {
    const cacheKey = `${topicKey}\u0000${cand.assetKey}`;
    const cached = judgeCache.get(cacheKey);
    if (cached && Date.now() - cached.at < JUDGE_CACHE_TTL_MS) {
      results.set(cand.assetKey, cached.decision);
      continue;
    }

    const similarity = computeSummarySimilarity(
      topicTitle,
      topicSummary,
      cand.title,
      cand.description,
      cand.categories
    );

    const combined = Math.max(cand.baseRelevance, similarity);
    let verdict: JudgeDecision['verdict'] =
      combined >= 0.55 ? 'relevant' : combined < 0.2 ? 'irrelevant' : 'uncertain';
    let usedLlm = false;

    // Borderline band: optional LLM check to control cost
    if (allowLlm && verdict === 'uncertain') {
      if (llmAdapter === undefined) {
        llmAdapter = createDefaultLlmAdapter();
      }
      if (llmAdapter) {
        usedLlm = true;
        const llmOk = await llmAdapter.judgeRelevance({
          topic: topicTitle,
          summary: topicSummary || '',
          candidateTitle: cand.title,
          candidateDescription: cand.description || '',
        });
        if (llmOk === true) {
          verdict = 'relevant';
        } else if (llmOk === false) {
          verdict = 'irrelevant';
        }
      }
    }

    const decision: JudgeDecision = {
      assetKey: cand.assetKey,
      similarity,
      verdict,
      usedLlm,
    };

    if (judgeCache.size > 2000) judgeCache.clear();
    judgeCache.set(cacheKey, { at: Date.now(), decision });
    results.set(cand.assetKey, decision);
  }

  return results;
}
