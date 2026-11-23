/**
 * Starting the pipeline next to the app.
 *
 * The app already imports whatever `riffle` publishes (see `index.ts`). This is the other half: a
 * dev server that also *fills* the directory, by running `riffle loop --forever`, which curates a
 * pool, builds the topics stage 1 ranks highest, and publishes each one that survives stages 4-8.
 * One command, `npm run dev`, then covers the whole path from a Wikipedia diff to a card in the
 * feed, with nothing typed in between.
 *
 * Three rules keep that safe to leave running:
 *
 * - **It is a child, not a boot step.** A pass takes minutes and spends the Gemini meter, so
 *   nothing about the app's readiness waits on it, and the app works exactly as well if the child
 *   is not there.
 * - **It is off in production unless asked for.** The pipeline directory does not ship, and an
 *   unattended process that publishes decks belongs somewhere a person is reading the log.
 *   `RIFFLE_LOOP=1` opts in; `RIFFLE_LOOP=0` opts out even in dev.
 * - **A dead child stays dead.** A pass that exits nonzero has already said why in the log. A
 *   supervisor that restarted it would burn the meter on the same failure, so the loop is started
 *   once and its exit is reported.
 */

import fs from 'fs';
import path from 'path';
import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';

import { REPO_ROOT } from '../paths.js';

/** Where the pipeline lives and what it is pointed at, all of it overridable. */
export interface LoopConfig {
  enabled: boolean;
  pipelineDir: string;
  riffleBin: string;
  args: string[];
  reason: string;
}

const bool = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined || value === '') return fallback;
  return !['0', 'false', 'off', 'no'].includes(value.trim().toLowerCase());
};

/**
 * The command to run, and whether to run it at all.
 *
 * The defaults are small on purpose: a deck costs roughly 140 model calls, and a dev box that
 * starts every day should not quietly become a publishing farm. `RIFFLE_LOOP_MAX_TOPICS`,
 * `_POOL_SIZE` and `_INTERVAL_MINUTES` raise it; the pass stops itself the moment Gemini says the
 * meter is empty, so a bigger number cannot outrun a quota.
 */
export function planBuildLoop(env: NodeJS.ProcessEnv = process.env): LoopConfig {
  const pipelineDir = path.resolve(REPO_ROOT, env.RIFFLE_PIPELINE_DIR || 'riffle-pipeline');
  const riffleBin = env.RIFFLE_BIN || path.join(pipelineDir, '.venv', 'bin', 'riffle');
  const production = (env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const enabled = bool(env.RIFFLE_LOOP, !production);

  const interval = Number(env.RIFFLE_LOOP_INTERVAL_MINUTES ?? 60);
  const args = [
    'loop',
    '--forever',
    '--max-topics', String(Math.max(1, Number(env.RIFFLE_LOOP_MAX_TOPICS ?? 2) || 2)),
    '--pool-size', String(Math.max(0, Number(env.RIFFLE_LOOP_POOL_SIZE ?? 20) || 20)),
    '--interval-minutes', String(Number.isFinite(interval) && interval >= 0 ? interval : 60),
  ];
  const source = (env.RIFFLE_LOOP_SOURCES || '').trim();
  if (source) args.push('--source', source);
  const published = (env.RIFFLE_PUBLISHED_DIR || '').trim();
  if (published) args.push('--published-dir', path.resolve(REPO_ROOT, published));

  let reason = 'starting';
  if (!enabled) {
    reason = production ? 'off in production (RIFFLE_LOOP=1 to run it here)' : 'off (RIFFLE_LOOP=1 to run it)';
  } else if (!fs.existsSync(riffleBin)) {
    reason = `no pipeline at ${riffleBin} - run scripts/setup-riffle-pipeline.sh, or set RIFFLE_BIN`;
  } else if (!env.GEMINI_API_KEY && !env.GOOGLE_API_KEY && !bool(env.RIFFLE_LOOP_ALLOW_OFFLINE, false)) {
    // Without a key every stage 1 score falls back to the mechanical one and every deck stage is a
    // 503, so the honest thing is to say why the loop is not starting rather than start it.
    reason = 'off: no GEMINI_API_KEY, and a pass without one cannot write a deck';
  }

  return { enabled: enabled && fs.existsSync(riffleBin) && reason === 'starting', pipelineDir, riffleBin, args, reason };
}

export interface LoopHandle {
  child: ChildProcess | null;
  stop: () => void;
}

/**
 * Start the loop, once, and tie its lifetime to this process.
 *
 * `stdio: 'inherit'` so its lines land in the same log as the app's: `pass 1: 1 published,
 * 0 to review, 0 failed - $0.31` is the output the operator wants next to `[DeckImport] published
 * 1 deck(s) into the pool`, not in a second terminal.
 */
export function startDeckBuildLoop(
  env: NodeJS.ProcessEnv = process.env,
  spawner: (command: string, args: string[], options: SpawnOptions) => ChildProcess = spawn,
): LoopHandle {
  const plan = planBuildLoop(env);
  if (!plan.enabled) {
    console.log(`[DeckLoop] ${plan.reason}`);
    return { child: null, stop: () => {} };
  }

  console.log(`[DeckLoop] ${path.basename(plan.riffleBin)} ${plan.args.join(' ')} (in ${plan.pipelineDir})`);
  let child: ChildProcess;
  try {
    child = spawner(plan.riffleBin, plan.args, {
      cwd: plan.pipelineDir,
      env: { ...process.env } as NodeJS.ProcessEnv,
      stdio: 'inherit',
    });
  } catch (err) {
    console.warn('[DeckLoop] could not start:', (err as Error)?.message || err);
    return { child: null, stop: () => {} };
  }

  let stopped = false;
  const stop = () => {
    if (stopped || child.killed) return;
    stopped = true;
    child.kill('SIGTERM');
  };
  child.on('exit', (code, signal) => {
    if (stopped || signal === 'SIGTERM' || signal === 'SIGINT') return;
    console.warn(
      `[DeckLoop] stopped (exit ${code ?? signal}). Not restarting: a failed pass says why, and a ` +
        'supervisor that relaunched it would spend the meter on the same failure.',
    );
  });
  child.on('error', (err) => console.warn('[DeckLoop] child error:', err?.message || err));

  // dev has no shutdown hook: SIGINT kills this process, and a Python loop that outlived it would
  // keep publishing into the directory the next server is about to read.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop);
  process.once('exit', stop);

  return { child, stop };
}
