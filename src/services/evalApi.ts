import type {
  BatchJudgeStatus,
  CalibrationReport,
  EvalAuthStatus,
  EvalDimensionScores,
  EvalRubricState,
  EvalStats,
  EvalTopicDetail,
  EvalTopicSummary,
  EvalVerdict,
  HumanEvaluation,
  JudgeConfigInfo,
  LlmJudgment,
} from '../types/eval';

// Strictly held in JS memory — never persisted to localStorage or sessionStorage.
let memoryToken: string | null = null;

export function setEvalToken(token: string | null): void {
  memoryToken = token;
}

export function getEvalToken(): string | null {
  return memoryToken;
}

export class EvalApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'EvalApiError';
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  const res = await fetch(`/api/eval${path}`, { ...init, headers });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) msg = data.error;
    } catch {
      // keep fallback message
    }
    if (res.status === 401 && path !== '/auth/login' && path !== '/auth/setup') {
      memoryToken = null;
    }
    throw new EvalApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

export function fetchEvalAuthStatus(): Promise<EvalAuthStatus> {
  return request<EvalAuthStatus>('/auth/status');
}

export async function setupEvalPassword(password: string): Promise<{ token: string; expiresAt: string }> {
  const res = await request<{ token: string; expiresAt: string }>('/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  setEvalToken(res.token);
  return res;
}

export async function loginEvalStudio(secret: string): Promise<{ token: string; expiresAt: string }> {
  const res = await request<{ token: string; expiresAt: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ secret }),
  });
  setEvalToken(res.token);
  return res;
}

export function fetchEvalTopics(includeRetired = true): Promise<{ topics: EvalTopicSummary[]; stats: EvalStats }> {
  const qs = includeRetired ? '?includeRetired=true' : '';
  return request<{ topics: EvalTopicSummary[]; stats: EvalStats }>(`/topics${qs}`);
}

export function fetchEvalTopicDetail(topicId: string): Promise<{ topic: EvalTopicDetail }> {
  return request<{ topic: EvalTopicDetail }>(`/topics/${encodeURIComponent(topicId)}`);
}

export function saveHumanEval(
  topicId: string,
  payload: { verdict: EvalVerdict; dimensions: EvalDimensionScores; notes: string },
): Promise<{ human: HumanEvaluation; stats: EvalStats }> {
  return request<{ human: HumanEvaluation; stats: EvalStats }>(
    `/topics/${encodeURIComponent(topicId)}/human`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function clearHumanEval(topicId: string): Promise<{ ok: boolean; stats: EvalStats }> {
  return request<{ ok: boolean; stats: EvalStats }>(
    `/topics/${encodeURIComponent(topicId)}/human`,
    { method: 'DELETE' },
  );
}

export function setTopicRetired(
  topicId: string,
  retired: boolean,
): Promise<{ retiredAt: string | null; stats: EvalStats }> {
  return request<{ retiredAt: string | null; stats: EvalStats }>(
    `/topics/${encodeURIComponent(topicId)}/retire`,
    {
      method: 'POST',
      body: JSON.stringify({ retired }),
    },
  );
}

export function fetchRubricAndCalibration(): Promise<{
  rubric: EvalRubricState;
  calibration: CalibrationReport | null;
  judgeConfig: JudgeConfigInfo;
}> {
  return request<{
    rubric: EvalRubricState;
    calibration: CalibrationReport | null;
    judgeConfig: JudgeConfigInfo;
  }>('/rubric');
}

export function saveRubricInstructions(customInstructions: string): Promise<{ rubric: EvalRubricState }> {
  return request<{ rubric: EvalRubricState }>('/rubric', {
    method: 'PUT',
    body: JSON.stringify({ customInstructions }),
  });
}

export function synthesizeRubric(): Promise<{ rubric: EvalRubricState }> {
  return request<{ rubric: EvalRubricState }>('/rubric/synthesize', {
    method: 'POST',
  });
}

export function judgeSingleTopic(topicId: string): Promise<{ llm: LlmJudgment; stats: EvalStats }> {
  return request<{ llm: LlmJudgment; stats: EvalStats }>(
    `/judge/topic/${encodeURIComponent(topicId)}`,
    { method: 'POST' },
  );
}

export function runCalibration(sampleSize: number): Promise<{ report: CalibrationReport; stats: EvalStats }> {
  return request<{ report: CalibrationReport; stats: EvalStats }>('/judge/calibrate', {
    method: 'POST',
    body: JSON.stringify({ sampleSize }),
  });
}

export function startBatchJudgeJob(opts: {
  limit?: number;
  forceRejudge?: boolean;
  includeHumanRated?: boolean;
}): Promise<{ status: BatchJudgeStatus }> {
  return request<{ status: BatchJudgeStatus }>('/judge/start', {
    method: 'POST',
    body: JSON.stringify(opts),
  });
}

export function stopBatchJudgeJob(): Promise<{ status: BatchJudgeStatus }> {
  return request<{ status: BatchJudgeStatus }>('/judge/stop', { method: 'POST' });
}

export function fetchBatchJudgeStatus(): Promise<{ status: BatchJudgeStatus }> {
  return request<{ status: BatchJudgeStatus }>('/judge/status');
}

export async function downloadEvalExport(format: 'csv' | 'json'): Promise<void> {
  const headers = new Headers();
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  const res = await fetch(`/api/eval/export?format=${format}`, { headers });
  if (!res.ok) {
    let msg = `Export failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new EvalApiError(msg, res.status);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `riffle-topic-evals.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
