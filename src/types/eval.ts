/**
 * Shared types and rubric dimension definitions for Riffle's Topic Evaluation Studio.
 * Named exports only — safe to import from both client and server.
 */

export type EvalVerdict = 'up' | 'down';

export type DimensionScore = 1 | 2 | 3;

export type EvalDimensionKey =
  | 'hookIntrigue'
  | 'narrativeArc'
  | 'clarity'
  | 'mediaFit'
  | 'topicWorthiness'
  | 'factualTrust';

export interface EvalDimensionDefinition {
  key: EvalDimensionKey;
  label: string;
  shortLabel: string;
  description: string;
  weakHint: string;
  strongHint: string;
}

export const EVAL_DIMENSIONS: readonly EvalDimensionDefinition[] = [
  {
    key: 'hookIntrigue',
    label: 'Hook intrigue',
    shortLabel: 'Hook',
    description: 'Does the opening card immediately spark curiosity without dry metadata or spoilers?',
    weakHint: 'Dry, vague, or spoils the point',
    strongHint: 'Instant pull, crisp opener',
  },
  {
    key: 'narrativeArc',
    label: 'Narrative arc',
    shortLabel: 'Arc',
    description: 'Do the fact cards move smoothly from setup through turn/event to outcome?',
    weakHint: 'Disconnected trivia list',
    strongHint: 'Cohesive beginning-to-end story',
  },
  {
    key: 'clarity',
    label: 'Self-contained clarity',
    shortLabel: 'Clarity',
    description: 'Does every card make sense without dangling pronouns or missing context?',
    weakHint: 'Confusing jumps or jargon',
    strongHint: 'Effortless to follow card by card',
  },
  {
    key: 'mediaFit',
    label: 'Media fit',
    shortLabel: 'Media',
    description: 'Do the visuals match the subject and elevate the reading experience?',
    weakHint: 'Missing, generic, or mismatched',
    strongHint: 'Sharp, authentic, well-paired',
  },
  {
    key: 'topicWorthiness',
    label: 'Topic worthiness',
    shortLabel: 'Topic',
    description: 'Does this belong in Riffle — genuinely odd, memorable, and non-trivial?',
    weakHint: 'Too niche, dull, or stubby',
    strongHint: 'Signature Riffle gem',
  },
  {
    key: 'factualTrust',
    label: 'Factual trust',
    shortLabel: 'Trust',
    description: 'Well-sourced, calm tone, proper dispute or content labeling?',
    weakHint: 'Questionable framing or bias',
    strongHint: 'Grounded, credible, balanced',
  },
] as const;

export const FIRST_COHORT_SIZE = 100;

export type EvalDimensionScores = Partial<Record<EvalDimensionKey, DimensionScore>>;

export type SuggestedAction = 'keep' | 'review' | 'retire';

export interface HumanEvaluation {
  verdict: EvalVerdict;
  dimensions: EvalDimensionScores;
  notes: string;
  updatedAt: string;
}

export interface LlmJudgment {
  verdict: EvalVerdict;
  confidence: number;
  overallScore: number;
  dimensions: Record<EvalDimensionKey, DimensionScore>;
  reasoning: string;
  matchedSignals: string[];
  suggestedAction: SuggestedAction;
  model: string;
  promptVersion: string;
  judgedAt: string;
}

export interface EvalTopicSlide {
  slideIndex: number;
  cardType: 'hook' | 'fact' | 'summary' | string;
  headline: string | null;
  body: string | null;
  mediaType: string | null;
  mediaUrl: string | null;
  mediaAttribution: string | null;
  sourceLabel: string | null;
  sourceUrl: string | null;
}

export interface EvalTopicSummary {
  id: string;
  cohortRank: number;
  inFirstCohort: boolean;
  title: string;
  category: string;
  parentCategory: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  extract: string;
  mediaUrl: string | null;
  mediaType: string | null;
  mediaSource: string | null;
  disputeLabel: string | null;
  contentNote: string | null;
  wordCount: number;
  factCount: number;
  qualityScore: number | null;
  publishedAt: string | null;
  retiredAt: string | null;
  human: HumanEvaluation | null;
  llm: LlmJudgment | null;
}

export interface EvalTopicDetail extends EvalTopicSummary {
  slides: EvalTopicSlide[];
}

export interface EvalStats {
  totalTopics: number;
  cohortSize: number;
  humanRatedTotal: number;
  humanRatedCohort: number;
  humanUp: number;
  humanDown: number;
  llmJudgedTotal: number;
  llmUp: number;
  llmDown: number;
  llmKeep: number;
  llmReview: number;
  llmRetire: number;
  overlapCount: number;
  agreementCount: number;
  agreementRate: number | null;
  retiredCount: number;
  dimensionAverages: Record<
    EvalDimensionKey,
    {
      upAvg: number | null;
      downAvg: number | null;
      delta: number | null;
      count: number;
    }
  >;
}

export interface EvalRubricState {
  customInstructions: string;
  synthesizedAt: string | null;
  synthesizedFromCount: number;
  updatedAt: string | null;
}

export interface JudgeConfigInfo {
  provider: 'local' | 'gemini';
  model: string;
  localUrl: string | null;
}

export interface CalibrationMismatch {
  topicId: string;
  title: string;
  category: string;
  humanVerdict: EvalVerdict;
  llmVerdict: EvalVerdict;
  confidence: number;
  overallScore: number;
  reasoning: string;
  humanNotes: string;
}

export interface CalibrationReport {
  sampleSize: number;
  agreementCount: number;
  agreementRate: number;
  truePositives: number;
  trueNegatives: number;
  falsePositives: number;
  falseNegatives: number;
  model: string;
  ranAt: string;
  mismatches: CalibrationMismatch[];
}

export interface BatchJudgeStatus {
  running: boolean;
  stopRequested: boolean;
  total: number;
  completed: number;
  failed: number;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
  lastTopicTitle: string | null;
  lastVerdict: EvalVerdict | null;
  recentLogs: Array<{
    topicId: string;
    title: string;
    status: 'ok' | 'error';
    verdict?: EvalVerdict;
    confidence?: number;
    error?: string;
    at: string;
  }>;
}

export interface EvalAuthStatus {
  authenticated: boolean;
  needsSetup: boolean;
  mode: 'env_key' | 'password';
}

export const DIMENSION_KEYS: readonly EvalDimensionKey[] = EVAL_DIMENSIONS.map((d) => d.key);

export function isValidVerdict(value: unknown): value is EvalVerdict {
  return value === 'up' || value === 'down';
}

export function isValidDimensionScore(value: unknown): value is DimensionScore {
  return value === 1 || value === 2 || value === 3;
}

export function sanitizeDimensions(input: unknown): EvalDimensionScores {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const src = input as Record<string, unknown>;
  const out: EvalDimensionScores = {};
  for (const key of DIMENSION_KEYS) {
    const val = src[key];
    if (isValidDimensionScore(val)) {
      out[key] = val;
    }
  }
  return out;
}
