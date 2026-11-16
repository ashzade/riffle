import fs from 'fs';
import path from 'path';
import { LOG_DIR } from './paths.js';
import {
  MediaRejectionReason,
  MediaResolutionStatus,
  ResolutionTraceStep,
  RiffleMediaTier,
  RiffleMediaType,
} from './types.js';
import { getMediaFlags } from './mediaConfig.js';

export interface ResolutionTraceRecord {
  timestamp: string;
  title: string;
  category: string;
  mode: 'ingest' | 'interactive';
  outcome: MediaResolutionStatus | 'pacing';
  selectedSource?: string;
  selectedTier?: RiffleMediaTier;
  selectedType?: RiffleMediaType;
  totalMs: number;
  steps: ResolutionTraceStep[];
}

export class TraceStepBuilder {
  private readonly startedAt = Date.now();
  private candidates = 0;
  private rejected: Array<{ reason: MediaRejectionReason; id: string }> = [];

  constructor(
    public readonly tier: RiffleMediaTier,
    public readonly source: string
  ) {}

  setCandidateCount(count: number): void {
    this.candidates = count;
  }

  addCandidateCount(delta: number): void {
    this.candidates += delta;
  }

  reject(reason: MediaRejectionReason, id: string): void {
    if (this.rejected.length < 25) {
      this.rejected.push({ reason, id: id.slice(0, 140) });
    }
  }

  finish(status: MediaResolutionStatus, candidatesOverride?: number): ResolutionTraceStep {
    return {
      tier: this.tier,
      source: this.source,
      status,
      candidates: candidatesOverride ?? this.candidates,
      rejected: this.rejected,
      ms: Math.max(0, Date.now() - this.startedAt),
    };
  }
}

export class ResolutionTrace {
  private readonly startedAt = Date.now();
  private readonly steps: ResolutionTraceStep[] = [];

  constructor(
    public readonly title: string,
    public readonly category: string,
    public readonly mode: 'ingest' | 'interactive' = 'ingest'
  ) {}

  startStep(tier: RiffleMediaTier, source: string): TraceStepBuilder {
    return new TraceStepBuilder(tier, source);
  }

  push(step: ResolutionTraceStep): void {
    this.steps.push(step);
  }

  recordQuick(
    tier: RiffleMediaTier,
    source: string,
    status: MediaResolutionStatus,
    candidates = 0,
    ms = 0,
    rejected: Array<{ reason: MediaRejectionReason; id: string }> = []
  ): void {
    this.steps.push({ tier, source, status, candidates, rejected: rejected.slice(0, 25), ms });
  }

  getSteps(): ResolutionTraceStep[] {
    return [...this.steps];
  }

  toCompact(maxSteps = 12): ResolutionTraceStep[] {
    return this.steps.slice(0, maxSteps).map((s) => ({
      ...s,
      rejected: s.rejected.slice(0, 5),
    }));
  }

  buildRecord(outcome: MediaResolutionStatus | 'pacing', selected?: {
    source?: string;
    tier?: RiffleMediaTier;
    type?: RiffleMediaType;
  }): ResolutionTraceRecord {
    return {
      timestamp: new Date().toISOString(),
      title: this.title,
      category: this.category,
      mode: this.mode,
      outcome,
      selectedSource: selected?.source,
      selectedTier: selected?.tier,
      selectedType: selected?.type,
      totalMs: Math.max(0, Date.now() - this.startedAt),
      steps: this.steps,
    };
  }
}

export function getMediaResolutionLogPath(): string {
  return path.join(LOG_DIR, 'media_resolution.jsonl');
}

export function writeResolutionTraceLog(record: ResolutionTraceRecord): void {
  if (!getMediaFlags().trace) return;
  try {
    const logPath = getMediaResolutionLogPath();
    fs.mkdir(path.dirname(logPath), { recursive: true }, () => {
      fs.appendFile(logPath, `${JSON.stringify(record)}\n`, () => {});
    });
  } catch {
    // Non-fatal logging
  }
}

export interface FunnelSourceStats {
  source: string;
  calls: number;
  hits: number;
  empties: number;
  timeouts: number;
  errors: number;
  quotas: number;
  skipped: number;
  hitRate: number;
  timeoutRate: number;
  avgMs: number;
  rejections: Record<string, number>;
}

