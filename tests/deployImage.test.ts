import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// The audit lives in scripts/deploy-check.mjs so `npm run deploy:check` says the same thing a
// failing test does. It is here, in the suite, because CI is the only place that sees an image
// built without devDependencies — every local run has them installed.
import { auditDeployImage, runtimeImageContents, walkServerGraph } from '../scripts/deploy-check.mjs';

test('the Docker runtime layer can import the server graph', () => {
  const { violations } = auditDeployImage();
  assert.deepEqual(violations, [], 'the container would crash before listen():\n' + violations.join('\n'));
});

test('CI runs the deploy audit as a named gate, not only as a local script', () => {
  // e04s03. The audit existed and `npm run deploy:check` existed, but nothing on CI invoked it, so an
  // image that cannot import its own server graph was only caught by whoever remembered to run it.
  // A step name is asserted too: "Deploy check" is what a reviewer sees in the checks list.
  const ci = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /- name: Deploy check/, 'the gate must be named so a failure is attributable');
  assert.match(ci, /run: npm run deploy:check/, 'the gate must run the same audit as the local script');
});

test('the audit is looking at a real graph, not an empty one', () => {
  // Guards the guard: if the walk silently stopped working, the check above would pass vacuously.
  const { files, staticPackages } = walkServerGraph();
  assert.ok(files.size > 50, `only ${files.size} files in the server graph`);
  assert.ok(staticPackages.has('express'), 'express should be found in the graph');
  assert.ok(runtimeImageContents().has('dist'), 'the runtime stage must copy the built client');
});

test('a dev-only package is reachable only through a dynamic import', () => {
  // vite is used by the dev middleware and is a devDependency, so a module-scope import of it in
  // the server graph is the exact bug that failed the deploy.
  const { files } = walkServerGraph();
  const graph = [...files].filter((f) => /\.(ts|tsx)$/.test(f));
  for (const rel of graph) {
    const source = fs.readFileSync(path.resolve(rel), 'utf-8');
    const staticVite = new RegExp("^\\s*import\\s[^;]*from\\s*['\"]vite['\"]", 'm').test(source);
    assert.equal(staticVite, false, `${rel} statically imports vite, which is a devDependency`);
  }
});
