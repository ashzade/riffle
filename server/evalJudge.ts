import { GoogleGenAI } from '@google/genai';
import {
  createLocalOpenAiAdapter,
  getLocalLlmBaseUrl,
  getLocalLlmModel,
} from './aiCurator.ts';
import {
  DIMENSION_KEYS,
  EVAL_DIMENSIONS,
  type BatchJudgeStatus,
  type CalibrationMismatch,
  type CalibrationReport,
  type DimensionScore,
  type EvalDimensionKey,
  type EvalRubricState,
  type EvalTopicDetail,
  type EvalVerdict,
  type LlmJudgment,
  type SuggestedAction,
} from '../src/types/eval.ts';
import {
  computeEvalStats,
  getEvalTopicDetail,
  getEvalTopicDetailsBatch,
  listEvalTopics,
  loadRubricState,
  saveLastCalibration,
  saveLlmJudgment,
} from './evalStore.ts';

export const JUDGE_MODEL = 'gemini-helium';
export const JUDGE_PROMPT_VERSION = 'riffle-eval-judge-v1';

let sharedAiClient: GoogleGenAI | null = null;

export function getActiveJudgeConfig(): { provider: 'local' | 'gemini'; model: string; localUrl: string | null } {
  const localUrl = getLocalLlmBaseUrl();
  if (localUrl) {
    return {
      provider: 'local',
      model: getLocalLlmModel() || 'auto-discovered',
      localUrl,
    };
  }
  return {
    provider: 'gemini',
    model: JUDGE_MODEL,
    localUrl: null,
  };
}

function assertJudgeConfigured(): void {
  if (getLocalLlmBaseUrl()) return;
  getGeminiClient();
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('Set AI_CURATION_LOCAL_URL for a local LLM or GEMINI_API_KEY in Settings > Secrets.');
  }
  if (!sharedAiClient) {
    sharedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return sharedAiClient;
}

function clampDim(value: unknown): DimensionScore {
  const n = Math.round(Number(value));
  if (n <= 1) return 1;
  if (n >= 3) return 3;
  return 2;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientError(err: unknown): boolean {
  const status = (err as { status?: number; code?: number })?.status ?? (err as { code?: number })?.code;
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|500|502|503|504|RESOURCE_EXHAUSTED|UNAVAILABLE|deadline|timeout|fetch failed)\b/i.test(msg);
}

