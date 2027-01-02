import fs from 'fs';
import path from 'path';
import { pool } from '../src/db/index.ts';
import { DATA_DIR } from './paths.ts';
import { getCardsInPool } from './contentPool.ts';
import { readEvalSetting, writeEvalSetting } from './evalAuth.ts';
import {
  DIMENSION_KEYS,
  FIRST_COHORT_SIZE,
  sanitizeDimensions,
  type CalibrationReport,
  type DimensionScore,
  type EvalDimensionKey,
  type EvalRubricState,
  type EvalStats,
  type EvalTopicDetail,
  type EvalTopicSlide,
  type EvalTopicSummary,
  type EvalVerdict,
  type HumanEvaluation,
  type LlmJudgment,
} from '../src/types/eval.ts';

const EVALS_FILE = path.join(DATA_DIR, 'topicEvaluations.json');
const RUBRIC_KEY = 'rubric_state';
const CALIBRATION_KEY = 'last_calibration';

interface StoredEvalRecord {
  topicId: string;
  human: HumanEvaluation | null;
  llm: LlmJudgment | null;
  updatedAt: string;
}

const DEFAULT_RUBRIC: EvalRubricState = {
  customInstructions: '',
  synthesizedAt: null,
  synthesizedFromCount: 0,
  updatedAt: null,
};

let evalTableBackend: 'unknown' | 'pg' | 'file' = 'unknown';

const EVAL_TOPICS_CACHE_TTL_MS = Math.max(0, Number(process.env.EVAL_TOPICS_CACHE_TTL_MS) || 60_000);
let evalTopicsCache: { at: number; items: EvalTopicSummary[] } | null = null;

export function invalidateEvalTopicsCache(): void {
  evalTopicsCache = null;
}

function isMissingOrDeniedTableError(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === '42501' || code === '42P01';
}

