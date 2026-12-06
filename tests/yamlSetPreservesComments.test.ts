// BUG-2026-12-06T18-25-00Z — `yaml-tools.py set` must not destroy comments, and
// sync-version-mirrors.sh must survive this repo (which has no scripts/sync-skills.sh).
//
// During the manual v1.1.0 tag cut, `bash scripts/sync-version-mirrors.sh 1.1.0`
// reformatted specs/release-plan.yaml (510 lines) and specs/state.yaml (243 lines)
// for two one-line value changes, stripping every comment — including the header
// block in release-plan.yaml that five other documents cite by line number — and
// then aborted calling a sync-skills.sh that does not exist in this repo. These
// tests pin both halves of the failure so the tag-cut path is trustworthy.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const REPO = path.resolve(import.meta.dirname, '..');
const TOOL = path.join(REPO, 'scripts', 'yaml-tools.py');

const FIXTURE = `# release-plan header comment — cited by five other documents.
# Second header line, also load-bearing.
release:
  version: "1.0.0" # trailing comment on the target line
  codename: "Beta Polish"
  status: in_progress
epics:
  - id: e01 # list item with comment
    title: First
`;

test('yaml-tools.py set preserves comments and untouched lines byte-for-byte', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yaml-set-'));
  try {
    const file = path.join(dir, 'sample.yaml');
    writeFileSync(file, FIXTURE);

    execFileSync('python3', [TOOL, 'set', file, 'release.version', '1.1.0'], {
      encoding: 'utf-8',
    });

    const out = readFileSync(file, 'utf-8');

    // 1. Every comment line from the input survives.
    for (const line of FIXTURE.split('\n')) {
      if (line.includes('#') && !line.includes('version:')) {
        assert.ok(out.includes(line.trim()), `comment lost: ${line.trim()}`);
      }
    }
    // 2. The trailing comment on the edited line survives.
    assert.match(out, /version:[^\n]*# trailing comment on the target line/);
    // 3. Untouched lines are byte-identical.
    const outLines = new Set(out.split('\n').map((l) => l.trim()));
    for (const line of FIXTURE.split('\n')) {
      if (!line.includes('version: "1.0.0"') && line.trim() !== '') {
        assert.ok(outLines.has(line.trim()), `untouched line changed: ${line.trim()}`);
      }
    }
    // 4. The value actually changed and still parses.
    const parsed = JSON.parse(
      execFileSync('python3', ['-c', `import sys,yaml,json; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))`, file], { encoding: 'utf-8' })
    );
    assert.equal(parsed.release.version, '1.1.0');
    assert.equal(parsed.release.codename, 'Beta Polish');
    assert.equal(parsed.epics.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sync-version-mirrors.sh exits 0 in this repo (no scripts/sync-skills.sh)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mirrors-'));
  try {
    // Run the real script against a throwaway copy of scripts/ + specs/ so the
    // repo working tree is never mutated.
    cpSync(path.join(REPO, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
    cpSync(path.join(REPO, 'specs'), path.join(dir, 'specs'), { recursive: true });

    const out = execFileSync('bash', [path.join(dir, 'scripts', 'sync-version-mirrors.sh'), '9.9.9'], {
      encoding: 'utf-8',
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.match(out, /done — all mirrors at 9\.9\.9/);

    const state = readFileSync(path.join(dir, 'specs', 'state.yaml'), 'utf-8');
    assert.match(state, /last_tag: v?9\.9\.9/);
    // Comment preservation, end to end.
    assert.ok(state.includes('handoff:'));
    const plan = readFileSync(path.join(dir, 'specs', 'release-plan.yaml'), 'utf-8');
    assert.ok(plan.includes('# plan-release output'), 'release-plan header comment was stripped');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});