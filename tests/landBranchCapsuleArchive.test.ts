// story: e04s03 — see specs/bugs/BUG-2026-12-02T00-00-00Z__land-archived-a-backlog-epic-from-a-prose-citation.md
//
// scripts/land-branch.sh archives an epic capsule when every story id it finds is `done`. It found
// those ids by grepping the whole capsule for `e[0-9]+s[0-9]+`, which matches prose as readily as it
// matches the `stories:` list. On 2026-12-02 a land of plan/i02-accessibility-epics archived
// e05-accessibility-conformance-gate: a `status: backlog` capsule with `stories: []`, whose rationale
// happened to cite e04s01 as a precedent. e04s01 is done, so "all stories done" was vacuously true.
//
// The script already carries a guard for the zero-story case, and that guard used the same grep, so
// the foreign citation counted as a story and defeated it. Two defects, one root cause: the capsule's
// ownership of a story id was inferred from text instead of read from its structure.
//
// A file a tool rewrites is source code, and a directory a tool moves is the same hazard with worse
// blast radius. This pins that a capsule is only ever judged by the stories it declares.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const REPO = path.resolve(import.meta.dirname, '..');
const ARCHIVER = path.join(REPO, 'scripts', 'lib', 'completed-epic-capsules.sh');

interface Capsule {
  dir: string;
  id: string;
  status: string;
  stories: Array<{ id: string; status: string }>;
  /** Extra prose appended to the capsule body; foreign story ids live here. */
  prose?: string;
}

function makeTree(root: string, capsules: Capsule[], statuses: Record<string, string>): void {
  const specs = path.join(root, 'specs');
  mkdirSync(path.join(specs, 'epics'), { recursive: true });

  const lines = ['development_status:', '  date: ' + "'2026-12-02'"];
  for (const [id, status] of Object.entries(statuses)) lines.push(`  ${id}: ${status}`);
  writeFileSync(path.join(specs, 'execution-status.yaml'), lines.join('\n') + '\n', 'utf-8');

  for (const c of capsules) {
    const dir = path.join(specs, 'epics', c.dir);
    mkdirSync(dir, { recursive: true });
    const body = [`id: ${c.id}`, `title: ${c.dir}`, `status: ${c.status}`, 'stories:'];
    for (const s of c.stories) {
      body.push(`  - id: ${s.id}`, `    title: story ${s.id}`, `    status: ${s.status}`);
    }
    if (c.prose) body.push(`about: >-`, ...c.prose.split('\n').map((l) => `  ${l}`));
    writeFileSync(path.join(dir, 'epic.yaml'), body.join('\n') + '\n', 'utf-8');
  }
}

function archivable(root: string): string[] {
  const out = execFileSync('bash', [ARCHIVER], {
    cwd: root,
    encoding: 'utf-8',
    env: { ...process.env, BP_SPECS_ROOT: path.join(root, 'specs') },
    timeout: 60_000,
  });
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

test('a backlog capsule whose prose cites a completed foreign story is never archived', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bp-archive-'));
  makeTree(
    root,
    [
      {
        dir: 'e05-conformance-gate',
        id: 'e05',
        status: 'backlog',
        stories: [],
        prose: 'The precedent to copy is the smoke story e04s01, which is done.',
      },
    ],
    { e05: 'backlog', e04: 'done', e04s01: 'done' },
  );

  assert.deepEqual(
    archivable(root),
    [],
    'a capsule with zero declared stories cannot be complete, whatever its prose cites',
  );
});

test('only capsules whose own declared stories are all done are archived', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bp-archive-'));
  makeTree(
    root,
    [
      {
        dir: 'e06-complete',
        id: 'e06',
        status: 'done',
        stories: [
          { id: 'e06s01', status: 'done' },
          { id: 'e06s02', status: 'done' },
        ],
        prose: 'Follows e04s01 and e05s01, both done.',
      },
      {
        dir: 'e07-partial',
        id: 'e07',
        status: 'in_progress',
        stories: [
          { id: 'e07s01', status: 'done' },
          { id: 'e07s02', status: 'backlog' },
        ],
        prose: 'Depends on e06s01.',
      },
    ],
    {
      e06: 'done',
      e06s01: 'done',
      e06s02: 'done',
      e07: 'in_progress',
      e07s01: 'done',
      e07s02: 'backlog',
      e04: 'done',
      e04s01: 'done',
      e05: 'done',
      e05s01: 'done',
    },
  );

  const got = archivable(root);
  assert.deepEqual(got, ['specs/epics/e06-complete'], 'e07 has an undone story of its own and must stay');
});

test('a story id owned by another epic is never attributed to this capsule', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bp-archive-'));
  // e08 declares nothing; the only e8s-shaped id is a typo'd reference to e09s01 in prose.
  makeTree(
    root,
    [{ dir: 'e08-empty', id: 'e08', status: 'backlog', stories: [], prose: 'Pairs with e09s01.' }],
    { e08: 'backlog', e09: 'done', e09s01: 'done' },
  );

  assert.deepEqual(archivable(root), [], 'e09s01 belongs to e09; citing it must not make e08 complete');
});

test('the archiver reads the capsule stories list rather than the whole file', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bp-archive-'));
  // A capsule that IS complete, whose prose cites a story that is NOT done. If prose were scanned,
  // a foreign unfinished story would wrongly block a genuinely finished epic.
  makeTree(
    root,
    [
      {
        dir: 'e10-done',
        id: 'e10',
        status: 'done',
        stories: [{ id: 'e10s01', status: 'done' }],
        prose: 'The deferred ordered-text alternative, tracked as e11s01, is not in this epic.',
      },
    ],
    { e10: 'done', e10s01: 'done', e11: 'backlog', e11s01: 'backlog' },
  );

  assert.deepEqual(
    archivable(root),
    ['specs/epics/e10-done'],
    'an undone foreign story must not hold a completed epic in place',
  );
});
