import express from 'express';
import rateLimit from 'express-rate-limit';
import {
  DIMENSION_KEYS,
  isValidVerdict,
  sanitizeDimensions,
} from '../src/types/eval.ts';
import {
  claimEvalStudioPassword,
  getEvalAuthStatus,
  loginEvalStudio,
  requireEvalAuth,
} from './evalAuth.ts';
import {
  clearHumanEvaluation,
  computeEvalStats,
  evalTopicExists,
  getEvalTopicDetail,
  listEvalTopics,
  loadLastCalibration,
  loadRubricState,
  saveHumanEvaluation,
  saveRubricState,
  setTopicRetiredState,
} from './evalStore.ts';
import {
  getActiveJudgeConfig,
  getBatchJudgeStatus,
  judgeSingleTopicById,
  requestStopBatchJudge,
  runCalibrationCheck,
  startBatchJudge,
  synthesizeRubricFromHumanEvals,
} from './evalJudge.ts';

function safeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function errorStatusForMessage(msg: string): number {
  if (/not found/i.test(msg)) return 404;
  if (/API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) return 502;
  if (/GEMINI_API_KEY is not configured/i.test(msg)) return 503;
  if (/RESOURCE_EXHAUSTED|429/i.test(msg)) return 429;
  if (/already in progress/i.test(msg)) return 409;
  if (/Rate at least|No matching unjudged/i.test(msg)) return 400;
  return 500;
}

