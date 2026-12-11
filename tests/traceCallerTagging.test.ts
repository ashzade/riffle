/**
 * BUG-2026-12-11T14-00-00Z — every line in logs/media_resolution.jsonl must
 * carry a `caller` tag and the writer's `pid`.
 *
 * Two callers share the log (BUG-2026-12-11T12-56-00Z rec 1): the card
 * resolver (`resolveMediaForCard`) and the gap engine's candidate search
 * (`searchMediaCandidates`, also used for content-pool fact/chapter fills).
 * With no caller tag the text_dominant% metric mixes both and is meaningless
 * as a resolver-health signal; with no pid, lines from concurrent dev
 * instances cannot be attributed (BUG-2026-12-11T04-22-00Z rec 2).
 *
 * `appendResolutionTraceLog()` is the single writer — it stamps both fields
 * on every line, so both call paths are covered at the source.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { LOG_DIR } from '../server/paths.js';
import { resolveMediaForCard, searchMediaCandidates } from '../server/mediaResolver.js';
import type { MediaTrace } from '../server/types.js';

interface LogLine extends Omit<MediaTrace, 'caller' | 'pid'> {
  ts?: string;
  /** Deliberately widened to `string` so the RED assertion shows the raw untagged value. */
  caller?: string;
  pid?: number;
}

const LOG_FILE = path.resolve(LOG_DIR, 'media_resolution.jsonl');

/** The writer appends fire-and-forget; poll until a line with `title` lands. */
async function waitForLine(title: string, timeoutMs = 5000): Promise<LogLine> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(LOG_FILE)) {
      const lines = fs.readFileSync(LOG_FILE, 'utf-8').split('\n').filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const parsed = JSON.parse(lines[i]) as LogLine;
          if (parsed.title === title) return parsed;
        } catch {
          // skip malformed line
        }
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`no trace line for "${title}" appeared in ${LOG_FILE} within ${timeoutMs}ms`);
}

/** Everything in the cascade fails fast and benignly (no network in tests). */
function stubAllFetch404(): () => void {
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch;
  return () => {
    globalThis.fetch = origFetch;
  };
}

test('resolveMediaForCard lines are stamped caller="resolver" + pid', async () => {
  const title = `TraceTag Resolver Probe ${Date.now()}`;
  const restore = stubAllFetch404();
  try {
    await resolveMediaForCard(title, '', false, undefined, 'A probe topic for trace tagging', {
      mode: 'ingest',
    });
  } finally {
    restore();
  }
  const line = await waitForLine(title);
  assert.equal(line.caller, 'resolver', 'resolver traces must be tagged caller="resolver"');
  assert.equal(line.pid, process.pid, 'trace lines must carry the writing process pid');
});

test('searchMediaCandidates lines are stamped caller="gap-search" + pid', async () => {
  const title = `TraceTag GapSearch Probe ${Date.now()}`;
  const restore = stubAllFetch404();
  try {
    await searchMediaCandidates(title, '', { mode: 'ingest' }, 4);
  } finally {
    restore();
  }
  const line = await waitForLine(title);
  assert.equal(line.caller, 'gap-search', 'gap-search traces must be tagged caller="gap-search"');
  assert.equal(line.pid, process.pid, 'trace lines must carry the writing process pid');
});