async function callWithRetry<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && isTransientError(err)) {
        const delayMs = 800 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
        await sleep(delayMs);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function formatTopicForPrompt(topic: EvalTopicDetail, maxSlides = 8): string {
  const lines: string[] = [
    `Title: ${topic.title}`,
    `Category: ${topic.category}${topic.parentCategory ? ` (${topic.parentCategory})` : ''}`,
    `Source: ${topic.sourceName || 'Wikipedia'} | Fact cards: ${topic.factCount} | Hook words: ${topic.wordCount} | Media: ${topic.mediaType || 'none'}${topic.mediaSource ? ` (${topic.mediaSource})` : ''}`,
  ];
  if (topic.disputeLabel) lines.push(`Dispute label: ${topic.disputeLabel}`);
  if (topic.contentNote) lines.push(`Content note: ${topic.contentNote}`);

  if (topic.slides.length > 0) {
    const hook = topic.slides.find((s) => s.cardType === 'hook') ?? topic.slides[0];
    if (hook) {
      lines.push(`Hook [${hook.mediaType || 'none'}]: ${truncate(hook.body || hook.headline || topic.extract, 320)}`);
    }
    const facts = topic.slides.filter((s) => s.cardType === 'fact').slice(0, maxSlides);
    if (facts.length > 0) {
      lines.push('Fact cards:');
      for (const f of facts) {
        const mediaTag = f.mediaType && f.mediaType !== 'none' ? ` [${f.mediaType}]` : ' [text-only]';
        lines.push(`  - Slide ${f.slideIndex}${mediaTag}: ${truncate(f.body || f.headline || '', 220)}`);
      }
    }
  } else if (topic.extract) {
    lines.push(`Lead extract: ${truncate(topic.extract, 380)}`);
  }

  return lines.join('\n');
}

function truncate(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function selectFewShotExamples(
  allHuman: EvalTopicDetail[],
  target: EvalTopicDetail,
  perVerdict = 5,
): EvalTopicDetail[] {
  const scoreExample = (ex: EvalTopicDetail): number => {
    let score = 0;
    if (ex.human?.notes && ex.human.notes.trim().length > 0) score += 10;
    if (ex.human?.notes && ex.human.notes.trim().length > 40) score += 4;
    const dimCount = Object.keys(ex.human?.dimensions ?? {}).length;
    score += dimCount;
    if (ex.category === target.category) score += 3;
    return score;
  };

  const candidates = allHuman.filter((ex) => ex.id !== target.id && ex.human);
  const ups = candidates
    .filter((ex) => ex.human?.verdict === 'up')
    .sort((a, b) => scoreExample(b) - scoreExample(a))
    .slice(0, perVerdict);
  const downs = candidates
    .filter((ex) => ex.human?.verdict === 'down')
    .sort((a, b) => scoreExample(b) - scoreExample(a))
    .slice(0, perVerdict);

  return [...ups, ...downs];
}

function buildDimensionSummaryText(examples: EvalTopicDetail[]): string {
  const buckets: Record<EvalDimensionKey, { up: number[]; down: number[] }> = {
    hookIntrigue: { up: [], down: [] },
    narrativeArc: { up: [], down: [] },
    clarity: { up: [], down: [] },
    mediaFit: { up: [], down: [] },
    topicWorthiness: { up: [], down: [] },
    factualTrust: { up: [], down: [] },
  };
  for (const ex of examples) {
    if (!ex.human) continue;
    for (const k of DIMENSION_KEYS) {
      const v = ex.human.dimensions[k];
      if (v) buckets[k][ex.human.verdict].push(v);
    }
  }
  const lines: string[] = [];
  for (const def of EVAL_DIMENSIONS) {
    const up = buckets[def.key].up;
    const down = buckets[def.key].down;
    if (up.length === 0 && down.length === 0) continue;
    const upAvg = up.length ? (up.reduce((s, n) => s + n, 0) / up.length).toFixed(2) : 'n/a';
    const downAvg = down.length ? (down.reduce((s, n) => s + n, 0) / down.length).toFixed(2) : 'n/a';
    lines.push(`- ${def.label} (1-3 scale): 👍 avg ${upAvg} (n=${up.length}) vs 👎 avg ${downAvg} (n=${down.length})`);
  }
  return lines.length > 0 ? lines.join('\n') : 'No dimension scores recorded yet; rely on verdicts and notes.';
}

const JUDGE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    verdict: {
      type: 'string',
      enum: ['up', 'down'],
      description: 'Whether the curator would give this topic a thumbs up or thumbs down.',
    },
    confidence: {
      type: 'number',
      description: 'Calibrated confidence between 0.0 and 1.0.',
    },
    overallScore: {
      type: 'number',
      description: 'Overall feed quality score from 1 (definitely drop) to 10 (signature Riffle gem).',
    },
    dimensions: {
      type: 'object',
      properties: {
        hookIntrigue: { type: 'integer', minimum: 1, maximum: 3 },
        narrativeArc: { type: 'integer', minimum: 1, maximum: 3 },
        clarity: { type: 'integer', minimum: 1, maximum: 3 },
        mediaFit: { type: 'integer', minimum: 1, maximum: 3 },
        topicWorthiness: { type: 'integer', minimum: 1, maximum: 3 },
        factualTrust: { type: 'integer', minimum: 1, maximum: 3 },
      },
      required: [...DIMENSION_KEYS],
    },
    reasoning: {
      type: 'string',
      description: 'Concise 2-3 sentence rationale tied directly to the curator rubric and examples.',
    },
    matchedSignals: {
      type: 'array',
      items: { type: 'string' },
      description: '2 to 4 short phrases naming the decisive positive or negative signals observed.',
    },
    suggestedAction: {
      type: 'string',
      enum: ['keep', 'review', 'retire'],
      description: 'keep = strong up, review = borderline or low confidence, retire = clear down.',
    },
  },
  required: [
    'verdict',
    'confidence',
    'overallScore',
    'dimensions',
    'reasoning',
    'matchedSignals',
    'suggestedAction',
  ],
};

