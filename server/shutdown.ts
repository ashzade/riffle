import type { Server } from 'http';
import type { Pool } from 'pg';
import { logger } from './logger.js';

/**
 * Graceful shutdown (GA).
 *
 * On SIGTERM/SIGINT (Render/Cloud Run/k8s send SIGTERM on deploy), stop
 * accepting new connections, drain in-flight requests, flush queued writes,
 * and close the DB pool before exiting. A hard timeout force-exits if the
 * drain hangs so a wedged dependency can never block a deploy.
 *
 * Boot modules that hold flushable state (telemetry queue, analytics store,
 * chapter-media cache) register their flush functions here via
 * `registerShutdownHook`. server.ts calls `installGracefulShutdown` once
 * after the HTTP server is created.
 */

const SHUTDOWN_TIMEOUT_MS = Math.max(1000, Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10_000);

type FlushFn = () => void | Promise<void>;

interface ShutdownDeps {
  httpServer: Server;
  pool?: Pool;
  flushes: FlushFn[];
}

let installOnce = false;
let installed = false;

/**
 * Registers a flush hook to run during shutdown (order = registration order).
 * Idempotent per-process. Call before `installGracefulShutdown`.
 */
export function registerShutdownHook(fn: FlushFn): void {
  if (installed) {
    // Already shutting down — run immediately.
    Promise.resolve()
      .then(() => fn())
      .catch((err: unknown) => logger.error({ err }, 'shutdown hook failed'));
    return;
  }
  // Lazily create the array on first use; deps.flushes references it.
  if (!pendingFlushes) pendingFlushes = [];
  pendingFlushes.push(fn);
}

let pendingFlushes: FlushFn[] | undefined;

/**
 * Installs signal handlers and an uncaughtException handler that drains
 * before exit. Safe to call once.
 */
export function installGracefulShutdown(deps: ShutdownDeps): void {
  if (installOnce) return;
  installOnce = true;

  const flushes = pendingFlushes ?? [];
  let shuttingDown = false;

  const shutdown = (reason: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    installed = true;
    logger.info({ reason }, 'shutdown initiated');

    const hardTimer = setTimeout(() => {
      logger.error('shutdown timed out — forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    hardTimer.unref?.();

    const steps: Array<Promise<void> | void> = [];

    // 1. Stop accepting new connections.
    steps.push(
      new Promise<void>((resolve) => {
        deps.httpServer.close(() => {
          logger.info('http server closed');
          resolve();
        });
      }),
    );

    // 2. Run registered flush hooks (telemetry, analytics, chapter cache).
    for (const fn of flushes) {
      try {
        steps.push(
          Promise.resolve()
            .then(() => fn())
            .catch((err: unknown) => logger.error({ err }, 'flush hook failed')),
        );
      } catch (err) {
        logger.error({ err }, 'flush hook threw');
      }
    }

    // 3. Close the DB pool.
    if (deps.pool) {
      steps.push(
        deps.pool.end().then(() => logger.info('db pool closed')).catch((err) =>
          logger.error({ err }, 'db pool close failed'),
        ),
      );
    }

    Promise.allSettled(steps).then(() => {
      clearTimeout(hardTimer);
      logger.info('shutdown complete');
      process.exit(0);
    });
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  // Uncaught exceptions leave the process in an undefined state — log and
  // drain before exit rather than continuing to serve corrupted state.
  process.once('uncaughtException', (err) => {
    logger.fatal({ err }, 'uncaught exception — shutting down');
    shutdown('uncaughtException');
  });

  // Unhandled rejections are logged but do not by themselves kill the server
  // (a single bad promise must not take down a healthy instance). Severity is
  // error so they surface in alerting.
  process.on('unhandledRejection', (reason) => {
    logger.error({ reason }, 'unhandled promise rejection');
  });
}