import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  Check,
  Search,
  ThumbsDown,
  ThumbsUp,
  TriangleAlert,
} from 'lucide-react';
import type { EvalStats, EvalTopicSummary } from '../../types/eval';
import { setTopicRetired } from '../../services/evalApi';

interface EvalResultsViewProps {
  topics: EvalTopicSummary[];
  stats: EvalStats;
  onInspectTopic: (topicId: string) => void;
  onTopicUpdated: (topicId: string, patch: Partial<EvalTopicSummary>, nextStats?: EvalStats) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

type CohortMode = 'all' | 'first100' | 'remaining';
type FilterMode = 'all' | 'human_up' | 'human_down' | 'llm_keep' | 'llm_review' | 'llm_retire' | 'disagree' | 'unjudged' | 'retired';
type SortKey = 'rank' | 'title' | 'llmScore' | 'confidence' | 'facts';

export function EvalResultsView({
  topics,
  stats,
  onInspectTopic,
  onTopicUpdated,
  onToast,
}: EvalResultsViewProps) {
  const [search, setSearch] = useState('');
  const [cohort, setCohort] = useState<CohortMode>('all');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [sortKey, setSortKey] = useState<SortKey>('rank');
  const [sortAsc, setSortAsc] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = topics.filter((t) => {
      if (cohort === 'first100' && !t.inFirstCohort) return false;
      if (cohort === 'remaining' && t.inFirstCohort) return false;

      if (filter === 'retired') {
        if (!t.retiredAt) return false;
      } else {
        if (t.retiredAt) return false;
        if (filter === 'human_up') {
          if (t.human?.verdict !== 'up') return false;
        } else if (filter === 'human_down') {
          if (t.human?.verdict !== 'down') return false;
        } else if (filter === 'llm_keep') {
          if (t.llm?.suggestedAction !== 'keep') return false;
        } else if (filter === 'llm_review') {
          if (t.llm?.suggestedAction !== 'review') return false;
        } else if (filter === 'llm_retire') {
          if (t.llm?.suggestedAction !== 'retire') return false;
        } else if (filter === 'disagree') {
          if (!(t.human && t.llm && t.human.verdict !== t.llm.verdict)) return false;
        } else if (filter === 'unjudged') {
          if (t.human || t.llm) return false;
        }
      }

      if (q) {
        const hay = `${t.title} ${t.category} ${t.parentCategory ?? ''} ${t.human?.notes ?? ''} ${t.llm?.reasoning ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'rank') cmp = a.cohortRank - b.cohortRank;
      else if (sortKey === 'title') cmp = a.title.localeCompare(b.title);
      else if (sortKey === 'llmScore') cmp = (a.llm?.overallScore ?? -1) - (b.llm?.overallScore ?? -1);
      else if (sortKey === 'confidence') cmp = (a.llm?.confidence ?? -1) - (b.llm?.confidence ?? -1);
      else if (sortKey === 'facts') cmp = a.factCount - b.factCount;
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [topics, search, cohort, filter, sortKey, sortAsc]);

  function toggleSort(next: SortKey) {
    if (sortKey === next) {
      setSortAsc(!sortAsc);
    } else {
      setSortKey(next);
      setSortAsc(next === 'rank' || next === 'title');
    }
  }

  async function handleRetireToggle(topic: EvalTopicSummary) {
    const nextRetired = !topic.retiredAt;
    setBusyId(topic.id);
    try {
      const res = await setTopicRetired(topic.id, nextRetired);
      onTopicUpdated(topic.id, { retiredAt: res.retiredAt }, res.stats);
      onToast(nextRetired ? `Retired "${topic.title}"` : `Restored "${topic.title}"`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed', 'error');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="flex-1 lg:overflow-y-auto bg-slate-50 p-4 lg:p-8">
      <div className="max-w-7xl mx-auto space-y-5 lg:space-y-6">
        {/* Compact Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
          <div className="p-4">
            <p className="text-xs text-slate-500">Active topics</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 mt-1">
              {stats.totalTopics}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {stats.retiredCount} retired
            </p>
          </div>
          <div className="p-4">
            <p className="text-xs text-slate-500">Human rated</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 mt-1">
              {stats.humanRatedTotal}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {stats.humanUp} up · {stats.humanDown} down
            </p>
          </div>
          <div className="p-4">
            <p className="text-xs text-slate-500">LLM judged</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 mt-1">
              {stats.llmJudgedTotal}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {stats.llmUp} up · {stats.llmDown} down
            </p>
          </div>
          <div className="p-4">
            <p className="text-xs text-slate-500">LLM recommendations</p>
            <p className="font-mono text-lg font-semibold tabular-nums text-slate-900 mt-2">
              {stats.llmKeep} keep · {stats.llmRetire} retire
            </p>
            <p className="text-xs text-slate-500 mt-1 tabular-nums">
              {stats.llmReview} need review
            </p>
          </div>
          <div className="p-4 col-span-2 lg:col-span-1">
            <p className="text-xs text-slate-500">Human–LLM agreement</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 mt-1">
              {stats.agreementRate !== null ? `${Math.round(stats.agreementRate * 100)}%` : '—'}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {stats.overlapCount > 0 ? `${stats.agreementCount} of ${stats.overlapCount} overlap` : 'No overlap yet'}
            </p>
          </div>
        </div>

        {/* Filter Toolbar */}
        <div className="flex flex-col md:flex-row md:items-center gap-3 justify-between">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1 p-1 bg-slate-200/60 rounded-lg">
              {([
                ['all', 'All'],
                ['first100', 'First 100'],
                ['remaining', 'Remaining'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setCohort(key)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    cohort === key
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <select
              aria-label="Filter evaluation status"
              value={filter}
              onChange={(e) => setFilter(e.target.value as FilterMode)}
              className="h-9 px-3 text-xs font-medium bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:border-[#18623D]"
            >
              <option value="all">All statuses</option>
              <option value="human_up">Human: Keep (Up)</option>
              <option value="human_down">Human: Cut (Down)</option>
              <option value="llm_keep">LLM: Keep</option>
              <option value="llm_review">LLM: Review</option>
              <option value="llm_retire">LLM: Retire</option>
              <option value="disagree">Human vs LLM disagreements</option>
              <option value="unjudged">Unrated & unjudged</option>
              <option value="retired">Soft-retired</option>
            </select>
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search titles, categories, notes…"
              className="w-full h-9 pl-9 pr-3 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#18623D]"
            />
          </div>
        </div>

        {/* Data Table */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="py-2.5 pl-4 pr-2 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('rank')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                    >
                      #
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('title')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                    >
                      Topic
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 whitespace-nowrap text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('facts')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                    >
                      Facts
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Human</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">LLM judge</th>
                  <th className="py-2.5 px-3 whitespace-nowrap text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('llmScore')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                    >
                      Score
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 whitespace-nowrap text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('confidence')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                    >
                      Conf
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Match</th>
                  <th className="py-2.5 pl-3 pr-4 whitespace-nowrap text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500">
                      No topics match this filter.
                    </td>
                  </tr>
                ) : (
                  filtered.slice(0, 250).map((t) => {
                    const agree =
                      t.human && t.llm ? t.human.verdict === t.llm.verdict : null;
                    return (
                      <tr
                        key={t.id}
                        className={`hover:bg-slate-50 transition-colors ${
                          t.retiredAt ? 'opacity-60' : ''
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-2 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {t.retiredAt ? '—' : t.cohortRank}
                        </td>
                        <td className="py-2.5 px-3 min-w-[220px] max-w-[380px]">
                          <button
                            type="button"
                            onClick={() => onInspectTopic(t.id)}
                            className="text-left group cursor-pointer block w-full"
                          >
                            <p className="font-medium text-slate-900 group-hover:text-[#18623D] truncate">
                              {t.title}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {t.category}
                              {t.retiredAt ? ' · Retired' : ''}
                              {t.human?.notes ? ` · "${t.human.notes.slice(0, 55)}"` : ''}
                            </p>
                          </button>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-700 whitespace-nowrap">
                          {t.factCount}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {t.human ? (
                            <span
                              className={`inline-flex items-center gap-1 font-medium ${
                                t.human.verdict === 'up' ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {t.human.verdict === 'up' ? (
                                <>
                                  <ThumbsUp className="w-3.5 h-3.5" />
                                  Up
                                </>
                              ) : (
                                <>
                                  <ThumbsDown className="w-3.5 h-3.5" />
                                  Down
                                </>
                              )}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {t.llm ? (
                            <span
                              className={`font-medium capitalize ${
                                t.llm.suggestedAction === 'keep'
                                  ? 'text-emerald-700'
                                  : t.llm.suggestedAction === 'retire'
                                    ? 'text-red-700'
                                    : 'text-amber-700'
                              }`}
                            >
                              {t.llm.verdict === 'up' ? 'Up' : 'Down'} · {t.llm.suggestedAction}
                            </span>
                          ) : (
                            <span className="text-slate-400">Pending</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-800 whitespace-nowrap">
                          {t.llm ? t.llm.overallScore.toFixed(1) : '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-600 whitespace-nowrap">
                          {t.llm ? `${Math.round(t.llm.confidence * 100)}%` : '—'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {agree === true ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                              <Check className="w-3.5 h-3.5" />
                              Agree
                            </span>
                          ) : agree === false ? (
                            <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                              <TriangleAlert className="w-3.5 h-3.5" />
                              Disagree
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2.5 pl-3 pr-4 whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onInspectTopic(t.id)}
                              className="px-2 py-1 text-[11px] font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded cursor-pointer whitespace-nowrap"
                            >
                              Review
                            </button>
                            <button
                              type="button"
                              disabled={busyId === t.id}
                              onClick={() => void handleRetireToggle(t)}
                              title={t.retiredAt ? 'Restore topic' : 'Soft-retire topic'}
                              className="p-1 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded disabled:opacity-40 cursor-pointer"
                            >
                              {t.retiredAt ? (
                                <ArchiveRestore className="w-3.5 h-3.5 text-emerald-700" />
                              ) : (
                                <Archive className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          {filtered.length > 250 && (
            <div className="px-4 py-2.5 border-t border-slate-200 text-xs text-slate-500 bg-slate-50">
              Showing first 250 of {filtered.length} matching topics. Narrow your filter or export CSV for the full list.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