export async function judgeTopicWithExamples(
  target: EvalTopicDetail,
  humanExamples: EvalTopicDetail[],
  rubric: EvalRubricState,
): Promise<LlmJudgment> {
  const selected = selectFewShotExamples(humanExamples, target, 5);
  const dimSummary = buildDimensionSummaryText(humanExamples.filter((x) => x.id !== target.id));

  const systemInstruction = [
    'You are an editorial judge calibrated to Riffle’s curator taste.',
    'Riffle is a vertical card feed that turns intriguing, factual Wikipedia topics into short swipeable decks (a hook card + fact cards with archival media).',
    'Your job is to predict whether the curator would give the target topic a thumbs up ("up") or thumbs down ("down") based on the curator’s actual rated examples, dimension averages, written notes, and custom rubric.',
    'Score each of the 6 dimensions on a 1–3 integer scale (1 = weak, 2 = okay, 3 = strong).',
    'Be honest and critical — do not rubber-stamp topics as "up". Set suggestedAction to "keep" for clear wins, "review" for borderline or low-confidence cases, and "retire" for clear misses.',
  ].join('\n');

  const blocks: string[] = [];

  if (rubric.customInstructions.trim()) {
    blocks.push(`CURATOR RUBRIC & TASTE RULES:\n${rubric.customInstructions.trim()}`);
  }

  blocks.push(`CURATOR DIMENSION AVERAGES (from human-rated topics):\n${dimSummary}`);

  if (selected.length > 0) {
    const exampleLines = selected.map((ex, idx) => {
      const h = ex.human!;
      const dims = DIMENSION_KEYS.filter((k) => h.dimensions[k])
        .map((k) => `${k}=${h.dimensions[k]}`)
        .join(', ');
      return [
        `Example ${idx + 1}: ${h.verdict === 'up' ? 'THUMBS UP' : 'THUMBS DOWN'}${dims ? ` (${dims})` : ''}`,
        formatTopicForPrompt(ex, 4),
        h.notes ? `Curator notes: ${h.notes}` : 'Curator notes: (none)',
      ].join('\n');
    });
    blocks.push(`CALIBRATION EXAMPLES FROM CURATOR:\n\n${exampleLines.join('\n\n---\n\n')}`);
  }

  blocks.push(`TARGET TOPIC TO JUDGE:\n${formatTopicForPrompt(target, 8)}`);

  const active = getActiveJudgeConfig();
  const promptInput = blocks.join('\n\n====================\n\n');
  let rawText: string | undefined;

  if (active.provider === 'local' && active.localUrl) {
    const localAdapter = createLocalOpenAiAdapter(active.localUrl);
    rawText = (
      await callWithRetry(() =>
        localAdapter.generateJson({
          model: getLocalLlmModel() || '',
          systemInstruction,
          prompt: promptInput,
          responseSchema: JUDGE_RESPONSE_SCHEMA,
        }),
      )
    ).trim();
  } else {
    const ai = getGeminiClient();
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: JUDGE_MODEL,
        system_instruction: systemInstruction,
        input: promptInput,
        store: false,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: JUDGE_RESPONSE_SCHEMA,
        },
      }),
    );
    rawText = interaction.output_text?.trim();
  }

  if (!rawText) {
    throw new Error(`${active.provider === 'local' ? 'Local LLM' : 'Gemini'} returned an empty judgment response.`);
  }
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  if (parsed.verdict !== 'up' && parsed.verdict !== 'down') {
    throw new Error(
      `${active.provider === 'local' ? 'Local LLM' : 'Gemini'} returned an invalid judgment payload (missing verdict).`
    );
  }
  const rawDims =
    parsed.dimensions && typeof parsed.dimensions === 'object' && !Array.isArray(parsed.dimensions)
      ? (parsed.dimensions as Record<string, unknown>)
      : null;
  const hasAnyDim = rawDims ? DIMENSION_KEYS.some((k) => Number.isFinite(Number(rawDims[k]))) : false;
  const reasoning = typeof parsed.reasoning === 'string' ? parsed.reasoning.trim().slice(0, 1200) : '';
  if (!hasAnyDim && !reasoning) {
    throw new Error(
      `${active.provider === 'local' ? 'Local LLM' : 'Gemini'} returned an incomplete judgment payload (missing dimensions and reasoning).`
    );
  }

  const verdict: EvalVerdict = parsed.verdict;
  const confidence = Number.isFinite(Number(parsed.confidence))
    ? Math.max(0, Math.min(1, Number(parsed.confidence)))
    : 0.5;
  const overallScore = Number.isFinite(Number(parsed.overallScore))
    ? Math.max(1, Math.min(10, Number(Number(parsed.overallScore).toFixed(1))))
    : verdict === 'up'
      ? 7
      : 4;

  const dimensions = {} as Record<EvalDimensionKey, DimensionScore>;
  for (const key of DIMENSION_KEYS) {
    dimensions[key] = clampDim(rawDims?.[key]);
  }

  const rawAction = parsed.suggestedAction;
  const suggestedAction: SuggestedAction =
    rawAction === 'keep' || rawAction === 'review' || rawAction === 'retire'
      ? rawAction
      : verdict === 'up' && confidence >= 0.65
        ? 'keep'
        : verdict === 'down' && confidence >= 0.65
          ? 'retire'
          : 'review';

  return {
    verdict,
    confidence: Number(confidence.toFixed(3)),
    overallScore,
    dimensions,
    reasoning,
    matchedSignals: Array.isArray(parsed.matchedSignals)
      ? parsed.matchedSignals
          .map((s) => String(s).trim())
          .filter(Boolean)
          .slice(0, 5)
      : [],
    suggestedAction,
    model: active.provider === 'local' ? `local:${active.model}` : JUDGE_MODEL,
    promptVersion: JUDGE_PROMPT_VERSION,
    judgedAt: new Date().toISOString(),
  };
}

