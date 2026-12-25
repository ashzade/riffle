// story: t_150ce9f7 — pin the run-tests.sh fixes: a bounded, scoped, live-streaming
// runner whose tally guard cannot be fooled by a tee-flush race.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const REPO = path.resolve('.');
const script = fs.readFileSync(path.join(REPO, 'scripts', 'run-tests.sh'), 'utf-8');
const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf-8')) as {
  scripts: Record<string, string>;
};
const eslintConfig = fs.readFileSync(path.join(REPO, 'eslint.config.mjs'), 'utf-8');

test('run-tests.sh injects a --test-timeout ceiling unless the caller set one', () => {
  assert.match(script, /--test-timeout=300000/, 'a default per-test ceiling must bound a hanging test');
  assert.match(script, /HAS_TIMEOUT/, 'an explicit caller --test-timeout must win over the default');
});

test('run-tests.sh scopes positional file arguments instead of always appending the glob', () => {
  assert.match(script, /\.test\.ts\) FILES=/, 'positional test files must be collected');
  assert.match(script, /if \[ -z "\$FILES" \]; then/, 'the full glob must apply only when no file was named');
  assert.match(script, /\$FLAGS \$FILES/, 'node must receive the collected files, not an unconditional glob');
});

test('run-tests.sh streams live through a pipeline the shell waits on before the guard', () => {
  assert.match(script, /\| tee "\$OUT"/, 'output must stream live via tee');
  assert.match(script, /code=\$\{PIPESTATUS\[0\]\}/, 'the exit code must be the test process, not tee');
  const invocation = script.split('\n').find((l) => l.includes('node --import tsx --test')) ?? '';
  assert.doesNotMatch(invocation, /> >\(tee/, 'process substitution must not return: its flush race can fake a tally miss');
  assert.match(script, /node scripts\/lib\/tally-guard\.mjs < "\$OUT"/, 'the tally guard must still check the captured output');
});

test('run-tests.sh keeps mktemp DATA_DIR/LOG_DIR isolation and a single trap', () => {
  assert.match(script, /mktemp -d/, 'a fresh run dir must be created per run');
  assert.equal((script.match(/^trap /gm) ?? []).length, 1, 'exactly one trap: a second would leak $OUT/$RUN_TMP');
});

test('test:coverage enforces the 80% lines floor documented in AGENTS.md', () => {
  assert.match(pkg.scripts['test:coverage'] ?? '', /--test-coverage-lines=80/, 'coverage floor must match the documented 80%');
});

test('eslint ignores vendored/tooling directories so local lint matches CI', () => {
  for (const dir of ['.agents', '.claude', '.codegraph', '.pi']) {
    assert.match(eslintConfig, new RegExp(`'${dir.replace('.', '\\.')}/\\*\\*/\\*'`), `${dir}/ must be ignored`);
  }
});
