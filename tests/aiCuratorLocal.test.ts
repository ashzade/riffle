import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  curateArticleWithAi,
  createLocalOpenAiAdapter,
  extractJsonObject,
  getLocalLlmBaseUrl,
  isAiCurationEnabled,
  _clearLocalModelCache,
  type ScoredCandidate,
} from '../server/aiCurator.js';

const FEATURES: ScoredCandidate['features'] = {
  meaningfulSpecific: 1,
  causalContrast: 0,
  anomalyDiscovery: 1,
  hookSection: 1,
  curatedSource: 0,
  noveltyVsLead: 0.5,
  definitionalOpener: 0,
  dateOnlyOrBirthDeath: 0,
  broadcastProduction: 0,
  leadRestatement: 0,
  nameListPenalty: 0,
  dryKeywordDampener: 0,
};

function makeCandidates(): ScoredCandidate[] {
  return [
    'Computer tomography of the 2,000-year-old fragments revealed gear trains designed to predict lunar eclipses and the four-year cycle of the ancient Olympic Games.',
    'Recovered from a shipwreck near the Greek island of Antikythera in 1901, the bronze mechanism lay unnoticed in a museum courtyard for several months before anyone spotted a gear inside.',
    'X-ray studies in the 1970s uncovered at least 30 precision-cut bronze gears packed into a wooden housing roughly the size of a shoebox.',
    'Inscriptions etched directly onto the bronze plates served as a built-in user manual explaining how to read the planetary dials and eclipse markers.',
    'A tiny marble sphere mounted on the front face rotated halfway dark and halfway bright to display the current phase of the moon.',
    'Researchers discovered the device tracked the Saros cycle of 223 lunar months, predicting whether an upcoming eclipse would appear red or dark.',
    'Historians found no comparable geared astronomical instrument surviving from the next 1,000 years of European engineering history.',
  ].map((text, i) => ({
    text,
    score: 10 - i,
    label: 'FACT',
    labelSource: 'default',
    sectionTitle: 'Discovery',
    sourceKind: 'wikipedia_html',
    features: FEATURES,
  }));
}

