#!/usr/bin/env node
// story: e04s03 — the deploy audit the CI gate runs; see the deploy-check job in ci.yml.
/**
 * Does the Docker runtime image actually contain what `tsx server.ts` needs?
 *
 * Render builds this repo with `runtime: docker`, `healthCheckPath: /healthz`, and a runtime layer
 * that installs `npm ci --omit=dev` and then copies a *named list* of paths out of the builder.
 * Anything the server reaches for that is not on that list — or that lives only in a
 * devDependency — fails at import time, before `listen()`, so the health check never passes and
 * the deploy is reported as failed with nothing but a crash loop to read. Two of those happened
 * (both since resolved, kept here as the cautionary tale):
 *
 *   1. `import { createServer } from 'vite'` at the top of server.ts. Vite is a devDependency, and
 *      it is used on one dev-only branch; a module-scope import made it load in production too.
 *   2. `import firebaseConfig from '../firebase-applet-config.json'` in src/firebase.ts, reached
 *      through src/services/mediaSuppression.ts. The file is tracked, but the runtime stage never
 *      copied it. (The whole Firebase layer was removed in favour of the Postgres blocklist,
 *      ADR-0008 — this hazard class is gone with it.)
 *
 * So this walks the real module graph and checks it against the real Dockerfile:
 *
 *   - every *statically* imported bare specifier must be a declared runtime dependency (or a node
 *     builtin). A devDependency may still be used, but only behind a dynamic `import()`, which is
 *     what the dev Vite branch does now;
 *   - every file the graph statically imports must be inside a path the runtime stage copies.
 *
 * Deliberately not checked: files read with `fs` at runtime (`data/`, `logs/`, `riffle-pipeline/`)
 * — those are environment state the image is not supposed to carry, and the code handles their
 * absence. Root-level `*.json` named in a `process.cwd()` literal is the one exception, because a
 * tracked config there is a build input someone will expect to be present.
 *
 * Run: `npm run deploy:check` (CI runs it too, as tests/deployImage.test.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import module from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = 'server.ts';

const BUILTINS = new Set([
  ...module.builtinModules,
  ...module.builtinModules.map((m) => `node:${m}`),
]);

function isRepoFile(rel) {
  return fs.existsSync(path.resolve(ROOT, rel)) && fs.statSync(path.resolve(ROOT, rel)).isFile();
}

/** `import x from 'y'`, `export * from 'y'`, `import 'y'` — and separately, `import('y')`. */
function specifiers(source) {
  const statics = [];
  const dynamics = [];
  const staticRe = /(?:^|\n)\s*(?:import|export)\s(?:[^;'"()]*?\bfrom\s*)?['"]([^'"]+)['"]/g;
  for (const m of source.matchAll(staticRe)) statics.push(m[1]);
  for (const m of source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) dynamics.push(m[1]);
  return { statics, dynamics };
}

/** ./x.js is how ESM writes it; the repo is TypeScript, so try the sources it compiles from. */
function resolveRelative(fromRel, spec) {
  const base = path.resolve(ROOT, path.dirname(fromRel), spec);
  const trimmed = base.replace(/\.js$/, '');
  const attempts = [base, `${trimmed}.ts`, `${trimmed}.tsx`, `${trimmed}.json`, path.join(trimmed, 'index.ts')];
  for (const candidate of attempts) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return path.relative(ROOT, candidate);
  }
  return null; // ambient/optional (e.g. a virtual module) — not something the image must carry
}