export interface FunnelReportSummary {
  totalResolutions: number;
  byOutcome: Record<string, number>;
  byType: Record<string, number>;
  byTier: Record<string, number>;
  tier4Share: number;
  textDominantShare: number;
  videoShare: number;
  latencyMs: { p50: number; p95: number; avg: number };
  sources: FunnelSourceStats[];
  rejectionsTotal: Record<string, number>;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function summarizeResolutionLogs(records: ResolutionTraceRecord[]): FunnelReportSummary {
  const byOutcome: Record<string, number> = {};
  const byType: Record<string, number> = {};
  const byTier: Record<string, number> = {};
  const rejectionsTotal: Record<string, number> = {};
  const latencies: number[] = [];

  const sourceMap = new Map<
    string,
    {
      calls: number;
      hits: number;
      empties: number;
      timeouts: number;
      errors: number;
      quotas: number;
      skipped: number;
      totalMs: number;
      rejections: Record<string, number>;
    }
  >();

  let tier4Count = 0;
  let textDominantCount = 0;
  let videoCount = 0;

  for (const rec of records) {
    byOutcome[rec.outcome] = (byOutcome[rec.outcome] || 0) + 1;
    if (rec.selectedType) {
      byType[rec.selectedType] = (byType[rec.selectedType] || 0) + 1;
      if (rec.selectedType === 'text_dominant') textDominantCount += 1;
      if (rec.selectedType === 'video') videoCount += 1;
    }
    if (rec.selectedTier !== undefined) {
      const tKey = String(rec.selectedTier);
      byTier[tKey] = (byTier[tKey] || 0) + 1;
      if (rec.selectedTier === 4) tier4Count += 1;
    }
    if (Number.isFinite(rec.totalMs)) {
      latencies.push(rec.totalMs);
    }

    for (const step of rec.steps || []) {
      let s = sourceMap.get(step.source);
      if (!s) {
        s = {
          calls: 0,
          hits: 0,
          empties: 0,
          timeouts: 0,
          errors: 0,
          quotas: 0,
          skipped: 0,
          totalMs: 0,
          rejections: {},
        };
        sourceMap.set(step.source, s);
      }
      s.calls += 1;
      s.totalMs += step.ms || 0;
      if (step.status === 'hit') s.hits += 1;
      else if (step.status === 'empty') s.empties += 1;
      else if (step.status === 'timeout') s.timeouts += 1;
      else if (step.status === 'error') s.errors += 1;
      else if (step.status === 'quota') s.quotas += 1;
      else if (step.status === 'skipped') s.skipped += 1;

      for (const r of step.rejected || []) {
        s.rejections[r.reason] = (s.rejections[r.reason] || 0) + 1;
        rejectionsTotal[r.reason] = (rejectionsTotal[r.reason] || 0) + 1;
      }
    }
  }

  latencies.sort((a, b) => a - b);
  const total = records.length;
  const avgMs =
    latencies.length > 0
      ? Math.round(latencies.reduce((sum, x) => sum + x, 0) / latencies.length)
      : 0;

  const sources: FunnelSourceStats[] = Array.from(sourceMap.entries())
    .map(([source, s]) => {
      const activeCalls = Math.max(1, s.calls - s.skipped);
      return {
        source,
        calls: s.calls,
        hits: s.hits,
        empties: s.empties,
        timeouts: s.timeouts,
        errors: s.errors,
        quotas: s.quotas,
        skipped: s.skipped,
        hitRate: Number((s.hits / activeCalls).toFixed(4)),
        timeoutRate: Number((s.timeouts / activeCalls).toFixed(4)),
        avgMs: Math.round(s.totalMs / Math.max(1, s.calls)),
        rejections: s.rejections,
      };
    })
    .sort((a, b) => b.calls - a.calls);

  return {
    totalResolutions: total,
    byOutcome,
    byType,
    byTier,
    tier4Share: total > 0 ? Number((tier4Count / total).toFixed(4)) : 0,
    textDominantShare: total > 0 ? Number((textDominantCount / total).toFixed(4)) : 0,
    videoShare: total > 0 ? Number((videoCount / total).toFixed(4)) : 0,
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      avg: avgMs,
    },
    sources,
    rejectionsTotal,
  };
}

export function readResolutionLogFile(filePath = getMediaResolutionLogPath()): ResolutionTraceRecord[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf-8');
  const records: ResolutionTraceRecord[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed.title === 'string') {
        records.push(parsed as ResolutionTraceRecord);
      }
    } catch {
      // Ignore malformed line
    }
  }
  return records;
}
