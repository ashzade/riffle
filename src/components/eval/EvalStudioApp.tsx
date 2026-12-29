import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Download, Loader2 } from 'lucide-react';
import type { EvalAuthStatus, EvalStats, EvalTopicSummary } from '../../types/eval';
import {
  downloadEvalExport,
  EvalApiError,
  fetchEvalAuthStatus,
  fetchEvalTopics,
} from '../../services/evalApi';
import { EvalAuthGate } from './EvalAuthGate';
import { EvalCurateView } from './EvalCurateView';
import { EvalResultsView } from './EvalResultsView';
import { EvalJudgeView } from './EvalJudgeView';

type EvalTab = 'curate' | 'results' | 'judge';

export function EvalStudioApp() {
  const [authStatus, setAuthStatus] = useState<EvalAuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [tab, setTab] = useState<EvalTab>('curate');
  const [topics, setTopics] = useState<EvalTopicSummary[]>([]);
  const [stats, setStats] = useState<EvalStats | null>(null);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);

  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'error' } | null>(null);

  const showToast = useCallback((message: string, tone: 'ok' | 'error' = 'ok') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const loadTopics = useCallback(async () => {
    setDataLoading(true);
    setDataError(null);
    try {
      const res = await fetchEvalTopics(true);
      setTopics(res.topics);
      setStats(res.stats);
      setSelectedTopicId((prev) => prev ?? res.topics.find((t) => !t.human && t.inFirstCohort)?.id ?? res.topics[0]?.id ?? null);
    } catch (err) {
      if (err instanceof EvalApiError && err.status === 401) {
        setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : null));
        return;
      }
      setDataError(err instanceof Error ? err.message : 'Failed to load topics');
    } finally {
      setDataLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchEvalAuthStatus()
      .then((status) => {
        if (cancelled) return;
        setAuthStatus(status);
      })
      .catch((err) => {
        if (cancelled) return;
        setDataError(err instanceof Error ? err.message : 'Could not reach server');
      })
      .finally(() => {
        if (!cancelled) setAuthLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (authStatus?.authenticated) {
      void loadTopics();
    }
  }, [authStatus?.authenticated, loadTopics]);

  const handleTopicUpdated = useCallback(
    (topicId: string, patch: Partial<EvalTopicSummary>, nextStats?: EvalStats) => {
      setTopics((prev) => prev.map((t) => (t.id === topicId ? { ...t, ...patch } : t)));
      if (nextStats) setStats(nextStats);
    },
    [],
  );

  const handleInspectTopic = useCallback((topicId: string) => {
    setSelectedTopicId(topicId);
    setTab('curate');
  }, []);

  async function handleExport(format: 'csv' | 'json') {
    try {
      await downloadEvalExport(format);
      showToast(`Exported ${format.toUpperCase()} file`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Export failed', 'error');
    }
  }

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-slate-600 text-sm gap-2">
        <Loader2 className="w-4 h-4 animate-spin riffle-motion text-[#18623D]" />
        Loading Eval Studio…
      </div>
    );
  }

  if (authStatus && !authStatus.authenticated) {
    return (
      <EvalAuthGate
        status={authStatus}
        onAuthenticated={() => setAuthStatus({ ...authStatus, authenticated: true, needsSetup: false })}
      />
    );
  }

  return (
    <div className="min-h-[100dvh] lg:h-screen bg-slate-50 text-slate-900 flex flex-col lg:overflow-hidden">
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 h-[52px] lg:h-14 border-b border-slate-200 bg-white/95 backdrop-blur px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-3 sm:gap-6 shrink-0">
        {/* Zone 1: Brand / Breadcrumb */}
        <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
          <span className="font-display font-semibold text-base tracking-tight text-slate-900">
            Riffle
          </span>
          <span className="text-slate-300 hidden md:inline" aria-hidden="true">/</span>
          <span className="text-sm font-medium text-slate-600 hidden md:inline">
            Topic Evaluation
          </span>
        </div>

        {/* Zone 2: Clean workspace tabs */}
        <nav className="flex items-center gap-0.5 p-1 bg-slate-100 rounded-lg shrink-0" aria-label="Eval Studio views">
          {([
            ['curate', 'Curate'],
            ['results', 'Results'],
            ['judge', 'Judge'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`min-h-[34px] px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                tab === key
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* Zone 3: Export + Back to Feed */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleExport('csv')}
            className="hidden md:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={() => void handleExport('json')}
            className="hidden md:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer whitespace-nowrap shrink-0"
          >
            JSON
          </button>
          <a
            href="/"
            aria-label="Back to Feed"
            className="inline-flex items-center justify-center gap-1.5 min-w-[40px] h-9 px-2 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Feed</span>
          </a>
        </div>
      </header>

      {/* Main Content */}
      {dataLoading && !stats ? (
        <div className="flex-1 flex items-center justify-center text-slate-600 text-sm gap-2">
          <Loader2 className="w-4 h-4 animate-spin riffle-motion text-[#18623D]" />
          Loading topic catalog…
        </div>
      ) : dataError ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md bg-white border border-red-200 rounded-xl p-6 text-center space-y-3">
            <p className="text-sm font-medium text-red-700">{dataError}</p>
            <button
              type="button"
              onClick={() => void loadTopics()}
              className="h-9 px-4 rounded-lg bg-slate-900 text-white text-xs font-medium cursor-pointer"
            >
              Retry
            </button>
          </div>
        </div>
      ) : stats ? (
        tab === 'curate' ? (
          <EvalCurateView
            topics={topics}
            stats={stats}
            selectedTopicId={selectedTopicId}
            onSelectTopic={setSelectedTopicId}
            onTopicUpdated={handleTopicUpdated}
            onToast={showToast}
          />
        ) : tab === 'results' ? (
          <EvalResultsView
            topics={topics}
            stats={stats}
            onInspectTopic={handleInspectTopic}
            onTopicUpdated={handleTopicUpdated}
            onToast={showToast}
          />
        ) : (
          <EvalJudgeView
            stats={stats}
            onRefreshTopics={loadTopics}
            onInspectTopic={handleInspectTopic}
            onToast={showToast}
          />
        )
      ) : null}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-20 lg:bottom-5 left-4 right-4 sm:left-auto sm:right-5 z-50 pointer-events-none flex justify-center sm:justify-end"
        >
          <div
            className={`px-4 py-2.5 rounded-lg text-xs font-medium shadow-lg border ${
              toast.tone === 'error'
                ? 'bg-red-700 text-white border-red-800'
                : 'bg-slate-900 text-white border-slate-800'
            }`}
          >
            {toast.message}
          </div>
        </div>
      )}
    </div>
  );
}
