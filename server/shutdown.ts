import type { Server } from 'http';
import type { Pool } from 'pg';
import { logger } from './logger.js';

const SHUTDOWN_TIMEOUT_MS = Math.max(1000, Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10_000);

type FlushFn = () => void | Promise<void>;

interface ShutdownDeps {
  httpServer: Server;
  pool?: Pool;
  flushes: FlushFn[];
}

let installOnce = false;
let installed = false;
let pendingFlushes: FlushFn[] | undefined;

export function registerShutdownHook(fn: FlushFn): void {
  if (installed) {
    Promise.resolve()
      .then(() => fn())
      .catch((err: unknown) => logger.error({ err }, 'shutdown hook failed'));
    return;
  }
  if (!pendingFlushes) pendingFlushes = [];
  pendingFlushes.push(fn);
}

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

    steps.push(
      new Promise<void>((resolve) => {
        deps.httpServer.close(() => {
          logger.info('http server closed');
          resolve();
        });
      }),
    );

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

  process.once('uncaughtException', (err) => {
    logger.fatal({ err }, 'uncaught exception — shutting down');
    shutdown('uncaughtException');
  });

  process.on('unhandledRejection', (reason) => {
    logger.error({ reason }, 'unhandled promise rejection');
  });
}