export async function synthesizeRubricFromHumanEvals(): Promise<EvalRubricState> {
  const all = await listEvalTopics({ includeRetired: false });
  const rated = all.filter((t) => t.human);
  if (rated.length < 3) {
    throw new Error('Rate at least 3 topics before synthesizing a rubric.');
  }

  const examples = rated.slice(0, 60);
  const stats = computeEvalStats(all);
  const active = getActiveJudgeConfig();

  const summaryLines = examples.map((ex) => {
    const h = ex.human!;
    const dims = DIMENSION_KEYS.filter((k) => h.dimensions[k])
      .map((k) => `${k}=${h.dimensions[k]}`)
      .join(', ');
    return `- [${h.verdict.toUpperCase()}] "${ex.title}" (${ex.category}, facts=${ex.factCount}, media=${ex.mediaType || 'none'})${dims ? ` | ${dims}` : ''}${h.notes ? `\n  Note: ${h.notes}` : ''}`;
  });

  const synthSystem =
    'Distill a crisp, actionable editorial judging rubric (8–12 short bullet lines, plain text, no markdown headings) that captures what makes this curator give a Riffle topic a thumbs up vs a thumbs down. Ground every rule strictly in the provided ratings and notes.';
  const synthInput = [
    `Rated topics: ${stats.humanRatedTotal} (${stats.humanUp} up, ${stats.humanDown} down)`,
    '',
    'Human ratings & notes:',
    ...summaryLines,
  ].join('\n');

  let customInstructions = '';
  if (active.provider === 'local' && active.localUrl) {
    const localAdapter = createLocalOpenAiAdapter(active.localUrl);
    const raw = await callWithRetry(() =>
      localAdapter.generateJson({
        model: getLocalLlmModel() || '',
        systemInstruction: synthSystem,
        prompt: synthInput,
        responseSchema: {
          type: 'object',
          properties: {
            rubric: { type: 'string', description: 'The 8–12 short bullet-line editorial rubric as plain text.' },
          },
          required: ['rubric'],
        },
      }),
    );
    const parsed = JSON.parse(raw) as { rubric?: unknown };
    customInstructions = typeof parsed.rubric === 'string' ? parsed.rubric.trim() : '';
  } else {
    const ai = getGeminiClient();
    const interaction = await callWithRetry(() =>
      ai.interactions.create({
        model: JUDGE_MODEL,
        system_instruction: synthSystem,
        input: synthInput,
        store: false,
        generation_config: { thinking_level: 'low' },
      }),
    );
    customInstructions = interaction.output_text?.trim() || '';
  }

  if (!customInstructions) {
    throw new Error(`${active.provider === 'local' ? 'Local LLM' : 'Gemini'} returned an empty rubric draft.`);
  }

  return {
    customInstructions: customInstructions.slice(0, 8000),
    synthesizedAt: new Date().toISOString(),
    synthesizedFromCount: rated.length,
    updatedAt: new Date().toISOString(),
  };
}

