// Story e09s01 — contract test pinning the motion convention so it cannot silently rot
// back into multiple places (the defect class the epic exists to close).
// Source-level assertions against the reader path; the rendered-page proof is e09s02.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SRC = 'src';
const SEAM_FILE = join(SRC, 'hooks', 'useReducedMotion.ts');
const FEED_CONTAINER = join(SRC, 'components', 'FeedContainer.tsx');

function listSrcFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listSrcFiles(full));
    else if (/\.(ts|tsx|css)$/.test(entry)) out.push(full);
  }
  return out;
}

describe('the policy is stated once', () => {
  it('only the seam and the stylesheet name the media feature in src/', () => {
    const namers = listSrcFiles(SRC)
      .filter((f) => readFileSync(f, 'utf8').includes('prefers-reduced-motion'))
      .sort();
    assert.deepEqual(
      namers,
      [SEAM_FILE, join(SRC, 'index.css')].sort(),
      `prefers-reduced-motion must appear only in the seam and index.css, found in: ${namers.join(', ')}`,
    );
  });

  it('no component re-decides the preference with the motion-reduce variant', () => {
    const offenders = listSrcFiles(join(SRC, 'components'))
      .filter((f) => readFileSync(f, 'utf8').includes('motion-reduce:'));
    assert.deepEqual(offenders, [], `motion-reduce: variant re-introduced in: ${offenders.join(', ')}`);
  });

  it('no reader-path animate- utility escapes the convention class', () => {
    const files = [
      ...listSrcFiles(join(SRC, 'components')),
      join(SRC, 'App.tsx'),
    ];
    const offenders: string[] = [];
    for (const file of files) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (/\banimate-/.test(line) && !line.includes('riffle-motion')) {
          offenders.push(`${file}: ${line.trim().slice(0, 90)}`);
        }
      }
    }
    assert.deepEqual(offenders, [], `animate- utility without the convention class:\n${offenders.join('\n')}`);
  });
});

describe('the synchronous-close constraint survives the seam', () => {
  it('the reduced-motion close branch performs no timer', () => {
    const src = readFileSync(FEED_CONTAINER, 'utf8');
    // Locate the closeHelp callback and its reduced-motion branch.
    const closeHelpIdx = src.indexOf('const closeHelp');
    assert.notEqual(closeHelpIdx, -1, 'closeHelp not found in FeedContainer');
    const branch = src.slice(closeHelpIdx, closeHelpIdx + 700);
    assert.match(
      branch,
      /prefersReducedMotion\(\)/,
      'closeHelp must consult the seam, not an inline matchMedia read',
    );
    const reducedIdx = branch.indexOf('if (reducedMotion)');
    assert.notEqual(reducedIdx, -1, 'closeHelp lost its reduced-motion branch');
    const reducedBranch = branch.slice(reducedIdx, branch.indexOf('} else', reducedIdx));
    assert.ok(
      !reducedBranch.includes('setTimeout'),
      `the reduced-motion close regressed to a timer:\n${reducedBranch}`,
    );
    assert.match(
      branch.slice(branch.indexOf('} else')),
      /setTimeout/,
      'the normal close must keep its timed exit',
    );
  });

  it('no component inlines a raw matchMedia read of the preference', () => {
    const files = [...listSrcFiles(join(SRC, 'components')), join(SRC, 'App.tsx')];
    const offenders = files.filter((f) =>
      /matchMedia\??\.\(\s*['"`]\(prefers-reduced-motion/.test(readFileSync(f, 'utf8')),
    );
    assert.deepEqual(offenders, [], `raw matchMedia read re-introduced in: ${offenders.join(', ')}`);
  });
});