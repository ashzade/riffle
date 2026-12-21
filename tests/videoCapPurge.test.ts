/**
 * BUG-2026-12-10T02-29-50Z — the stored-row purge must demote over-cap AND
 * unknown-duration Commons videos (R1 strict: allowed only with a known
 * duration at or below the cap) and must not touch other hosts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  commonsFileName,
  findOverCapViolations,
  resolveCommonsDurations,
  type StoredVideoRow,
} from '../server/videoCapPurge.ts';
import { WIKIMEDIA_USER_AGENT } from '../server/wikimediaShared.ts';

const CAP = 600;

test('commonsFileName extracts the file name for Commons URLs only', () => {
  assert.equal(
    commonsFileName('https://upload.wikimedia.org/wikipedia/commons/7/73/Scott_Lilienfeld_ESC2017.webm'),
    'Scott_Lilienfeld_ESC2017.webm'
  );
  assert.equal(
    commonsFileName('https://upload.wikimedia.org/wikipedia/commons/example.ogg'),
    'example.ogg'
  );
  assert.equal(commonsFileName('yt:dQw4w9WgXcQ'), null);
  assert.equal(commonsFileName('https://archive.org/details/foo.mp4'), null);
});

test('findOverCapViolations flags over-cap and unknown-duration videos, keeps in-cap', () => {
  const rows: StoredVideoRow[] = [
    { id: 1, topicId: 't1', slideIndex: 0, mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/aa/Long.webm' },
    { id: 2, topicId: 't2', slideIndex: 1, mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/b/bb/Short.ogv' },
    { id: 3, topicId: 't3', slideIndex: 0, mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/c/cc/Mystery.webm' },
    { id: 4, topicId: 't4', slideIndex: 0, mediaUrl: 'yt:abc123' },
  ];
  const known = new Map<string, number>([
    ['Long.webm', 2340],
    ['Short.ogv', 45],
  ]);
  const violations = findOverCapViolations(rows, (name) => known.get(name), CAP);
  assert.deepEqual(
    violations.map((v) => [v.id, v.reason]),
    [
      [1, 'over_cap'],
      [3, 'unknown_duration'],
    ]
  );
  assert.equal(violations[0].durationSec, 2340);
  assert.equal(violations[1].durationSec, null);
});

test('findOverCapViolations treats a video exactly at the cap as allowed', () => {
  const rows: StoredVideoRow[] = [
    { id: 9, topicId: 't9', slideIndex: 0, mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/d/dd/Edge.ogv' },
  ];
  const violations = findOverCapViolations(rows, () => CAP, CAP);
  assert.equal(violations.length, 0);
});

test('resolveCommonsDurations sends WIKIMEDIA_USER_AGENT header and parses durations', async () => {
  let seenUserAgent: string | undefined;
  const mockFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seenUserAgent = headers.get('User-Agent') ?? undefined;
    return new Response(
      JSON.stringify({
        query: {
          pages: [
            { title: 'File:Short clip.webm', videoinfo: [{ duration: 42.5 }] },
          ],
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const durations = await resolveCommonsDurations(['Short_clip.webm'], mockFetch);
  assert.equal(seenUserAgent, WIKIMEDIA_USER_AGENT);
  assert.equal(durations.get('Short clip.webm'), 42.5);
});