export async function runCalibrationCheck(sampleSize = 10): Promise<CalibrationReport> {
  const capped = Math.max(4, Math.min(30, Math.round(sampleSize)));
  const all = await listEvalTopics({ includeRetired: false });
  const rated = all.filter((t) => t.human);
  if (rated.length < 4) {
    throw new Error('Rate at least 4 topics (ideally both thumbs up and thumbs down) before calibrating.');
  }

  // Deterministic balanced sample prioritizing topics with written notes.
  const sortForSample = (a: typeof rated[number], b: typeof rated[number]) => {
    const aNote = a.human?.notes?.trim() ? 1 : 0;
    const bNote = b.human?.notes?.trim() ? 1 : 0;
    if (aNote !== bNote) return bNote - aNote;
    return a.cohortRank - b.cohortRank;
  };
  const ups = rated.filter((t) => t.human?.verdict === 'up').sort(sortForSample);
  const downs = rated.filter((t) => t.human?.verdict === 'down').sort(sortForSample);

  const half = Math.ceil(capped / 2);
  const chosen: typeof rated = [];
  for (let i = 0; i < Math.max(ups.length, downs.length) && chosen.length < capped; i += 1) {
    if (i < ups.length && (chosen.filter((x) => x.human?.verdict === 'up').length < half || downs.length < half)) {
      chosen.push(ups[i]);
    }
    if (chosen.length >= capped) break;
    if (i < downs.length) {
      chosen.push(downs[i]);
    }
  }

  const allDetails = await getEvalTopicDetailsBatch(rated.map((t) => t.id), all);
  const rubric = await loadRubricState();

  let agreementCount = 0;
  let truePositives = 0;
  let trueNegatives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  const mismatches: CalibrationMismatch[] = [];

  for (const item of chosen) {
    const target = allDetails.get(item.id);
    if (!target || !target.human) continue;
    const leaveOneOut = Array.from(allDetails.values()).filter((d) => d.id !== item.id);
    const judgment = await judgeTopicWithExamples(target, leaveOneOut, rubric);
    await saveLlmJudgment(item.id, judgment);

    const h = target.human.verdict;
    const l = judgment.verdict;
    if (h === l) {
      agreementCount += 1;
      if (h === 'up') truePositives += 1;
      else trueNegatives += 1;
    } else {
      if (h === 'down' && l === 'up') falsePositives += 1;
      else falseNegatives += 1;
      mismatches.push({
        topicId: target.id,
        title: target.title,
        category: target.category,
        humanVerdict: h,
        llmVerdict: l,
        confidence: judgment.confidence,
        overallScore: judgment.overallScore,
        reasoning: judgment.reasoning,
        humanNotes: target.human.notes,
      });
    }
  }

  const total = agreementCount + mismatches.length;
  const active = getActiveJudgeConfig();
  const report: CalibrationReport = {
    sampleSize: total,
    agreementCount,
    agreementRate: total > 0 ? Number((agreementCount / total).toFixed(4)) : 0,
    truePositives,
    trueNegatives,
    falsePositives,
    falseNegatives,
    model: active.provider === 'local' ? `local:${active.model}` : JUDGE_MODEL,
    ranAt: new Date().toISOString(),
    mismatches,
  };

  await saveLastCalibration(report);
  return report;
}

export async function judgeSingleTopicById(topicId: string): Promise<LlmJudgment> {
  const all = await listEvalTopics({ includeRetired: true });
  const targetSummary = all.find((t) => t.id === topicId);
  if (!targetSummary) {
    throw new Error('Topic not found.');
  }
  const target = await getEvalTopicDetail(topicId, targetSummary);
  if (!target) {
    throw new Error('Topic not found.');
  }
  const humanIds = all.filter((t) => t.human && t.id !== topicId).map((t) => t.id);
  const detailsMap = await getEvalTopicDetailsBatch(humanIds, all);
  const rubric = await loadRubricState();
  const judgment = await judgeTopicWithExamples(target, Array.from(detailsMap.values()), rubric);
  return saveLlmJudgment(topicId, judgment);
}