export function createEvalRouter(): express.Router {
  const router = express.Router();

  const authLimiter = rateLimit({
    windowMs: 60_000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many sign-in attempts. Wait a minute and try again.' },
  });

  const evalWriteLimiter = rateLimit({
    windowMs: 60_000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many evaluation requests. Slow down slightly.' },
  });

  const judgeLimiter = rateLimit({
    windowMs: 60_000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many judge requests. Wait a moment before retrying.' },
  });

  // ── Public auth endpoints ──────────────────────────────────────────────
  router.get('/auth/status', async (req, res) => {
    try {
      const status = await getEvalAuthStatus(req);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read auth status' });
    }
  });

  router.post('/auth/setup', authLimiter, async (req, res) => {
    try {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const result = await claimEvalStudioPassword(password);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json({ token: result.token, expiresAt: result.expiresAt });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Setup failed' });
    }
  });

  router.post('/auth/login', authLimiter, async (req, res) => {
    try {
      const secret = typeof req.body?.secret === 'string' ? req.body.secret : '';
      const result = await loginEvalStudio(secret);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ token: result.token, expiresAt: result.expiresAt });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Sign-in failed' });
    }
  });

  // All remaining routes require a verified Eval Studio bearer token.
  router.use(requireEvalAuth);

  // ── Topics & Stats ─────────────────────────────────────────────────────
  router.get('/topics', async (req, res) => {
    try {
      const includeRetired = req.query.includeRetired === 'true';
      const cohortOnly = req.query.cohort === 'first100';
      const all = await listEvalTopics({ includeRetired: true });
      const stats = computeEvalStats(all);
      let topics = includeRetired ? all : all.filter((t) => !t.retiredAt);
      if (cohortOnly) {
        topics = topics.filter((t) => t.inFirstCohort);
      }
      res.json({ topics, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load topics' });
    }
  });

  router.get('/topics/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id || id.length > 200) {
        res.status(400).json({ error: 'Invalid topic id' });
        return;
      }
      const detail = await getEvalTopicDetail(id);
      if (!detail) {
        res.status(404).json({ error: 'Topic not found' });
        return;
      }
      res.json({ topic: detail });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load topic' });
    }
  });

  // ── Human Evaluation CRUD ──────────────────────────────────────────────
  router.post('/topics/:id/human', evalWriteLimiter, async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id || id.length > 200) {
        res.status(400).json({ error: 'Invalid topic id' });
        return;
      }
      const exists = await evalTopicExists(id);
      if (!exists) {
        res.status(404).json({ error: 'Topic not found' });
        return;
      }
      const verdict = req.body?.verdict;
      if (!isValidVerdict(verdict)) {
        res.status(400).json({ error: 'Verdict must be "up" or "down".' });
        return;
      }
      const dimensions = sanitizeDimensions(req.body?.dimensions);
      const notes = typeof req.body?.notes === 'string' ? req.body.notes : '';
      const human = await saveHumanEvaluation(id, { verdict, dimensions, notes });
      const stats = computeEvalStats(await listEvalTopics({ includeRetired: true }));
      res.json({ human, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save rating' });
    }
  });

  router.delete('/topics/:id/human', evalWriteLimiter, async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id || id.length > 200) {
        res.status(400).json({ error: 'Invalid topic id' });
        return;
      }
      await clearHumanEvaluation(id);
      const stats = computeEvalStats(await listEvalTopics({ includeRetired: true }));
      res.json({ ok: true, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to clear rating' });
    }
  });

  router.post('/topics/:id/retire', evalWriteLimiter, async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id || id.length > 200) {
        res.status(400).json({ error: 'Invalid topic id' });
        return;
      }
      const retired = Boolean(req.body?.retired);
      const result = await setTopicRetiredState(id, retired);
      if (!result.ok) {
        res.status(404).json({ error: 'Topic not found or database unavailable' });
        return;
      }
      const stats = computeEvalStats(await listEvalTopics({ includeRetired: true }));
      res.json({ retiredAt: result.retiredAt, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update topic state' });
    }
  });

  // ── Rubric ─────────────────────────────────────────────────────────────
  router.get('/rubric', async (_req, res) => {
    try {
      const [rubric, calibration] = await Promise.all([loadRubricState(), loadLastCalibration()]);
      res.json({ rubric, calibration, judgeConfig: getActiveJudgeConfig() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load rubric' });
    }
  });

  router.put('/rubric', evalWriteLimiter, async (req, res) => {
    try {
      const customInstructions = typeof req.body?.customInstructions === 'string'
        ? req.body.customInstructions
        : '';
      const current = await loadRubricState();
      const saved = await saveRubricState({
        ...current,
        customInstructions,
      });
      res.json({ rubric: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save rubric' });
    }
  });

  router.post('/rubric/synthesize', judgeLimiter, async (_req, res) => {
    try {
      const draft = await synthesizeRubricFromHumanEvals();
      const saved = await saveRubricState(draft);
      res.json({ rubric: saved });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to synthesize rubric';
      res.status(errorStatusForMessage(msg)).json({ error: msg });
    }
  });

  // ── LLM Judge ──────────────────────────────────────────────────────────
  router.post('/judge/topic/:id', judgeLimiter, async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id || id.length > 200) {
        res.status(400).json({ error: 'Invalid topic id' });
        return;
      }
      const llm = await judgeSingleTopicById(id);
      const stats = computeEvalStats(await listEvalTopics({ includeRetired: true }));
      res.json({ llm, stats });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to judge topic';
      res.status(errorStatusForMessage(msg)).json({ error: msg });
    }
  });

  router.post('/judge/calibrate', judgeLimiter, async (req, res) => {
    try {
      const rawSize = Number(req.body?.sampleSize);
      const sampleSize = Number.isFinite(rawSize) ? Math.max(4, Math.min(30, rawSize)) : 10;
      const report = await runCalibrationCheck(sampleSize);
      const stats = computeEvalStats(await listEvalTopics({ includeRetired: true }));
      res.json({ report, stats });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Calibration failed';
      res.status(errorStatusForMessage(msg)).json({ error: msg });
    }
  });

  router.post('/judge/start', judgeLimiter, async (req, res) => {
    try {
      const rawLimit = req.body?.limit;
      const limit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.floor(rawLimit)
        : undefined;
      const forceRejudge = Boolean(req.body?.forceRejudge);
      const includeHumanRated = Boolean(req.body?.includeHumanRated);
      const status = await startBatchJudge({ limit, forceRejudge, includeHumanRated });
      res.status(202).json({ status });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start batch judge';
      res.status(errorStatusForMessage(msg)).json({ error: msg });
    }
  });

  router.post('/judge/stop', (_req, res) => {
    res.json({ status: requestStopBatchJudge() });
  });

  router.get('/judge/status', (_req, res) => {
    res.json({ status: getBatchJudgeStatus() });
  });

  // ── Export ─────────────────────────────────────────────────────────────
  router.get('/export', async (req, res) => {
    try {
      const format = req.query.format === 'csv' ? 'csv' : 'json';
      const [topics, rubric, calibration] = await Promise.all([
        listEvalTopics({ includeRetired: true }),
        loadRubricState(),
        loadLastCalibration(),
      ]);
      const stats = computeEvalStats(topics);

      if (format === 'csv') {
        const headers = [
          'topic_id',
          'cohort_rank',
          'in_first_100',
          'title',
          'category',
          'fact_count',
          'quality_score',
          'retired_at',
          'human_verdict',
          ...DIMENSION_KEYS.map((k) => `human_${k}`),
          'human_notes',
          'llm_verdict',
          'llm_suggested_action',
          'llm_overall_score',
          'llm_confidence',
          ...DIMENSION_KEYS.map((k) => `llm_${k}`),
          'llm_reasoning',
          'llm_matched_signals',
          'llm_model',
        ];
        const rows = topics.map((t) => [
          t.id,
          t.cohortRank,
          t.inFirstCohort ? 'yes' : 'no',
          t.title,
          t.category,
          t.factCount,
          t.qualityScore ?? '',
          t.retiredAt ?? '',
          t.human?.verdict ?? '',
          ...DIMENSION_KEYS.map((k) => t.human?.dimensions[k] ?? ''),
          t.human?.notes ?? '',
          t.llm?.verdict ?? '',
          t.llm?.suggestedAction ?? '',
          t.llm?.overallScore ?? '',
          t.llm?.confidence ?? '',
          ...DIMENSION_KEYS.map((k) => t.llm?.dimensions[k] ?? ''),
          t.llm?.reasoning ?? '',
          t.llm?.matchedSignals?.join('; ') ?? '',
          t.llm?.model ?? '',
        ]);
        const csv = [
          headers.map(safeCsvCell).join(','),
          ...rows.map((r) => r.map(safeCsvCell).join(',')),
        ].join('\n');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="riffle-topic-evals.csv"');
        res.send(csv);
        return;
      }

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="riffle-topic-evals.json"');
      res.send(JSON.stringify({ exportedAt: new Date().toISOString(), stats, rubric, calibration, topics }, null, 2));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Export failed' });
    }
  });

  return router;
}