function packageOf(spec) {
  const clean = spec.startsWith('node:') ? spec.slice(4) : spec;
  const parts = clean.split('/');
  return clean.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** Walk the graph from server.ts. Returns every file it reaches, plus how each edge was written. */
export function walkServerGraph() {
  const runtimeDeps = new Set([
    ...Object.keys(JSON.parse(fs.readFileSync(path.resolve(ROOT, 'package.json'), 'utf-8')).dependencies ?? {}),
    ...Object.keys(JSON.parse(fs.readFileSync(path.resolve(ROOT, 'package.json'), 'utf-8')).optionalDependencies ?? {}),
  ]);
  const files = new Set();
  const queue = [ENTRY];
  const staticPackages = new Map(); // package -> first file that imported it
  const dynamicPackages = new Map();
  const rootJsonViaCwd = new Map();

  while (queue.length) {
    const rel = queue.shift();
    if (files.has(rel) || !isRepoFile(rel)) continue;
    files.add(rel);
    if (!/\.(ts|tsx|mts)$/.test(rel)) continue;
    const source = fs.readFileSync(path.resolve(ROOT, rel), 'utf-8');
    const { statics, dynamics } = specifiers(source);

    for (const spec of statics) {
      if (spec.startsWith('.')) {
        const target = resolveRelative(rel, spec);
        if (target && isRepoFile(target)) queue.push(target);
      } else if (!BUILTINS.has(spec) && !BUILTINS.has(`node:${packageOf(spec)}`)) {
        if (!staticPackages.has(spec)) staticPackages.set(spec, rel);
      }
    }
    for (const spec of dynamics) {
      if (!spec.startsWith('.') && !BUILTINS.has(spec)) {
        if (!dynamicPackages.has(spec)) dynamicPackages.set(spec, rel);
      }
    }
    // A tracked root-level JSON named as `process.cwd(), 'x.json'` is a file the image must ship.
    for (const m of source.matchAll(/process\.cwd\(\),\s*['"]([A-Za-z0-9._-]+\.json)['"]/g)) {
      if (isRepoFile(m[1]) && !rootJsonViaCwd.has(m[1])) rootJsonViaCwd.set(m[1], rel);
    }
  }
  return { files, staticPackages, dynamicPackages, rootJsonViaCwd, runtimeDeps };
}

/** The paths the *runtime* stage of the Dockerfile has, as repo-relative top-level entries. */
export function runtimeImageContents() {
  const dockerfile = fs.readFileSync(path.resolve(ROOT, 'Dockerfile'), 'utf-8');
  const copied = new Set();
  for (const line of dockerfile.split('\n')) {
    const m = line.match(/^\s*COPY\s+--from=builder\s+\/app\/(\S+)\s+\S+/);
    if (m) copied.add(m[1]);
  }
  return copied;
}

/** @returns {{violations: string[], notes: string[]}} */
export function auditDeployImage() {
  const { files, staticPackages, runtimeDeps, rootJsonViaCwd } = walkServerGraph();
  const copied = runtimeImageContents();
  const violations = [];
  const notes = [];

  const covered = (rel) => {
    const top = rel.split('/')[0];
    return copied.has(top) || copied.has(rel);
  };

  for (const [spec, importer] of staticPackages) {
    const pkg = packageOf(spec);
    if (!runtimeDeps.has(pkg)) {
      violations.push(
        `${importer} statically imports '${spec}' from package '${pkg}', which is not a runtime ` +
          `dependency. The runtime layer installs with --omit=dev, so this throws ERR_MODULE_NOT_FOUND ` +
          `before listen() and the health check never passes.`
      );
    }
  }
  for (const rel of files) {
    if (rel === ENTRY) continue;
    if (!covered(rel)) {
      violations.push(
        `${rel} is imported by the server graph but the Dockerfile's runtime stage never copies ` +
          `${rel.split('/')[0]} — add a COPY --from=builder line.`
      );
    }
  }
  for (const [file, importer] of rootJsonViaCwd) {
    if (!copied.has(file)) {
      violations.push(`${importer} reads '${file}' from process.cwd(); the runtime stage does not copy it.`);
    }
  }
  if (notes.length === 0 && violations.length === 0) {
    notes.push(`${files.size} files in the server graph, all reachable from a runtime dependency.`);
  }
  return { violations, notes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { violations, notes } = auditDeployImage();
  console.log('Deploy image check (Docker runtime layer vs the server module graph)');
  for (const note of notes) console.log(`  ok   ${note}`);
  for (const v of violations) console.error(`  FAIL ${v}`);
  if (violations.length) {
    console.error(`\n${violations.length} problem(s). A container that cannot import its own entry module`);
    console.error(`never binds $PORT, so Render's /healthz probe fails and the deploy is marked failed.`);
    process.exit(1);
  }
}
