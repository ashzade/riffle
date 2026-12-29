import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Image as ImageIcon,
  List,
  Loader2,
  RotateCcw,
  Scale,
  Search,
  ThumbsDown,
  ThumbsUp,
  Video,
  X,
} from 'lucide-react';
import { DisputeLabel } from '../DisputeLabel';
import {
  EVAL_DIMENSIONS,
  type DimensionScore,
  type EvalDimensionKey,
  type EvalDimensionScores,
  type EvalStats,
  type EvalTopicDetail,
  type EvalTopicSummary,
  type EvalVerdict,
} from '../../types/eval';
import {
  clearHumanEval,
  fetchEvalTopicDetail,
  judgeSingleTopic,
  saveHumanEval,
  setTopicRetired,
} from '../../services/evalApi';

interface EvalCurateViewProps {
  topics: EvalTopicSummary[];
  stats: EvalStats;
  selectedTopicId: string | null;
  onSelectTopic: (id: string) => void;
  onTopicUpdated: (topicId: string, patch: Partial<EvalTopicSummary>, nextStats?: EvalStats) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

type CohortFilter = 'first100' | 'all';
type StatusFilter = 'unrated' | 'all' | 'up' | 'down' | 'disagree';

function safeExternalUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function proxiedMediaSrc(mediaUrl: string | null): string | null {
  if (!mediaUrl) return null;
  if (mediaUrl.startsWith('yt:')) return null;
  if (mediaUrl.startsWith('/')) return mediaUrl;
  try {
    const parsed = new URL(mediaUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return `/api/proxy-image?url=${encodeURIComponent(parsed.href)}`;
  } catch {
    return null;
  }
}

function SlideImage({ url, alt }: { url: string | null; alt: string }) {
  const [failed, setFailed] = useState(false);
  const src = proxiedMediaSrc(url);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (url?.startsWith('yt:')) {
    return (
      <div className="w-full sm:w-28 h-28 sm:h-20 rounded-lg bg-slate-900 text-slate-100 flex flex-col items-center justify-center shrink-0 gap-1">
        <Video className="w-4 h-4 text-slate-300" />
        <span className="text-[11px] font-mono">YouTube</span>
      </div>
    );
  }

  if (!src || failed) {
    return (
      <div className="hidden sm:flex w-28 h-20 rounded-lg bg-slate-100 border border-slate-200 text-slate-400 flex-col items-center justify-center shrink-0 gap-1">
        <ImageIcon className="w-4 h-4" />
        <span className="text-[11px] font-mono">{url ? 'Blocked' : 'No media'}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-full sm:w-28 h-40 sm:h-20 rounded-lg object-cover bg-slate-100 border border-slate-200 shrink-0"
    />
  );
}

const SCORE_OPTIONS: Array<{ value: DimensionScore; label: string }> = [
  { value: 1, label: 'Weak' },
  { value: 2, label: 'OK' },
  { value: 3, label: 'Strong' },
];

export function EvalCurateView({
  topics,
  stats,
  selectedTopicId,
  onSelectTopic,
  onTopicUpdated,
  onToast,
}: EvalCurateViewProps) {
  const [cohortFilter, setCohortFilter] = useState<CohortFilter>('first100');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [mobileQueueOpen, setMobileQueueOpen] = useState(false);

  const [detail, setDetail] = useState<EvalTopicDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [verdict, setVerdict] = useState<EvalVerdict | null>(null);
  const [dimensions, setDimensions] = useState<EvalDimensionScores>({});
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [judgingOne, setJudgingOne] = useState(false);
  const [retiring, setRetiring] = useState(false);

  const notesRef = useRef<HTMLTextAreaElement>(null);

  const filteredTopics = useMemo(() => {
    const q = search.trim().toLowerCase();
    return topics.filter((t) => {
      if (cohortFilter === 'first100' && !t.inFirstCohort) return false;
      if (t.retiredAt) return false;
      if (statusFilter === 'unrated' && t.human) return false;
      if (statusFilter === 'up' && t.human?.verdict !== 'up') return false;
      if (statusFilter === 'down' && t.human?.verdict !== 'down') return false;
      if (statusFilter === 'disagree' && !(t.human && t.llm && t.human.verdict !== t.llm.verdict)) {
        return false;
      }
      if (q && !t.title.toLowerCase().includes(q) && !t.category.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [topics, cohortFilter, statusFilter, search]);

  const activeSummary = useMemo(() => {
    if (selectedTopicId) {
      const exact = topics.find((t) => t.id === selectedTopicId);
      if (exact) return exact;
    }
    return filteredTopics[0] ?? topics[0] ?? null;
  }, [selectedTopicId, topics, filteredTopics]);

  const activeId = activeSummary?.id ?? null;

  useEffect(() => {
    if (activeId && activeId !== selectedTopicId) {
      onSelectTopic(activeId);
    }
  }, [activeId, selectedTopicId, onSelectTopic]);

  // Sync local form state whenever active topic changes.
  useEffect(() => {
    if (!activeSummary) {
      setVerdict(null);
      setDimensions({});
      setNotes('');
      return;
    }
    setVerdict(activeSummary.human?.verdict ?? null);
    setDimensions(activeSummary.human?.dimensions ? { ...activeSummary.human.dimensions } : {});
    setNotes(activeSummary.human?.notes ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSummary?.id, activeSummary?.human?.updatedAt]);

  // Load full deck slides when active topic changes.
  useEffect(() => {
    if (!activeId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    fetchEvalTopicDetail(activeId)
      .then((res) => {
        if (!cancelled) setDetail(res.topic);
      })
      .catch((err) => {
        if (!cancelled) setDetailError(err instanceof Error ? err.message : 'Failed to load deck');
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  useEffect(() => {
    if (!mobileQueueOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [mobileQueueOpen]);

  const activeIndexInQueue = filteredTopics.findIndex((t) => t.id === activeId);

  function selectAndCloseQueue(id: string) {
    onSelectTopic(id);
    setMobileQueueOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function goRelative(delta: number) {
    if (filteredTopics.length === 0) return;
    const base = activeIndexInQueue >= 0 ? activeIndexInQueue : 0;
    const nextIdx = Math.max(0, Math.min(filteredTopics.length - 1, base + delta));
    const target = filteredTopics[nextIdx];
    if (target) {
      onSelectTopic(target.id);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function toggleDimension(key: EvalDimensionKey, score: DimensionScore) {
    setDimensions((prev) => {
      const next = { ...prev };
      if (next[key] === score) {
        delete next[key];
      } else {
        next[key] = score;
      }
      return next;
    });
  }

  async function handleSave(advance: boolean, overrideVerdict?: EvalVerdict) {
    if (!activeSummary) return;
    const chosenVerdict = overrideVerdict ?? verdict;
    if (!chosenVerdict) {
      onToast('Pick Keep or Cut before saving.', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await saveHumanEval(activeSummary.id, {
        verdict: chosenVerdict,
        dimensions,
        notes,
      });
      setVerdict(res.human.verdict);
      onTopicUpdated(activeSummary.id, { human: res.human }, res.stats);
      onToast(advance ? 'Saved — next topic' : 'Saved rating');
      if (advance) {
        if (statusFilter === 'unrated') {
          const remaining = filteredTopics.filter((t) => t.id !== activeSummary.id);
          if (remaining[0]) {
            onSelectTopic(remaining[0].id);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        } else if (activeIndexInQueue >= 0 && activeIndexInQueue + 1 < filteredTopics.length) {
          onSelectTopic(filteredTopics[activeIndexInQueue + 1].id);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save rating', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleClear() {
    if (!activeSummary || !activeSummary.human) return;
    setSaving(true);
    try {
      const res = await clearHumanEval(activeSummary.id);
      setVerdict(null);
      setDimensions({});
      setNotes('');
      onTopicUpdated(activeSummary.id, { human: null }, res.stats);
      onToast('Cleared rating');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to clear rating', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleJudgeThis() {
    if (!activeSummary) return;
    setJudgingOne(true);
    try {
      const res = await judgeSingleTopic(activeSummary.id);
      onTopicUpdated(activeSummary.id, { llm: res.llm }, res.stats);
      setDetail((prev) => (prev && prev.id === activeSummary.id ? { ...prev, llm: res.llm } : prev));
      onToast(`LLM: ${res.llm.verdict === 'up' ? 'Up' : 'Down'} (${Math.round(res.llm.confidence * 100)}%)`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'LLM judgment failed', 'error');
    } finally {
      setJudgingOne(false);
    }
  }

  async function handleToggleRetire() {
    if (!activeSummary) return;
    const nextRetired = !activeSummary.retiredAt;
    setRetiring(true);
    try {
      const res = await setTopicRetired(activeSummary.id, nextRetired);
      onTopicUpdated(activeSummary.id, { retiredAt: res.retiredAt }, res.stats);
      setDetail((prev) => (prev && prev.id === activeSummary.id ? { ...prev, retiredAt: res.retiredAt } : prev));
      onToast(nextRetired ? 'Soft-retired from feed' : 'Restored to feed');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to update topic', 'error');
    } finally {
      setRetiring(false);
    }
  }

  // Keyboard shortcuts on desktop when focus is outside form inputs.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleSave(true);
        return;
      }
      if (inInput) return;

      const key = e.key.toLowerCase();
      if (key === 'u') {
        e.preventDefault();
        setVerdict('up');
      } else if (key === 'd') {
        e.preventDefault();
        setVerdict('down');
      } else if (key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        goRelative(1);
      } else if (key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        goRelative(-1);
      } else if (key === 'n') {
        e.preventDefault();
        notesRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const cohortProgressPct = stats.cohortSize > 0
    ? Math.min(100, Math.round((stats.humanRatedCohort / stats.cohortSize) * 100))
    : 0;

  const wikiHref = safeExternalUrl(activeSummary?.sourceUrl ?? null);
  const currentLlm = activeSummary?.llm ?? detail?.llm ?? null;

  const queueContent = (
    <>
      <div className="p-4 border-b border-slate-200 space-y-3">
        <div>
          <div className="flex items-baseline justify-between text-xs mb-1.5">
            <span className="font-medium text-slate-700">First 100 progress</span>
            <span className="font-mono tabular-nums text-slate-600">
              {stats.humanRatedCohort} / {stats.cohortSize}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full bg-[#18623D] transition-all duration-200"
              style={{ width: `${cohortProgressPct}%` }}
            />
          </div>
          <div className="flex items-center gap-2 mt-1.5 text-xs text-slate-500 tabular-nums">
            <span>{stats.humanUp} up</span>
            <span aria-hidden="true">·</span>
            <span>{stats.humanDown} down</span>
            <span aria-hidden="true">·</span>
            <span>{stats.llmJudgedTotal} AI</span>
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setCohortFilter('first100')}
            className={`flex-1 min-h-[36px] py-1 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              cohortFilter === 'first100'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            First 100
          </button>
          <button
            type="button"
            onClick={() => setCohortFilter('all')}
            className={`flex-1 min-h-[36px] py-1 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              cohortFilter === 'all'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All ({stats.totalTopics})
          </button>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter topics…"
            className="w-full h-10 pl-8 pr-3 text-sm sm:text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#18623D]"
          />
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {([
            ['all', 'All'],
            ['unrated', 'Unrated'],
            ['up', 'Up'],
            ['down', 'Down'],
            ['disagree', 'Disagree'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`min-h-[32px] px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                statusFilter === key
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
        {filteredTopics.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No topics match the current filter.
          </div>
        ) : (
          filteredTopics.map((t) => {
            const isSelected = t.id === activeId;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => selectAndCloseQueue(t.id)}
                className={`w-full min-h-[52px] text-left px-4 py-2.5 transition-colors cursor-pointer flex items-start gap-2.5 ${
                  isSelected ? 'bg-[#18623D]/8' : 'hover:bg-slate-50'
                }`}
              >
                <span className="font-mono text-[11px] tabular-nums text-slate-400 w-7 pt-0.5 shrink-0">
                  {String(t.cohortRank).padStart(2, '0')}
                </span>
                <div className="min-w-0 flex-1">
                  <p
                    className={`text-[13px] leading-snug truncate ${
                      isSelected ? 'font-semibold text-[#134C2F]' : 'font-medium text-slate-800'
                    }`}
                  >
                    {t.title}
                  </p>
                  <p className="text-[11px] text-slate-500 truncate mt-0.5">
                    {t.category} · {t.factCount} facts
                  </p>
                </div>
                <div className="flex items-center gap-1 pt-0.5 shrink-0">
                  {t.human && (
                    <span
                      title={`Human: ${t.human.verdict}`}
                      className={t.human.verdict === 'up' ? 'text-emerald-600' : 'text-red-600'}
                    >
                      {t.human.verdict === 'up' ? (
                        <ThumbsUp className="w-3.5 h-3.5" />
                      ) : (
                        <ThumbsDown className="w-3.5 h-3.5" />
                      )}
                    </span>
                  )}
                  {t.llm && !t.human && (
                    <span
                      title={`LLM: ${t.llm.verdict}`}
                      className={`text-[11px] font-mono font-medium ${
                        t.llm.verdict === 'up' ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      AI:{t.llm.verdict === 'up' ? '↑' : '↓'}
                    </span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </>
  );

  return (
    <div className="flex-1 flex flex-col lg:flex-row lg:min-h-0">
      {/* Compact Mobile Topic Strip (replaces tall always-open queue) */}
      <div className="lg:hidden bg-white border-b border-slate-200 px-3 py-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-xs font-semibold tabular-nums text-[#18623D] whitespace-nowrap">
            {stats.humanRatedCohort}/{stats.cohortSize}
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="text-xs text-slate-600 truncate tabular-nums">
            {activeSummary ? `#${activeSummary.cohortRank} · ${stats.humanUp}↑ ${stats.humanDown}↓` : 'No topic'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMobileQueueOpen(true)}
          className="min-h-[38px] px-3 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
        >
          <List className="w-3.5 h-3.5" />
          Queue
        </button>
      </div>

      {/* Mobile Queue Drawer Sheet */}
      {mobileQueueOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex flex-col justify-end">
          <button
            type="button"
            aria-label="Close topic queue"
            onClick={() => setMobileQueueOpen(false)}
            className="absolute inset-0 bg-slate-900/40 backdrop-blur-[1px] cursor-pointer"
          />
          <div className="relative z-10 bg-white rounded-t-2xl border-t border-slate-200 h-[82dvh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 shrink-0">
              <span className="text-sm font-semibold text-slate-900">Topics</span>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setMobileQueueOpen(false)}
                className="min-w-[40px] min-h-[40px] -mr-2 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {queueContent}
          </div>
        </div>
      )}

      {/* Desktop Left Queue Sidebar */}
      <aside className="hidden lg:flex lg:w-[290px] xl:w-[310px] border-r border-slate-200 bg-white flex-col min-h-0 shrink-0">
        {queueContent}
      </aside>

      {/* Main Content: Deck Preview + Rating Form */}
      {!activeSummary ? (
        <div className="flex-1 flex items-center justify-center p-12 text-slate-500 text-sm">
          Select a topic from the queue to start curating.
        </div>
      ) : (
        <div className="flex-1 min-w-0 flex flex-col xl:flex-row lg:min-h-0 lg:overflow-y-auto xl:overflow-hidden pb-24 lg:pb-0">
          {/* Center Deck Viewer */}
          <section className="flex-1 min-w-0 xl:overflow-y-auto p-4 sm:p-6 lg:p-8 bg-slate-50">
            <div className="max-w-3xl mx-auto space-y-4 sm:space-y-6">
              {/* Topic Header */}
              <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200">
                <div className="min-w-0">
                  <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500 mb-1.5">
                    <span className="font-mono tabular-nums text-slate-700">
                      #{activeSummary.cohortRank}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{activeSummary.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{activeSummary.factCount} facts</span>
                    {activeSummary.qualityScore !== null && (
                      <>
                        <span className="hidden sm:inline" aria-hidden="true">·</span>
                        <span className="hidden sm:inline font-mono tabular-nums">
                          Score {activeSummary.qualityScore.toFixed(2)}
                        </span>
                      </>
                    )}
                    {activeSummary.disputeLabel && (
                      <>
                        <span aria-hidden="true">·</span>
                        <DisputeLabel label={activeSummary.disputeLabel} variant="bare" />
                      </>
                    )}
                    {activeSummary.retiredAt && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-red-700">Retired</span>
                      </>
                    )}
                  </div>
                  <h2 className="font-display text-xl sm:text-[28px] font-semibold tracking-tight text-slate-900 text-balance leading-tight">
                    {activeSummary.title}
                  </h2>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => goRelative(-1)}
                    disabled={activeIndexInQueue <= 0}
                    aria-label="Previous topic"
                    className="hidden lg:flex h-9 w-9 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 items-center justify-center cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4 text-slate-700" />
                  </button>
                  <button
                    type="button"
                    onClick={() => goRelative(1)}
                    disabled={activeIndexInQueue < 0 || activeIndexInQueue >= filteredTopics.length - 1}
                    aria-label="Next topic"
                    className="hidden lg:flex h-9 w-9 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 items-center justify-center cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4 text-slate-700" />
                  </button>
                  {wikiHref && (
                    <a
                      href={wikiHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="Open source article"
                      className="min-w-[40px] h-9 px-2.5 sm:px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <span className="hidden sm:inline">Source</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>

              {/* LLM Judgment Readout (when available) */}
              {currentLlm && (
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span
                      className={`text-xs font-semibold ${
                        currentLlm.verdict === 'up' ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      AI: {currentLlm.verdict === 'up' ? 'Up' : 'Down'} · {currentLlm.overallScore.toFixed(1)}/10 · {Math.round(currentLlm.confidence * 100)}%
                    </span>
                    {activeSummary.human && (
                      <span
                        className={`text-xs font-medium ${
                          activeSummary.human.verdict === currentLlm.verdict
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {activeSummary.human.verdict === currentLlm.verdict ? 'Matches you' : 'Disagrees'}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-slate-700 leading-relaxed">{currentLlm.reasoning}</p>
                </div>
              )}

              {/* Deck Slides */}
              {detailLoading ? (
                <div className="space-y-3">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse riffle-motion" />
                  ))}
                </div>
              ) : detailError ? (
                <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-4 text-sm">
                  {detailError}
                </div>
              ) : detail && detail.slides.length > 0 ? (
                <div className="space-y-3">
                  {detail.slides.map((slide) => (
                    <article
                      key={`${detail.id}-${slide.slideIndex}`}
                      className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 flex flex-col sm:flex-row gap-3 sm:gap-4 items-start"
                    >
                      <SlideImage
                        url={slide.mediaUrl}
                        alt={slide.headline || `${detail.title} slide ${slide.slideIndex}`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-xs text-slate-500 mb-1">
                          <span className="font-mono tabular-nums">
                            Slide {slide.slideIndex}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-slate-700 capitalize">
                            {slide.cardType}
                          </span>
                        </div>
                        {slide.headline && (
                          <h3 className="text-sm font-semibold text-slate-900 mb-1">
                            {slide.headline}
                          </h3>
                        )}
                        <p className="text-sm text-slate-700 leading-relaxed">
                          {slide.body || 'No card body stored.'}
                        </p>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                  <p className="text-xs font-medium text-slate-500">Lead extract</p>
                  <p className="text-sm text-slate-700 leading-relaxed">
                    {activeSummary.extract || 'No extract text available.'}
                  </p>
                </div>
              )}

              {/* Desktop secondary actions */}
              <div className="hidden sm:flex items-center justify-between gap-3 pt-2 border-t border-slate-200 flex-wrap">
                <button
                  type="button"
                  onClick={() => void handleJudgeThis()}
                  disabled={judgingOne || stats.humanRatedTotal === 0}
                  className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  {judgingOne ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin riffle-motion" />
                  ) : (
                    <Scale className="w-3.5 h-3.5 text-[#18623D]" />
                  )}
                  {currentLlm ? 'Re-judge with LLM' : 'Judge with LLM'}
                </button>

                <button
                  type="button"
                  onClick={() => void handleToggleRetire()}
                  disabled={retiring}
                  className={`h-9 px-3.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    activeSummary.retiredAt
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-red-50 hover:text-red-700 hover:border-red-200'
                  }`}
                >
                  {activeSummary.retiredAt ? (
                    <>
                      <ArchiveRestore className="w-3.5 h-3.5" />
                      Restore
                    </>
                  ) : (
                    <>
                      <Archive className="w-3.5 h-3.5" />
                      Soft-retire
                    </>
                  )}
                </button>
              </div>
            </div>
          </section>

          {/* Rating Form (naturally scrollable on mobile, fixed right rail on xl desktop) */}
          <aside className="w-full xl:w-[360px] border-t xl:border-t-0 xl:border-l border-slate-200 bg-white p-4 sm:p-6 flex flex-col justify-between xl:overflow-y-auto shrink-0">
            <div className="space-y-5">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-semibold text-slate-900">Your verdict</h3>
                  <span className="hidden lg:inline text-[11px] font-mono text-slate-500">U / D</span>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setVerdict('up')}
                    className={`min-h-[48px] px-4 rounded-xl border text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
                      verdict === 'up'
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : 'bg-white border-slate-300 text-slate-800 hover:border-emerald-500 hover:text-emerald-700'
                    }`}
                  >
                    <ThumbsUp className="w-4 h-4" />
                    Keep
                  </button>
                  <button
                    type="button"
                    onClick={() => setVerdict('down')}
                    className={`min-h-[48px] px-4 rounded-xl border text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
                      verdict === 'down'
                        ? 'bg-red-600 border-red-600 text-white'
                        : 'bg-white border-slate-300 text-slate-800 hover:border-red-500 hover:text-red-700'
                    }`}
                  >
                    <ThumbsDown className="w-4 h-4" />
                    Cut
                  </button>
                </div>
              </div>

              <div className="space-y-3 pt-4 border-t border-slate-200">
                <div className="flex items-baseline justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">Dimensions</h3>
                  <span className="text-xs text-slate-500">Optional</span>
                </div>

                {EVAL_DIMENSIONS.map((dim) => {
                  const selected = dimensions[dim.key];
                  return (
                    <div key={dim.key} className="space-y-1">
                      <span className="text-[13px] font-medium text-slate-800 block">
                        {dim.label}
                      </span>
                      <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                        {SCORE_OPTIONS.map((opt) => {
                          const isActive = selected === opt.value;
                          const activeColor =
                            opt.value === 1
                              ? 'bg-white text-red-700 shadow-xs'
                              : opt.value === 3
                                ? 'bg-white text-emerald-700 shadow-xs'
                                : 'bg-white text-slate-900 shadow-xs';
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => toggleDimension(dim.key, opt.value)}
                              className={`min-h-[42px] py-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                                isActive
                                  ? activeColor
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              {opt.value} · {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-2 pt-4 border-t border-slate-200">
                <label htmlFor="eval-notes" className="text-sm font-semibold text-slate-900 block">
                  Notes
                </label>
                <textarea
                  ref={notesRef}
                  id="eval-notes"
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Why keep or cut this topic?"
                  className="w-full p-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#18623D] resize-y leading-relaxed"
                />
              </div>

              {/* Mobile-only compact secondary actions */}
              <div className="flex sm:hidden items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => void handleJudgeThis()}
                  disabled={judgingOne || stats.humanRatedTotal === 0}
                  className="flex-1 min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {judgingOne ? <Loader2 className="w-3.5 h-3.5 animate-spin riffle-motion" /> : <Scale className="w-3.5 h-3.5 text-[#18623D]" />}
                  LLM judge
                </button>
                <button
                  type="button"
                  onClick={() => void handleClear()}
                  disabled={saving || !activeSummary.human}
                  className="min-h-[40px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Clear
                </button>
              </div>
            </div>

            {/* Desktop Action Footer */}
            <div className="hidden lg:block pt-5 mt-6 border-t border-slate-200 space-y-2.5">
              <button
                type="button"
                onClick={() => void handleSave(true)}
                disabled={saving || !verdict}
                className="w-full h-11 px-4 rounded-lg bg-[#18623D] hover:bg-[#134C2F] disabled:opacity-50 text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
              >
                {saving ? 'Saving…' : 'Save & Next Topic'}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSave(false)}
                  disabled={saving || !verdict}
                  className="flex-1 h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-medium text-slate-800 cursor-pointer whitespace-nowrap"
                >
                  Save only
                </button>
                <button
                  type="button"
                  onClick={() => void handleClear()}
                  disabled={saving || !activeSummary.human}
                  className="h-9 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-xs font-medium text-slate-600 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Clear
                </button>
              </div>
            </div>
          </aside>

          {/* Compact Sticky Mobile Save Bar */}
          <div className="lg:hidden fixed bottom-0 left-0 right-0 z-30 h-[60px] bg-white/95 backdrop-blur border-t border-slate-200 px-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => goRelative(-1)}
              disabled={activeIndexInQueue <= 0}
              aria-label="Previous topic"
              className="min-w-[44px] h-11 rounded-xl border border-slate-200 bg-white disabled:opacity-35 flex items-center justify-center cursor-pointer shrink-0"
            >
              <ChevronLeft className="w-5 h-5 text-slate-700" />
            </button>
            <button
              type="button"
              onClick={() => void handleSave(true)}
              disabled={saving || !verdict}
              className="flex-1 h-11 px-4 rounded-xl bg-[#18623D] active:bg-[#134C2F] disabled:opacity-45 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {saving ? 'Saving…' : verdict ? `Save (${verdict === 'up' ? 'Keep' : 'Cut'}) & Next` : 'Pick Keep or Cut'}
            </button>
            <button
              type="button"
              onClick={() => goRelative(1)}
              disabled={activeIndexInQueue < 0 || activeIndexInQueue >= filteredTopics.length - 1}
              aria-label="Next topic"
              className="min-w-[44px] h-11 rounded-xl border border-slate-200 bg-white disabled:opacity-35 flex items-center justify-center cursor-pointer shrink-0"
            >
              <ChevronRight className="w-5 h-5 text-slate-700" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