export async function resolveEvalTableBackend(): Promise<'pg' | 'file'> {
  if (!pool) return 'file';
  if (evalTableBackend !== 'unknown') return evalTableBackend;
  try {
    const check = await pool.query(`SELECT to_regclass('public.topic_evaluations') AS tbl`);
    if (check.rows[0]?.tbl) {
      evalTableBackend = 'pg';
      return 'pg';
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS topic_evaluations (
        topic_id text PRIMARY KEY,
        human_verdict text,
        human_dimensions jsonb,
        human_notes text,
        human_updated_at timestamptz,
        llm_verdict text,
        llm_confidence real,
        llm_overall_score real,
        llm_dimensions jsonb,
        llm_reasoning text,
        llm_matched_signals jsonb,
        llm_suggested_action text,
        llm_model text,
        llm_prompt_version text,
        llm_judged_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    evalTableBackend = 'pg';
    return 'pg';
  } catch (err) {
    if (isMissingOrDeniedTableError(err)) {
      console.warn('[EvalStore] topic_evaluations table unavailable (run db:migrate to enable Postgres storage); using DATA_DIR/topicEvaluations.json.');
      evalTableBackend = 'file';
      return 'file';
    }
    throw err;
  }
}

export async function ensureEvalTables(): Promise<void> {
  await resolveEvalTableBackend();
}

function readLocalEvalMap(): Record<string, StoredEvalRecord> {
  try {
    if (!fs.existsSync(EVALS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(EVALS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, StoredEvalRecord>)
      : {};
  } catch {
    return {};
  }
}

function writeLocalEvalMap(map: Record<string, StoredEvalRecord>): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${EVALS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
  fs.renameSync(tmp, EVALS_FILE);
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const str = String(value);
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function mapDbRowToEvalRecord(row: Record<string, unknown>): StoredEvalRecord {
  const humanVerdict = row.human_verdict;
  const human: HumanEvaluation | null =
    humanVerdict === 'up' || humanVerdict === 'down'
      ? {
          verdict: humanVerdict,
          dimensions: sanitizeDimensions(row.human_dimensions),
          notes: typeof row.human_notes === 'string' ? row.human_notes : '',
          updatedAt: toIsoOrNull(row.human_updated_at) ?? new Date().toISOString(),
        }
      : null;

  const llmVerdict = row.llm_verdict;
  const llmDimsRaw = (row.llm_dimensions && typeof row.llm_dimensions === 'object'
    ? (row.llm_dimensions as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const llmDims = {} as Record<EvalDimensionKey, DimensionScore>;
  for (const key of DIMENSION_KEYS) {
    const v = Number(llmDimsRaw[key]);
    llmDims[key] = v === 1 || v === 3 ? v : 2;
  }

  const rawAction = row.llm_suggested_action;
  const suggestedAction =
    rawAction === 'keep' || rawAction === 'review' || rawAction === 'retire' ? rawAction : 'review';

  const llm: LlmJudgment | null =
    llmVerdict === 'up' || llmVerdict === 'down'
      ? {
          verdict: llmVerdict,
          confidence: Number.isFinite(Number(row.llm_confidence))
            ? Math.max(0, Math.min(1, Number(row.llm_confidence)))
            : 0.5,
          overallScore: Number.isFinite(Number(row.llm_overall_score))
            ? Math.max(1, Math.min(10, Number(row.llm_overall_score)))
            : 5,
          dimensions: llmDims,
          reasoning: typeof row.llm_reasoning === 'string' ? row.llm_reasoning : '',
          matchedSignals: Array.isArray(row.llm_matched_signals)
            ? row.llm_matched_signals.map((s) => String(s)).slice(0, 6)
            : [],
          suggestedAction,
          model: typeof row.llm_model === 'string' ? row.llm_model : 'gemini-helium',
          promptVersion: typeof row.llm_prompt_version === 'string' ? row.llm_prompt_version : 'v1',
          judgedAt: toIsoOrNull(row.llm_judged_at) ?? new Date().toISOString(),
        }
      : null;

  return {
    topicId: String(row.topic_id),
    human,
    llm,
    updatedAt: toIsoOrNull(row.updated_at) ?? new Date().toISOString(),
  };
}

export async function loadAllEvalRecords(): Promise<Map<string, StoredEvalRecord>> {
  const map = new Map<string, StoredEvalRecord>();
  if ((await resolveEvalTableBackend()) === 'pg' && pool) {
    const res = await pool.query(`
      SELECT
        topic_id,
        human_verdict,
        human_dimensions,
        human_notes,
        human_updated_at,
        llm_verdict,
        llm_confidence,
        llm_overall_score,
        llm_dimensions,
        llm_reasoning,
        llm_matched_signals,
        llm_suggested_action,
        llm_model,
        llm_prompt_version,
        llm_judged_at,
        updated_at
      FROM topic_evaluations
    `);
    for (const row of res.rows) {
      const rec = mapDbRowToEvalRecord(row as Record<string, unknown>);
      map.set(rec.topicId, rec);
    }
    return map;
  }
  const local = readLocalEvalMap();
  for (const [id, rec] of Object.entries(local)) {
    map.set(id, rec);
  }
  return map;
}

export async function saveHumanEvaluation(
  topicId: string,
  input: { verdict: EvalVerdict; dimensions: Partial<Record<EvalDimensionKey, DimensionScore>>; notes: string },
): Promise<HumanEvaluation> {
  const now = new Date().toISOString();
  const human: HumanEvaluation = {
    verdict: input.verdict,
    dimensions: sanitizeDimensions(input.dimensions),
    notes: input.notes.trim().slice(0, 4000),
    updatedAt: now,
  };

  if ((await resolveEvalTableBackend()) === 'pg' && pool) {
    await pool.query(
      `INSERT INTO topic_evaluations (
         topic_id, human_verdict, human_dimensions, human_notes, human_updated_at, updated_at
       ) VALUES ($1, $2, $3::jsonb, $4, $5::timestamptz, $5::timestamptz)
       ON CONFLICT (topic_id) DO UPDATE SET
         human_verdict = EXCLUDED.human_verdict,
         human_dimensions = EXCLUDED.human_dimensions,
         human_notes = EXCLUDED.human_notes,
         human_updated_at = EXCLUDED.human_updated_at,
         updated_at = EXCLUDED.updated_at`,
      [topicId, human.verdict, JSON.stringify(human.dimensions), human.notes, now],
    );
    invalidateEvalTopicsCache();
    return human;
  }

  const local = readLocalEvalMap();
  const existing = local[topicId];
  local[topicId] = {
    topicId,
    human,
    llm: existing?.llm ?? null,
    updatedAt: now,
  };
  writeLocalEvalMap(local);
  invalidateEvalTopicsCache();
  return human;
}

export async function clearHumanEvaluation(topicId: string): Promise<void> {
  const now = new Date().toISOString();
  if ((await resolveEvalTableBackend()) === 'pg' && pool) {
    await pool.query(
      `UPDATE topic_evaluations
       SET human_verdict = NULL,
           human_dimensions = NULL,
           human_notes = NULL,
           human_updated_at = NULL,
           updated_at = $2::timestamptz
       WHERE topic_id = $1`,
      [topicId, now],
    );
    invalidateEvalTopicsCache();
    return;
  }
  const local = readLocalEvalMap();
  if (local[topicId]) {
    local[topicId].human = null;
    local[topicId].updatedAt = now;
    writeLocalEvalMap(local);
    invalidateEvalTopicsCache();
  }
}

export async function saveLlmJudgment(topicId: string, judgment: LlmJudgment): Promise<LlmJudgment> {
  const now = new Date().toISOString();
  if ((await resolveEvalTableBackend()) === 'pg' && pool) {
    await pool.query(
      `INSERT INTO topic_evaluations (
         topic_id,
         llm_verdict,
         llm_confidence,
         llm_overall_score,
         llm_dimensions,
         llm_reasoning,
         llm_matched_signals,
         llm_suggested_action,
         llm_model,
         llm_prompt_version,
         llm_judged_at,
         updated_at
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8, $9, $10, $11::timestamptz, $12::timestamptz)
       ON CONFLICT (topic_id) DO UPDATE SET
         llm_verdict = EXCLUDED.llm_verdict,
         llm_confidence = EXCLUDED.llm_confidence,
         llm_overall_score = EXCLUDED.llm_overall_score,
         llm_dimensions = EXCLUDED.llm_dimensions,
         llm_reasoning = EXCLUDED.llm_reasoning,
         llm_matched_signals = EXCLUDED.llm_matched_signals,
         llm_suggested_action = EXCLUDED.llm_suggested_action,
         llm_model = EXCLUDED.llm_model,
         llm_prompt_version = EXCLUDED.llm_prompt_version,
         llm_judged_at = EXCLUDED.llm_judged_at,
         updated_at = EXCLUDED.updated_at`,
      [
        topicId,
        judgment.verdict,
        judgment.confidence,
        judgment.overallScore,
        JSON.stringify(judgment.dimensions),
        judgment.reasoning,
        JSON.stringify(judgment.matchedSignals),
        judgment.suggestedAction,
        judgment.model,
        judgment.promptVersion,
        judgment.judgedAt,
        now,
      ],
    );
    invalidateEvalTopicsCache();
    return judgment;
  }

  const local = readLocalEvalMap();
  const existing = local[topicId];
  local[topicId] = {
    topicId,
    human: existing?.human ?? null,
    llm: judgment,
    updatedAt: now,
  };
  writeLocalEvalMap(local);
  invalidateEvalTopicsCache();
  return judgment;
}

export async function loadRubricState(): Promise<EvalRubricState> {
  const saved = await readEvalSetting<Partial<EvalRubricState>>(RUBRIC_KEY);
  if (!saved) return { ...DEFAULT_RUBRIC };
  return {
    customInstructions: typeof saved.customInstructions === 'string' ? saved.customInstructions : '',
    synthesizedAt: typeof saved.synthesizedAt === 'string' ? saved.synthesizedAt : null,
    synthesizedFromCount: Number.isFinite(Number(saved.synthesizedFromCount))
      ? Number(saved.synthesizedFromCount)
      : 0,
    updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : null,
  };
}

export async function saveRubricState(next: EvalRubricState): Promise<EvalRubricState> {
  const sanitized: EvalRubricState = {
    customInstructions: next.customInstructions.trim().slice(0, 8000),
    synthesizedAt: next.synthesizedAt,
    synthesizedFromCount: next.synthesizedFromCount,
    updatedAt: new Date().toISOString(),
  };
  await writeEvalSetting(RUBRIC_KEY, sanitized);
  return sanitized;
}

export async function loadLastCalibration(): Promise<CalibrationReport | null> {
  return readEvalSetting<CalibrationReport>(CALIBRATION_KEY);
}

export async function saveLastCalibration(report: CalibrationReport): Promise<void> {
  await writeEvalSetting(CALIBRATION_KEY, report);
}

function parseQualityScore(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? Number(num.toFixed(3)) : null;
}

function sortTopicsForCohort(a: EvalTopicSummary, b: EvalTopicSummary): number {
  const aHasDeck = a.factCount >= 5 ? 1 : 0;
  const bHasDeck = b.factCount >= 5 ? 1 : 0;
  if (aHasDeck !== bHasDeck) return bHasDeck - aHasDeck;

  const aScore = a.qualityScore ?? -1;
  const bScore = b.qualityScore ?? -1;
  if (aScore !== bScore) return bScore - aScore;

  const aPub = a.publishedAt ?? '9999';
  const bPub = b.publishedAt ?? '9999';
  if (aPub !== bPub) return aPub.localeCompare(bPub);

  return a.id.localeCompare(b.id);
}

export async function evalTopicExists(topicId: string): Promise<boolean> {
  if (evalTopicsCache && Date.now() - evalTopicsCache.at < EVAL_TOPICS_CACHE_TTL_MS) {
    if (evalTopicsCache.items.some((t) => t.id === topicId)) return true;
  }
  if (pool) {
    const res = await pool.query(`SELECT 1 FROM topics WHERE id = $1 LIMIT 1`, [topicId]);
    return res.rows.length > 0;
  }
  return getCardsInPool().some((c) => c.id === topicId);
}

export async function listEvalTopics(opts: { includeRetired?: boolean; forceRefresh?: boolean } = {}): Promise<EvalTopicSummary[]> {
  if (
    !opts.forceRefresh &&
    EVAL_TOPICS_CACHE_TTL_MS > 0 &&
    evalTopicsCache &&
    Date.now() - evalTopicsCache.at < EVAL_TOPICS_CACHE_TTL_MS
  ) {
    return opts.includeRetired
      ? evalTopicsCache.items
      : evalTopicsCache.items.filter((t) => !t.retiredAt);
  }

  const evalMap = await loadAllEvalRecords();
  const summaries: EvalTopicSummary[] = [];

  if (pool) {
    const res = await pool.query(`
      SELECT
        t.id,
        t.title,
        t.category,
        t.extract,
        t.word_count,
        t.media_url,
        t.media_type,
        t.media_source,
        t.source_name,
        t.source_url,
        t.dispute_label,
        t.content_note,
        NULLIF(btrim(t.metadata->>'parentCategory'), '') AS parent_category,
        COALESCE(
          t.metadata->>'topicQualityScore',
          t.metadata->>'qualityScore',
          t.metadata->'deckExtras'->>'topicQualityScore'
        ) AS quality_score_raw,
        t.published_at,
        t.retired_at,
        COALESCE(c.fact_count, 0)::int AS fact_count
      FROM topics t
      LEFT JOIN (
        SELECT topic_id, count(*)::int AS fact_count
        FROM topic_cards
        WHERE card_type = 'fact'
        GROUP BY topic_id
      ) c ON c.topic_id = t.id
    `);

    for (const row of res.rows as Array<Record<string, unknown>>) {
      const id = String(row.id);
      const evalRec = evalMap.get(id);
      summaries.push({
        id,
        cohortRank: 0,
        inFirstCohort: false,
        title: String(row.title ?? ''),
        category: String(row.category ?? 'UNCATEGORIZED'),
        parentCategory: typeof row.parent_category === 'string' ? row.parent_category : null,
        sourceName: typeof row.source_name === 'string' ? row.source_name : null,
        sourceUrl: typeof row.source_url === 'string' ? row.source_url : null,
        extract: typeof row.extract === 'string' ? row.extract : '',
        mediaUrl: typeof row.media_url === 'string' ? row.media_url : null,
        mediaType: typeof row.media_type === 'string' ? row.media_type : null,
        mediaSource: typeof row.media_source === 'string' ? row.media_source : null,
        disputeLabel: typeof row.dispute_label === 'string' ? row.dispute_label : null,
        contentNote: typeof row.content_note === 'string' ? row.content_note : null,
        wordCount: Number.isFinite(Number(row.word_count)) ? Number(row.word_count) : 0,
        factCount: Number.isFinite(Number(row.fact_count)) ? Number(row.fact_count) : 0,
        qualityScore: parseQualityScore(row.quality_score_raw),
        publishedAt: toIsoOrNull(row.published_at),
        retiredAt: toIsoOrNull(row.retired_at),
        human: evalRec?.human ?? null,
        llm: evalRec?.llm ?? null,
      });
    }
  } else {
    for (const card of getCardsInPool()) {
      const evalRec = evalMap.get(card.id);
      summaries.push({
        id: card.id,
        cohortRank: 0,
        inFirstCohort: false,
        title: card.title,
        category: card.metadata?.narrativeGroup || 'UNCATEGORIZED',
        parentCategory: card.metadata?.parentCategory || null,
        sourceName: card.metadata?.sourceName || 'Wikipedia',
        sourceUrl: card.sourceUrl || null,
        extract: card.hookSection?.rawText || '',
        mediaUrl: card.imageUrl || card.videoThumbnailUrl || null,
        mediaType: card.mediaType || null,
        mediaSource: card.mediaSource || null,
        disputeLabel: card.disputeLabel || card.metadata?.disputeLabel || null,
        contentNote: card.contentNote || card.metadata?.contentNote || null,
        wordCount: card.wordCount ?? (card.hookSection?.rawText?.split(/\s+/).filter(Boolean).length || 0),
        factCount: card.facts?.length ?? 0,
        qualityScore: typeof card.topicQualityScore === 'number' ? card.topicQualityScore : null,
        publishedAt: card.addedAt ?? null,
        retiredAt: null,
        human: evalRec?.human ?? null,
        llm: evalRec?.llm ?? null,
      });
    }
  }

  summaries.sort(sortTopicsForCohort);

  let activeRank = 0;
  for (const item of summaries) {
    if (!item.retiredAt) {
      activeRank += 1;
      item.cohortRank = activeRank;
      item.inFirstCohort = activeRank <= FIRST_COHORT_SIZE;
    } else {
      item.cohortRank = summaries.length;
      item.inFirstCohort = false;
    }
  }

  if (EVAL_TOPICS_CACHE_TTL_MS > 0) {
    evalTopicsCache = { at: Date.now(), items: summaries };
  }

  return opts.includeRetired ? summaries : summaries.filter((t) => !t.retiredAt);
}

export async function getEvalTopicDetail(
  topicId: string,
  preloadedSummary?: EvalTopicSummary,
): Promise<EvalTopicDetail | null> {
  const summary =
    preloadedSummary ??
    (await listEvalTopics({ includeRetired: true })).find((t) => t.id === topicId);
  if (!summary) return null;

  let slides: EvalTopicSlide[] = [];

  if (pool) {
    const res = await pool.query(
      `SELECT slide_index, card_type, headline, body, media_type, media_url, media_attribution, source_label, source_url
       FROM topic_cards
       WHERE topic_id = $1
       ORDER BY slide_index ASC`,
      [topicId],
    );
    slides = (res.rows as Array<Record<string, unknown>>).map((r) => ({
      slideIndex: Number(r.slide_index),
      cardType: String(r.card_type ?? 'fact'),
      headline: typeof r.headline === 'string' ? r.headline : null,
      body: typeof r.body === 'string' ? r.body : null,
      mediaType: typeof r.media_type === 'string' ? r.media_type : null,
      mediaUrl: typeof r.media_url === 'string' ? r.media_url : null,
      mediaAttribution: typeof r.media_attribution === 'string' ? r.media_attribution : null,
      sourceLabel: typeof r.source_label === 'string' ? r.source_label : null,
      sourceUrl: typeof r.source_url === 'string' ? r.source_url : null,
    }));
  } else {
    const card = getCardsInPool().find((c) => c.id === topicId);
    if (card) {
      slides = [
        {
          slideIndex: 0,
          cardType: 'hook',
          headline: card.hookSection?.title || card.title,
          body: card.hookSection?.rawText || '',
          mediaType: card.mediaType || null,
          mediaUrl: card.imageUrl || card.videoThumbnailUrl || null,
          mediaAttribution: card.leadAttribution || null,
          sourceLabel: card.metadata?.sourceName || 'Wikipedia',
          sourceUrl: card.sourceUrl || null,
        },
        ...(card.facts || []).map((f, idx) => ({
          slideIndex: idx + 1,
          cardType: 'fact',
          headline: f.title,
          body: f.text,
          mediaType: f.mediaType || null,
          mediaUrl: f.mediaUrl || f.videoThumbnailUrl || null,
          mediaAttribution: f.mediaAttribution || null,
          sourceLabel: null,
          sourceUrl: null,
        })),
      ];
    }
  }

  return { ...summary, slides };
}

export async function getEvalTopicDetailsBatch(
  topicIds: string[],
  preloadedSummaries?: EvalTopicSummary[],
): Promise<Map<string, EvalTopicDetail>> {
  const out = new Map<string, EvalTopicDetail>();
  if (topicIds.length === 0) return out;

  const all = preloadedSummaries ?? (await listEvalTopics({ includeRetired: true }));
  const wanted = new Set(topicIds);
  const summaryMap = new Map<string, EvalTopicSummary>();
  for (const t of all) {
    if (wanted.has(t.id)) summaryMap.set(t.id, t);
  }

  const slidesMap = new Map<string, EvalTopicSlide[]>();
  if (pool) {
    const res = await pool.query(
      `SELECT topic_id, slide_index, card_type, headline, body, media_type, media_url, media_attribution, source_label, source_url
       FROM topic_cards
       WHERE topic_id = ANY($1::text[])
       ORDER BY topic_id ASC, slide_index ASC`,
      [topicIds],
    );
    for (const r of res.rows as Array<Record<string, unknown>>) {
      const tid = String(r.topic_id);
      const list = slidesMap.get(tid) ?? [];
      list.push({
        slideIndex: Number(r.slide_index),
        cardType: String(r.card_type ?? 'fact'),
        headline: typeof r.headline === 'string' ? r.headline : null,
        body: typeof r.body === 'string' ? r.body : null,
        mediaType: typeof r.media_type === 'string' ? r.media_type : null,
        mediaUrl: typeof r.media_url === 'string' ? r.media_url : null,
        mediaAttribution: typeof r.media_attribution === 'string' ? r.media_attribution : null,
        sourceLabel: typeof r.source_label === 'string' ? r.source_label : null,
        sourceUrl: typeof r.source_url === 'string' ? r.source_url : null,
      });
      slidesMap.set(tid, list);
    }
  }

  for (const id of topicIds) {
    const summary = summaryMap.get(id);
    if (!summary) continue;
    let slides = slidesMap.get(id) ?? [];
    if (!pool) {
      const card = getCardsInPool().find((c) => c.id === id);
      if (card) {
        slides = [
          {
            slideIndex: 0,
            cardType: 'hook',
            headline: card.hookSection?.title || card.title,
            body: card.hookSection?.rawText || '',
            mediaType: card.mediaType || null,
            mediaUrl: card.imageUrl || card.videoThumbnailUrl || null,
            mediaAttribution: card.leadAttribution || null,
            sourceLabel: card.metadata?.sourceName || 'Wikipedia',
            sourceUrl: card.sourceUrl || null,
          },
          ...(card.facts || []).map((f, idx) => ({
            slideIndex: idx + 1,
            cardType: 'fact',
            headline: f.title,
            body: f.text,
            mediaType: f.mediaType || null,
            mediaUrl: f.mediaUrl || f.videoThumbnailUrl || null,
            mediaAttribution: f.mediaAttribution || null,
            sourceLabel: null,
            sourceUrl: null,
          })),
        ];
      }
    }
    out.set(id, { ...summary, slides });
  }

  return out;
}

export async function setTopicRetiredState(topicId: string, retired: boolean): Promise<{ ok: boolean; retiredAt: string | null }> {
  if (!pool) {
    return { ok: false, retiredAt: null };
  }
  const now = retired ? new Date().toISOString() : null;
  const res = await pool.query(
    `UPDATE topics SET retired_at = $2::timestamptz WHERE id = $1 RETURNING id`,
    [topicId, now],
  );
  if (res.rows.length === 0) {
    return { ok: false, retiredAt: null };
  }
  invalidateEvalTopicsCache();
  return { ok: true, retiredAt: now };
}

export function computeEvalStats(topics: EvalTopicSummary[]): EvalStats {
  const active = topics.filter((t) => !t.retiredAt);
  const retiredCount = topics.length - active.length;
  const cohortTopics = active.filter((t) => t.inFirstCohort);

  let humanRatedTotal = 0;
  let humanRatedCohort = 0;
  let humanUp = 0;
  let humanDown = 0;
  let llmJudgedTotal = 0;
  let llmUp = 0;
  let llmDown = 0;
  let llmKeep = 0;
  let llmReview = 0;
  let llmRetire = 0;
  let overlapCount = 0;
  let agreementCount = 0;

  const dimBuckets: Record<EvalDimensionKey, { up: number[]; down: number[] }> = {
    hookIntrigue: { up: [], down: [] },
    narrativeArc: { up: [], down: [] },
    clarity: { up: [], down: [] },
    mediaFit: { up: [], down: [] },
    topicWorthiness: { up: [], down: [] },
    factualTrust: { up: [], down: [] },
  };

  for (const t of active) {
    if (t.human) {
      humanRatedTotal += 1;
      if (t.inFirstCohort) humanRatedCohort += 1;
      if (t.human.verdict === 'up') humanUp += 1;
      else humanDown += 1;

      for (const key of DIMENSION_KEYS) {
        const val = t.human.dimensions[key];
        if (val) dimBuckets[key][t.human.verdict].push(val);
      }
    }
    if (t.llm) {
      llmJudgedTotal += 1;
      if (t.llm.verdict === 'up') llmUp += 1;
      else llmDown += 1;
      if (t.llm.suggestedAction === 'keep') llmKeep += 1;
      else if (t.llm.suggestedAction === 'retire') llmRetire += 1;
      else llmReview += 1;
    }
    if (t.human && t.llm) {
      overlapCount += 1;
      if (t.human.verdict === t.llm.verdict) agreementCount += 1;
    }
  }

  const avg = (arr: number[]): number | null => {
    if (arr.length === 0) return null;
    return Number((arr.reduce((sum, n) => sum + n, 0) / arr.length).toFixed(2));
  };

  const dimensionAverages = {} as EvalStats['dimensionAverages'];
  for (const key of DIMENSION_KEYS) {
    const upAvg = avg(dimBuckets[key].up);
    const downAvg = avg(dimBuckets[key].down);
    dimensionAverages[key] = {
      upAvg,
      downAvg,
      delta: upAvg !== null && downAvg !== null ? Number((upAvg - downAvg).toFixed(2)) : null,
      count: dimBuckets[key].up.length + dimBuckets[key].down.length,
    };
  }

  return {
    totalTopics: active.length,
    cohortSize: Math.min(FIRST_COHORT_SIZE, cohortTopics.length || FIRST_COHORT_SIZE),
    humanRatedTotal,
    humanRatedCohort,
    humanUp,
    humanDown,
    llmJudgedTotal,
    llmUp,
    llmDown,
    llmKeep,
    llmReview,
    llmRetire,
    overlapCount,
    agreementCount,
    agreementRate: overlapCount > 0 ? Number((agreementCount / overlapCount).toFixed(4)) : null,
    retiredCount,
    dimensionAverages,
  };
}