// ---------------------------------------------------------------------------
// Background batch job controller (pollable via /api/eval/judge/status)
// ---------------------------------------------------------------------------

const batchState: BatchJudgeStatus = {
  running: false,
  stopRequested: false,
  total: 0,
  completed: 0,
  failed: 0,
  startedAt: null,
  finishedAt: null,
  lastError: null,
  lastTopicTitle: null,
  lastVerdict: null,
  recentLogs: [],
};

function pushLog(entry: BatchJudgeStatus['recentLogs'][number]): void {
  batchState.recentLogs.unshift(entry);
  if (batchState.recentLogs.length > 25) {
    batchState.recentLogs.length = 25;
  }
}

export function getBatchJudgeStatus(): BatchJudgeStatus {
  return {
    ...batchState,
    recentLogs: [...batchState.recentLogs],
  };
}

export function requestStopBatchJudge(): BatchJudgeStatus {
  if (batchState.running) {
    batchState.stopRequested = true;
  }
  return getBatchJudgeStatus();
}

export async function startBatchJudge(opts: {
  limit?: number;
  forceRejudge?: boolean;
  includeHumanRated?: boolean;
}): Promise<BatchJudgeStatus> {
  if (batchState.running) {
    throw new Error('A batch judge run is already in progress.');
  }

  const all = await listEvalTopics({ includeRetired: false });
  const humanIds = all.filter((t) => t.human).map((t) => t.id);
  if (humanIds.length === 0) {
    throw new Error('Rate at least 1 topic before running the LLM judge.');
  }

  // Validate local LLM URL or Gemini API key upfront.
  assertJudgeConfigured();

  let targets = all.filter((t) => {
    if (!opts.includeHumanRated && t.human) return false;
    if (!opts.forceRejudge && t.llm) return false;
    return true;
  });

  if (typeof opts.limit === 'number' && opts.limit > 0) {
    targets = targets.slice(0, Math.min(500, Math.floor(opts.limit)));
  }

  if (targets.length === 0) {
    throw new Error('No matching unjudged topics left to evaluate.');
  }

  const humanDetails = Array.from((await getEvalTopicDetailsBatch(humanIds, all)).values());
  const rubric = await loadRubricState();

  batchState.running = true;
  batchState.stopRequested = false;
  batchState.total = targets.length;
  batchState.completed = 0;
  batchState.failed = 0;
  batchState.startedAt = new Date().toISOString();
  batchState.finishedAt = null;
  batchState.lastError = null;
  batchState.lastTopicTitle = null;
  batchState.lastVerdict = null;
  batchState.recentLogs = [];

  const queue = [...targets];
  const CONCURRENCY = 2;

  const worker = async () => {
    while (queue.length > 0 && !batchState.stopRequested) {
      const next = queue.shift();
      if (!next) break;
      try {
        const detail = await getEvalTopicDetail(next.id, next);
        if (!detail) continue;
        const judgment = await judgeTopicWithExamples(detail, humanDetails, rubric);
        await saveLlmJudgment(next.id, judgment);
        batchState.completed += 1;
        batchState.lastTopicTitle = next.title;
        batchState.lastVerdict = judgment.verdict;
        pushLog({
          topicId: next.id,
          title: next.title,
          status: 'ok',
          verdict: judgment.verdict,
          confidence: judgment.confidence,
          at: new Date().toISOString(),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        batchState.failed += 1;
        batchState.lastError = msg;
        pushLog({
          topicId: next.id,
          title: next.title,
          status: 'error',
          error: msg.slice(0, 180),
          at: new Date().toISOString(),
        });
        if (/API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
          batchState.stopRequested = true;
        }
      }
    }
  };

  void Promise.all(Array.from({ length: CONCURRENCY }, () => worker())).finally(() => {
    batchState.running = false;
    batchState.stopRequested = false;
    batchState.finishedAt = new Date().toISOString();
  });

  return getBatchJudgeStatus();
}
