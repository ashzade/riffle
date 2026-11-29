// story: e04s04 — see specs/bugs/BUG-2026-11-29T21-40-00Z__status-seeder-deleted-keys-it-did-not-own.md
//
// scripts/sync-status-from-epics.sh rewrites specs/execution-status.yaml, but it only writes the
// three sections it knows: development_status, epics, stories. The file also carries `gate_trace`
// (the traceability verdict plus an 858-character rationale) and `dev_status_note`. One documented
// run dropped both — 235 lines to 194 — while the preload regex harvested their nested scalars
// (story, verdict, generated_at, heuristic_ratio) *into* development_status as fake story keys.
// G-12 passed afterwards, because it only compares story status.
//
// A file that a tool rewrites is source code. This pins that rewriting it cannot lose a section.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const REPO = path.resolve(import.meta.dirname, '..');
const SEEDER = path.join(REPO, 'scripts', 'sync-status-from-epics.sh');

const FIXTURE_EXEC = [
  'development_status:',
  "  date: '2026-11-29'",
  '  e05: done',
  '  e05s01: done',
  '',
  'gate_trace:',
  '  story: e05s01',
  "  generated_at: '2026-11-28T19:40:00Z'",
  '  verdict: CONCERNS',
  '  heuristic_ratio: 0.655',
  '  downgrade_applied: true',
  "  rationale: 'R1 no dark stories. This block must survive the seeder untouched.'",
  '',
  'dev_status_note: >-',
  '  A multi-line note with a blank line after it.',
  '',
  '  It continues here, so a regex bounded at ^\\S would truncate it.',
  '',
  'epics:',
  '  e05:',
  '    status: done',
  '    title: Seeder fixture epic',
  '    wsjf: 1.5',
  '    total_bcps: 2',
  '',
  'stories:',
  '  e05s01:',
  '    status: done',
  '    title: Seeder fixture story',
  '    bcps: 2',
  '    epic: e05',
  '    tasks_total: 1',
  '    tasks_passing: 1',
  '    tasks_failing: 0',
  '    risk_max: P2',
  '    security_max: none',
  '',
].join('\n');

/** Top-level blocks of a YAML file, keyed by name, value is the block's raw text. */
function topLevelBlocks(text: string): Map<string, string> {
  const blocks = new Map<string, string>();
  let current: string | null = null;
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    const top = /^([A-Za-z_][A-Za-z0-9_]*):/.exec(line);
    if (top) {
      if (current) blocks.set(current, lines.join('\n'));
      current = top[1];
      lines.length = 0;
      lines.push(line);
    } else if (current) {
      lines.push(line);
    }
  }
  if (current) blocks.set(current, lines.join('\n'));
  return blocks;
}

/** development_status is a flat map of scalars; parse it without a YAML dependency. */
function developmentStatus(text: string): Map<string, string> {
  const block = topLevelBlocks(text).get('development_status') ?? '';
  const out = new Map<string, string>();
  for (const line of block.split('\n').slice(1)) {
    const m = /^  ([A-Za-z0-9._-]+):[ \t]*(\S.*)$/.exec(line);
    if (m) out.set(m[1], m[2].trim());
  }
  return out;
}

function makeFixtureTree(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bp-seeder-'));
  const specs = path.join(root, 'specs');
  const epicDir = path.join(specs, 'epics', 'e05-seeder-fixture');
  mkdirSync(epicDir, { recursive: true });
  writeFileSync(path.join(specs, 'execution-status.yaml'), FIXTURE_EXEC, 'utf-8');
  writeFileSync(path.join(specs, 'release-plan.yaml'), 'epics:\n  - id: e05\n    wsjf: 1.5\n', 'utf-8');
  writeFileSync(
    path.join(epicDir, 'epic.yaml'),
    [
      'id: e05',
      'title: Seeder fixture epic',
      'total_bcps: 2',
      'status: done',
      'stories:',
      '  - id: e05s01',
      '    title: Seeder fixture story',
      '    bcps: 2',
      '    status: done',
      '',
    ].join('\n'),
    'utf-8',
  );
  return specs;
}

function runSeeder(specsRoot: string): void {
  execFileSync('bash', [SEEDER], {
    cwd: REPO,
    encoding: 'utf-8',
    env: { ...process.env, BP_SPECS_ROOT: specsRoot },
    timeout: 120_000,
  });
}

test('the status seeder preserves every top-level block it does not own', () => {
  const specs = makeFixtureTree();
  const file = path.join(specs, 'execution-status.yaml');
  const before = topLevelBlocks(readFileSync(file, 'utf-8'));

  runSeeder(specs);
  const after = topLevelBlocks(readFileSync(file, 'utf-8'));

  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), 'seeding must not drop a section');
  assert.equal(after.get('gate_trace'), before.get('gate_trace'), 'gate_trace must survive verbatim');
  assert.equal(
    after.get('dev_status_note'),
    before.get('dev_status_note'),
    'the note must survive verbatim, including its interior blank line',
  );
});

test('the status seeder does not harvest nested scalars from sibling blocks', () => {
  const specs = makeFixtureTree();
  const file = path.join(specs, 'execution-status.yaml');

  runSeeder(specs);
  const status = developmentStatus(readFileSync(file, 'utf-8'));

  for (const foreign of ['story', 'verdict', 'generated_at', 'heuristic_ratio', 'downgrade_applied', 'rationale']) {
    assert.ok(
      !status.has(foreign),
      `development_status picked up '${foreign}' from a sibling block — the seeder is reading past its own section`,
    );
  }
  assert.equal(status.get('e05'), 'done', 'owned keys must still be seeded/preserved');
  assert.equal(status.get('e05s01'), 'done');
});

test('the status seeder is idempotent', () => {
  const specs = makeFixtureTree();
  const file = path.join(specs, 'execution-status.yaml');

  runSeeder(specs);
  const first = readFileSync(file, 'utf-8');
  runSeeder(specs);
  const second = readFileSync(file, 'utf-8');

  assert.equal(second, first, 'a second run must be a no-op, not another rewrite');
});
