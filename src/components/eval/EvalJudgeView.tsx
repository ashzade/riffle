import React, { useEffect, useState } from 'react';
import { Loader2, Play, Scale, Square, CheckCircle2, AlertCircle } from 'lucide-react';
import {
  EVAL_DIMENSIONS,
  type BatchJudgeStatus,
  type CalibrationReport,
  type EvalRubricState,
  type EvalStats,
  type JudgeConfigInfo,
} from '../../types/eval';
import {
  fetchBatchJudgeStatus,
  fetchRubricAndCalibration,
  runCalibration,
  saveRubricInstructions,
  startBatchJudgeJob,
  stopBatchJudgeJob,
  synthesizeRubric,
} from '../../services/evalApi';

interface EvalJudgeViewProps {
  stats: EvalStats;
  onRefreshTopics: () => Promise<void>;
  onInspectTopic: (topicId: string) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

export function EvalJudgeView({
  stats,
  onRefreshTopics,
  onInspectTopic,
  onToast,
}: EvalJudgeViewProps) {
  const [rubric, setRubric] = useState<EvalRubricState>({
    customInstructions: '',
    synthesizedAt: null,
    synthesizedFromCount: 0,
    updatedAt: null,
  });
  const [calibration, setCalibration] = useState<CalibrationReport | null>(null);
  const [judgeConfig, setJudgeConfig] = useState<JudgeConfigInfo | null>(null);
  const [job, setJob] = useState<BatchJudgeStatus | null>(null);

  const [rubricDraft, setRubricDraft] = useState('');
  const [savingRubric, setSavingRubric] = useState(false);
  const [synthesizing, setSynthesizing] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [sampleSize, setSampleSize] = useState(10);

  const [batchLimit, setBatchLimit] = useState<number>(25);
  const [forceRejudge, setForceRejudge] = useState(false);
  const [startingBatch, setStartingBatch] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchRubricAndCalibration(), fetchBatchJudgeStatus()])
      .then(([rc, st]) => {
        if (cancelled) return;
        setRubric(rc.rubric);
        setRubricDraft(rc.rubric.customInstructions);
        setCalibration(rc.calibration);
        setJudgeConfig(rc.judgeConfig);
        setJob(st.status);
      })
      .catch((err) => {
        if (!cancelled) onToast(err instanceof Error ? err.message : 'Failed to load judge state', 'error');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll running batch job status every 2 seconds.
  useEffect(() => {
    if (!job?.running) return;
    const timer = setInterval(() => {
      fetchBatchJudgeStatus()
        .then((res) => {
          setJob(res.status);
          if (!res.status.running) {
            void onRefreshTopics();
            if (res.status.failed > 0 && res.status.completed === 0) {
              onToast(res.status.lastError || 'Batch run encountered errors', 'error');
            } else {
              onToast(`Batch finished: ${res.status.completed} judged${res.status.failed > 0 ? `, ${res.status.failed} failed` : ''}`);
            }
          }
        })
        .catch(() => {
          // keep polling gently on transient error
        });
    }, 2000);
    return () => clearInterval(timer);
  }, [job?.running]);

  async function handleSaveRubric() {
    setSavingRubric(true);
    try {
      const res = await saveRubricInstructions(rubricDraft);
      setRubric(res.rubric);
      onToast('Saved rubric instructions');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save rubric', 'error');
    } finally {
      setSavingRubric(false);
    }
  }

  async function handleSynthesize() {
    setSynthesizing(true);
    try {
      const res = await synthesizeRubric();
      setRubric(res.rubric);
      setRubricDraft(res.rubric.customInstructions);
      onToast(`Drafted rubric from ${res.rubric.synthesizedFromCount} rated topics`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not synthesize rubric', 'error');
    } finally {
      setSynthesizing(false);
    }
  }

  async function handleCalibrate() {
    setCalibrating(true);
    try {
      const res = await runCalibration(sampleSize);
      setCalibration(res.report);
      await onRefreshTopics();
      onToast(`Calibration done: ${Math.round(res.report.agreementRate * 100)}% agreement`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Calibration failed', 'error');
    } finally {
      setCalibrating(false);
    }
  }

  async function handleStartBatch() {
    setStartingBatch(true);
    try {
      const res = await startBatchJudgeJob({
        limit: batchLimit === 0 ? undefined : batchLimit,
        forceRejudge,
        includeHumanRated: false,
      });
      setJob(res.status);
      onToast(`Started judging ${res.status.total} topic(s)`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to start batch judge', 'error');
    } finally {
      setStartingBatch(false);
    }
  }

  async function handleStopBatch() {
    try {
      const res = await stopBatchJudgeJob();
      setJob(res.status);
      onToast('Stopping batch run after in-flight topics…');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to stop batch', 'error');
    }
  }

  const remainingUnjudged = Math.max(0, stats.totalTopics - stats.humanRatedTotal - stats.llmJudgedTotal + stats.overlapCount);
  const progressPct =
    job && job.total > 0 ? Math.min(100, Math.round(((job.completed + job.failed) / job.total) * 100)) : 0;

  return (
    <div className="flex-1 lg:overflow-y-auto bg-slate-50 p-4 lg:p-8">
      <div className="max-w-6xl mx-auto space-y-5 lg:space-y-6">
        {/* Top Metrics */}
        <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
          <div className="p-5">
            <p className="text-xs text-slate-500">Human examples</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 mt-1">
              {stats.humanRatedTotal}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {stats.humanUp} up · {stats.humanDown} down
            </p>
          </div>
          <div className="p-5">
            <p className="text-xs text-slate-500">Remaining unjudged</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 mt-1">
              {remainingUnjudged}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {stats.llmJudgedTotal} judged so far
            </p>
          </div>
          <div className="p-5">
            <p className="text-xs text-slate-500">Last calibration</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 mt-1">
              {calibration ? `${Math.round(calibration.agreementRate * 100)}%` : '—'}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {calibration ? `${calibration.agreementCount}/${calibration.sampleSize} matched` : 'Not run yet'}
            </p>
          </div>
          <div className="p-5">
            <p className="text-xs text-slate-500">Judge outcomes</p>
            <p className="font-mono text-lg font-semibold tabular-nums text-slate-900 mt-2">
              {stats.llmKeep} keep · {stats.llmRetire} retire
            </p>
            <p className="text-xs text-slate-500 mt-1 tabular-nums">
              {stats.llmReview} review
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          {/* Taste Rubric & Dimension Signals */}
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  1. Taste rubric
                </h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Combine your written notes with a synthesized rubric. Every LLM judge call sees these rules alongside your closest thumbs-up and thumbs-down examples.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleSynthesize()}
                disabled={synthesizing || stats.humanRatedTotal < 3}
                className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                {synthesizing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin riffle-motion" />
                ) : (
                  <Scale className="w-3.5 h-3.5 text-[#18623D]" />
                )}
                Draft from notes
              </button>
            </div>

            <textarea
              aria-label="Custom judging rubric instructions"
              rows={8}
              value={rubricDraft}
              onChange={(e) => setRubricDraft(e.target.value)}
              placeholder="Write specific rules or click Draft from notes after rating 3+ topics (e.g., reject dry biography leads, reward surprising science mechanisms, require strong archival imagery on the hook)…"
              className="w-full p-3.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#18623D] leading-relaxed resize-y"
            />

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500">
                {rubric.synthesizedAt
                  ? `Drafted from ${rubric.synthesizedFromCount} rated topics`
                  : 'Manual or auto-drafted rules'}
              </span>
              <button
                type="button"
                onClick={() => void handleSaveRubric()}
                disabled={savingRubric || rubricDraft === rubric.customInstructions}
                className="h-9 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                {savingRubric ? 'Saving…' : 'Save rubric'}
              </button>
            </div>

            <div className="pt-5 border-t border-slate-200 space-y-3">
              <div className="flex items-baseline justify-between">
                <h3 className="text-sm font-semibold text-slate-900">Your dimension signal</h3>
                <span className="text-xs text-slate-500">Avg 1–3 (Up vs Down)</span>
              </div>
              <div className="space-y-2.5">
                {EVAL_DIMENSIONS.map((dim) => {
                  const row = stats.dimensionAverages[dim.key];
                  const upPct = row?.upAvg ? (row.upAvg / 3) * 100 : 0;
                  const downPct = row?.downAvg ? (row.downAvg / 3) * 100 : 0;
                  return (
                    <div key={dim.key} className="space-y-1">
                      <div className="flex items-baseline justify-between text-xs">
                        <span className="font-medium text-slate-700">{dim.label}</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {row?.upAvg !== null ? row.upAvg.toFixed(2) : '—'} up ·{' '}
                          {row?.downAvg !== null ? row.downAvg.toFixed(2) : '—'} down
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                          <div className="h-full bg-emerald-600" style={{ width: `${upPct}%` }} />
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                          <div className="h-full bg-red-500" style={{ width: `${downPct}%` }} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Calibration + Batch Run */}
          <div className="space-y-6">
            {/* Step 2: Calibration */}
            <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  2. Calibrate on your ratings
                </h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Runs leave-one-out checks on a balanced sample of topics you already rated, measuring how well the judge predicts your verdict before judging the rest.
                </p>
              </div>

              <div className="flex items-center gap-3 flex-wrap">
                <select
                  aria-label="Calibration sample size"
                  value={sampleSize}
                  onChange={(e) => setSampleSize(Number(e.target.value))}
                  className="h-9 px-3 text-xs font-medium bg-white border border-slate-300 rounded-lg text-slate-800"
                >
                  <option value={6}>6 topics</option>
                  <option value={10}>10 topics</option>
                  <option value={16}>16 topics</option>
                  <option value={24}>24 topics</option>
                </select>
                <button
                  type="button"
                  onClick={() => void handleCalibrate()}
                  disabled={calibrating || stats.humanRatedTotal < 4}
                  className="h-9 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  {calibrating && <Loader2 className="w-3.5 h-3.5 animate-spin riffle-motion" />}
                  Run calibration
                </button>
              </div>

              {calibration && (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="grid grid-cols-4 gap-2 text-center">
                    <div className="py-2 px-1 bg-slate-50 border border-slate-200 rounded-lg">
                      <p className="font-mono text-sm font-semibold tabular-nums text-emerald-700">
                        {calibration.truePositives}
                      </p>
                      <p className="text-[11px] text-slate-500">True Up</p>
                    </div>
                    <div className="py-2 px-1 bg-slate-50 border border-slate-200 rounded-lg">
                      <p className="font-mono text-sm font-semibold tabular-nums text-emerald-700">
                        {calibration.trueNegatives}
                      </p>
                      <p className="text-[11px] text-slate-500">True Down</p>
                    </div>
                    <div className="py-2 px-1 bg-slate-50 border border-slate-200 rounded-lg">
                      <p className="font-mono text-sm font-semibold tabular-nums text-amber-700">
                        {calibration.falsePositives}
                      </p>
                      <p className="text-[11px] text-slate-500">False Up</p>
                    </div>
                    <div className="py-2 px-1 bg-slate-50 border border-slate-200 rounded-lg">
                      <p className="font-mono text-sm font-semibold tabular-nums text-amber-700">
                        {calibration.falseNegatives}
                      </p>
                      <p className="text-[11px] text-slate-500">False Down</p>
                    </div>
                  </div>

                  {calibration.mismatches.length > 0 && (
                    <div className="space-y-2 max-h-56 overflow-y-auto">
                      <p className="text-xs font-medium text-slate-700">
                        Disagreements ({calibration.mismatches.length})
                      </p>
                      {calibration.mismatches.map((m) => (
                        <button
                          key={m.topicId}
                          type="button"
                          onClick={() => onInspectTopic(m.topicId)}
                          className="w-full text-left p-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-slate-900 truncate">{m.title}</span>
                            <span className="font-mono text-[11px] text-amber-700 whitespace-nowrap shrink-0">
                              You: {m.humanVerdict} · AI: {m.llmVerdict}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-600 line-clamp-2">{m.reasoning}</p>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Step 3: Batch Run */}
            <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  3. Judge remaining topics
                </h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  {judgeConfig?.provider === 'local'
                    ? `Scores unrated topics using your local LLM (${judgeConfig.model} at ${judgeConfig.localUrl}) and saves every result immediately so you can stop and resume at any time.`
                    : 'Scores unrated topics using Gemini and saves every result immediately so you can stop and resume at any time.'}
                </p>
              </div>

              <div className="flex items-center gap-3 flex-wrap">
                <select
                  aria-label="Batch size"
                  value={batchLimit}
                  disabled={Boolean(job?.running)}
                  onChange={(e) => setBatchLimit(Number(e.target.value))}
                  className="h-9 px-3 text-xs font-medium bg-white border border-slate-300 rounded-lg text-slate-800 disabled:opacity-50"
                >
                  <option value={10}>Next 10 topics</option>
                  <option value={25}>Next 25 topics</option>
                  <option value={50}>Next 50 topics</option>
                  <option value={100}>Next 100 topics</option>
                  <option value={0}>All remaining</option>
                </select>

                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={forceRejudge}
                    disabled={Boolean(job?.running)}
                    onChange={(e) => setForceRejudge(e.target.checked)}
                    className="rounded border-slate-300 accent-[#18623D]"
                  />
                  Re-judge already scored
                </label>
              </div>

              <div className="flex items-center gap-2">
                {!job?.running ? (
                  <button
                    type="button"
                    onClick={() => void handleStartBatch()}
                    disabled={startingBatch || stats.humanRatedTotal === 0}
                    className="h-10 px-4 rounded-lg bg-[#18623D] hover:bg-[#134C2F] disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    {startingBatch ? (
                      <Loader2 className="w-4 h-4 animate-spin riffle-motion" />
                    ) : (
                      <Play className="w-4 h-4" />
                    )}
                    Run batch judge
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleStopBatch()}
                    className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    <Square className="w-4 h-4" />
                    Stop run
                  </button>
                )}
              </div>

              {job && (job.running || job.completed > 0 || job.failed > 0) && (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="font-medium text-slate-800">
                      {job.running ? 'Judging in progress…' : 'Last batch run'}
                    </span>
                    <span className="font-mono tabular-nums text-slate-600">
                      {job.completed} done
                      {job.failed > 0 ? ` · ${job.failed} failed` : ''} / {job.total}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full bg-[#18623D] transition-all duration-300"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  {job.lastError && (
                    <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      {job.lastError}
                    </p>
                  )}
                  {job.recentLogs.length > 0 && (
                    <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
                      {job.recentLogs.map((log, i) => (
                        <div key={`${log.topicId}-${i}`} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            {log.status === 'ok' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            ) : (
                              <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                            )}
                            <span className="truncate text-slate-800">{log.title}</span>
                          </div>
                          <span className="font-mono text-[11px] whitespace-nowrap shrink-0 text-slate-600">
                            {log.status === 'ok'
                              ? `${log.verdict === 'up' ? 'Up' : 'Down'} · ${Math.round((log.confidence ?? 0) * 100)}%`
                              : 'Error'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