function withEnv(overrides: Record<string, string | undefined>, fn: () => void | Promise<void>) {
  const saved = new Map<string, string | undefined>();
  for (const key of Object.keys(overrides)) {
    saved.set(key, process.env[key]);
    const val = overrides[key];
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
  const restore = () => {
    for (const [key, val] of saved.entries()) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  };
  try {
    const out = fn();
    if (out && typeof (out as Promise<void>).then === 'function') {
      return (out as Promise<void>).finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

async function withIsolatedDirs<T>(fn: () => Promise<T>): Promise<T> {
  const savedData = process.env.DATA_DIR;
  const savedLog = process.env.LOG_DIR;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'riffle-ai-curator-data-'));
  process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'riffle-ai-curator-log-'));
  try {
    return await fn();
  } finally {
    if (savedData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = savedData;
    if (savedLog === undefined) delete process.env.LOG_DIR; else process.env.LOG_DIR = savedLog;
  }
}

test('getLocalLlmBaseUrl normalizes trailing slashes and /v1, rejects invalid schemes', () => {
  _clearLocalModelCache();
  withEnv({ AI_CURATION_LOCAL_URL: 'http://127.0.0.1:8000/' }, () => {
    assert.equal(getLocalLlmBaseUrl(), 'http://127.0.0.1:8000');
  });
  withEnv({ AI_CURATION_LOCAL_URL: 'http://127.0.0.1:8000/v1/' }, () => {
    assert.equal(getLocalLlmBaseUrl(), 'http://127.0.0.1:8000');
  });
  withEnv({ AI_CURATION_LOCAL_URL: 'https://llm.internal/proxy/v1' }, () => {
    assert.equal(getLocalLlmBaseUrl(), 'https://llm.internal/proxy');
  });
  withEnv({ AI_CURATION_LOCAL_URL: 'file:///etc/passwd' }, () => {
    assert.equal(getLocalLlmBaseUrl(), null);
  });
  withEnv({ AI_CURATION_LOCAL_URL: '127.0.0.1:8000/' }, () => {
    assert.equal(getLocalLlmBaseUrl(), null);
  });
});

test('isAiCurationEnabled returns true with local URL and no GEMINI_API_KEY', () => {
  _clearLocalModelCache();
  withEnv(
    {
      ENABLE_AI_SNIPPET_CURATION: 'true',
      GEMINI_API_KEY: undefined,
      AI_CURATION_LOCAL_URL: 'http://127.0.0.1:8000/',
    },
    () => {
      assert.equal(isAiCurationEnabled(), true);
    }
  );
  withEnv(
    {
      ENABLE_AI_SNIPPET_CURATION: 'false',
      GEMINI_API_KEY: undefined,
      AI_CURATION_LOCAL_URL: 'http://127.0.0.1:8000/',
    },
    () => {
      assert.equal(isAiCurationEnabled(), false);
    }
  );
});

test('extractJsonObject strips thinking tags, markdown fences, and outer prose', () => {
  const raw =
    '<think>Choosing the best facts.</think>\nHere is the JSON:\n```json\n{"skip": false, "facts": []}\n```\nDone.';
  assert.equal(extractJsonObject(raw), '{"skip": false, "facts": []}');
});

test('local adapter auto-discovers model once, sends optional Bearer key, and retries HTTP 400 without response_format', async () => {
  _clearLocalModelCache();
  const requests: Array<{ url: string; method: string; headers: Record<string, string>; body?: Record<string, unknown> }> = [];
  let chatCalls = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    requests.push({ url, method, headers, body });

    if (url.endsWith('/v1/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'mlx-community/Qwen2.5-7B-Instruct' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    chatCalls += 1;
    if (chatCalls === 1) {
      return new Response('response_format unsupported', { status: 400 });
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: '<think>ok</think>```json\n{"skip":false,"facts":[{"sourceCandidateIndex":0,"text":"Test","label":"FACT"}]}\n```',
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const adapterNoKey = createLocalOpenAiAdapter('http://127.0.0.1:8000/', {
    apiKey: '',
    fetchImpl: mockFetch,
  });
  const out1 = await adapterNoKey.generateJson({
    model: '',
    systemInstruction: 'sys',
    prompt: 'usr',
    responseSchema: { type: 'OBJECT', properties: { skip: { type: 'BOOLEAN' } } },
  });
  assert.equal(out1, '{"skip":false,"facts":[{"sourceCandidateIndex":0,"text":"Test","label":"FACT"}]}');
  assert.equal(requests[0].url, 'http://127.0.0.1:8000/v1/models');
  assert.equal(requests[0].headers.Authorization, undefined);
  assert.equal(requests[1].url, 'http://127.0.0.1:8000/v1/chat/completions');
  assert.equal(requests[1].body?.model, 'mlx-community/Qwen2.5-7B-Instruct');
  assert.deepEqual(requests[1].body?.response_format, { type: 'json_object' });
  assert.equal(requests[2].body?.response_format, undefined);
  assert.equal(requests[2].body?.reasoning_effort, undefined, '400 retry drops suppression too');
  assert.match(
    String((requests[1].body?.messages as Array<{ content: string }>)[0].content),
    /"type":"object"/
  );

  // Second call reuses cached model id and sends Bearer header when apiKey is provided.
  const adapterWithKey = createLocalOpenAiAdapter('http://127.0.0.1:8000/v1', {
    apiKey: 'local-secret',
    fetchImpl: mockFetch,
  });
  await adapterWithKey.generateJson({
    model: '',
    systemInstruction: 'sys',
    prompt: 'usr',
    responseSchema: { type: 'OBJECT' },
  });
  assert.equal(requests.filter((r) => r.url.endsWith('/v1/models')).length, 1);
  assert.equal(requests[3].headers.Authorization, 'Bearer local-secret');
});

test('curateArticleWithAi produces verbatim index-selected facts via local adapter and falls back on server error', async () => {
  const candidates = makeCandidates();
  const payload = {
    skip: false,
    facts: [
      { sourceCandidateIndex: 0, label: 'DISCOVERY', arcStage: 'background' },
      { sourceCandidateIndex: 1, label: 'ORIGIN', arcStage: 'background' },
      { sourceCandidateIndex: 2, label: 'DISCOVERY', arcStage: 'event' },
      { sourceCandidateIndex: 3, label: 'MECHANISM', arcStage: 'event' },
      { sourceCandidateIndex: 4, label: 'MECHANISM', arcStage: 'outcome' },
      { sourceCandidateIndex: 5, label: 'DISCOVERY', arcStage: 'outcome' },
    ],
  };

  const okAdapter = createLocalOpenAiAdapter('http://127.0.0.1:8000', {
    fetchImpl: async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  });

  const okRes = await curateArticleWithAi(
    {
      articleTitle: 'Antikythera mechanism',
      leadSummary: 'Ancient Greek analogue computer recovered from a shipwreck.',
      candidates,
    },
    { forceEnable: true, adapter: okAdapter, maxRpm: 300 }
  );
  assert.equal(okRes.usedLlm, true);
  assert.ok(okRes.facts.length >= 5);
  assert.equal(okRes.facts[0].text, candidates[0].text);

  const failingAdapter = createLocalOpenAiAdapter('http://127.0.0.1:8000', {
    fetchImpl: async () => new Response('down', { status: 500 }),
  });
  const failRes = await curateArticleWithAi(
    {
      articleTitle: 'Antikythera mechanism',
      leadSummary: 'Ancient Greek analogue computer recovered from a shipwreck.',
      candidates,
    },
    { forceEnable: true, adapter: failingAdapter, maxRetries: 0, maxRpm: 300 }
  );
  assert.equal(failRes.usedLlm, false);
  assert.deepEqual(failRes.facts, []);
  assert.match(failRes.fallbackReason || '', /^llm_error:Local LLM HTTP 500/);
});

import {
  DEFAULT_LOCAL_TIMEOUT_MS,
  detectReasoningSuppression,
  isRetryableStatusError,
  probeReasoningSuppression,
} from '../server/aiCurator.js';

test('isRetryableStatusError covers timeout/abort codes, names, and messages', () => {
  assert.equal(isRetryableStatusError(Object.assign(new Error('x'), { code: 'ECONNABORTED' })), true);
  assert.equal(isRetryableStatusError(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })), true);
  assert.equal(isRetryableStatusError(Object.assign(new Error('x'), { name: 'AbortError' })), true);
  assert.equal(isRetryableStatusError(Object.assign(new Error('x'), { name: 'TimeoutError' })), true);
  assert.equal(isRetryableStatusError(new Error('Request timed out')), true);
  assert.equal(isRetryableStatusError(new Error('The operation was aborted')), true);
  assert.equal(isRetryableStatusError(Object.assign(new Error('boom'), { status: 503 })), true);
  assert.equal(isRetryableStatusError(Object.assign(new Error('boom'), { status: 400 })), false);
  assert.equal(isRetryableStatusError(new Error('plain failure')), false);
});

test('DEFAULT_LOCAL_TIMEOUT_MS is 300_000', () => {
  assert.equal(DEFAULT_LOCAL_TIMEOUT_MS, 300_000);
});

test('detectReasoningSuppression picks fields in preference order', () => {
  assert.deepEqual(detectReasoningSuppression({ data: [{ id: 'm', reasoning_effort: ['low'] }] }), { reasoning_effort: 'none' });
  assert.deepEqual(detectReasoningSuppression({ data: [{ id: 'm', think: true }] }), { think: false });
  assert.deepEqual(detectReasoningSuppression({ data: [{ id: 'm', chat_template_kwargs: {} }] }), { chat_template_kwargs: { enable_thinking: false } });
  assert.deepEqual(detectReasoningSuppression({ data: [{ id: 'm', capabilities: { reasoning: true } }] }), { reasoning_effort: 'none' });
  assert.equal(detectReasoningSuppression({ data: [{ id: 'm' }] }), null);
});

test('probeReasoningSuppression never throws and returns null on failure', async () => {
  const bad: typeof fetch = async () => { throw new Error('down'); };
  assert.equal(await probeReasoningSuppression('http://127.0.0.1:8000', { fetchImpl: bad }), null);
  const noSupp: typeof fetch = async () => new Response(JSON.stringify({ data: [{ id: 'm' }] }), { status: 200 });
  assert.equal(await probeReasoningSuppression('http://127.0.0.1:8000', { fetchImpl: noSupp }), null);
});

test('adapter sends suppression once-probed, drops it on 400, and probes only once', async () => {
  _clearLocalModelCache();
  const chatBodies: Record<string, unknown>[] = [];
  let modelsCalls = 0;
  let chatCalls = 0;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/v1/models')) {
      modelsCalls += 1;
      return new Response(JSON.stringify({ data: [{ id: 'm1', reasoning_effort: ['low', 'high'] }] }), { status: 200 });
    }
    chatCalls += 1;
    chatBodies.push(JSON.parse(String(init?.body)));
    if (chatCalls === 1) return new Response('bad', { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"skip":false,"facts":[]}' } }] }), { status: 200 });
  };
  const adapter = createLocalOpenAiAdapter('http://127.0.0.1:8000', { fetchImpl: mockFetch });
  await adapter.generateJson({ model: 'explicit', systemInstruction: 's', prompt: 'p', responseSchema: { type: 'OBJECT' } });
  assert.equal(chatBodies[0].reasoning_effort, 'none');
  assert.equal('reasoning_effort' in chatBodies[1], false);
  await adapter.generateJson({ model: 'explicit', systemInstruction: 's', prompt: 'p', responseSchema: { type: 'OBJECT' } });
  assert.equal(modelsCalls, 1);
});

test('curateArticleWithAi retries after a timeout and succeeds on the second call', async () => {
  await withIsolatedDirs(async () => {
    const candidates = makeCandidates();
    const payload = {
      skip: false,
      facts: [
        { sourceCandidateIndex: 0, label: 'DISCOVERY', arcStage: 'background' },
        { sourceCandidateIndex: 1, label: 'ORIGIN', arcStage: 'background' },
        { sourceCandidateIndex: 2, label: 'DISCOVERY', arcStage: 'event' },
        { sourceCandidateIndex: 3, label: 'MECHANISM', arcStage: 'event' },
        { sourceCandidateIndex: 4, label: 'MECHANISM', arcStage: 'outcome' },
        { sourceCandidateIndex: 5, label: 'DISCOVERY', arcStage: 'outcome' }      ],
    };
    let calls = 0;
    const flakyAdapter = {
      async generateJson() {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' });
        return JSON.stringify(payload);
      },
    };
    const baseBackoffMs = 1;
    const started = Date.now();
    const res = await curateArticleWithAi(
      { articleTitle: 'Antikythera mechanism', leadSummary: 'Ancient Greek analogue computer recovered from a shipwreck.', candidates },
      { forceEnable: true, adapter: flakyAdapter, maxRetries: 1, baseBackoffMs, maxRpm: 300 }
    );
    const elapsed = Date.now() - started;
    assert.equal(calls, 2);
    assert.equal(res.usedLlm, true);
    assert.ok(res.facts.length > 0);
    assert.ok(elapsed >= baseBackoffMs, `expected elapsed >= ${baseBackoffMs}ms, got ${elapsed}ms`);
  });
});

test('unsupported backend sends no suppression field and logs the no-op', async () => {
  await withIsolatedDirs(async () => {
    _clearLocalModelCache();
    let chatBody: Record<string, unknown> | undefined;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/v1/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'm1' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      chatBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"skip":false,"facts":[]}' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const adapter = createLocalOpenAiAdapter('http://127.0.0.1:8000', { fetchImpl: mockFetch });
    const captured: string[] = [];
    const origInfo = console.info;
    const origWarn = console.warn;
    console.info = (...args: unknown[]) => { captured.push(args.map(String).join(' ')); };
    console.warn = (...args: unknown[]) => { captured.push(args.map(String).join(' ')); };
    try {
      await adapter.generateJson({ model: '', systemInstruction: 'sys', prompt: 'usr', responseSchema: { type: 'OBJECT' } });
    } finally {
      console.info = origInfo;
      console.warn = origWarn;
    }
    assert.ok(chatBody, 'expected a chat request');
    assert.equal('reasoning_effort' in chatBody, false);
    assert.equal('think' in chatBody, false);
    assert.equal('chat_template_kwargs' in chatBody, false);
    assert.match(captured.join('\n'), /no reasoning_effort, think, chat_template_kwargs.*sending no suppression field/i);
  });
});
