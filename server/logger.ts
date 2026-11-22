import pino from 'pino';

/**
 * Structured application logger (GA).
 *
 * Emits JSON lines to stdout. Sensitive fields are redacted so device
 * identifiers and tokens never land in logs. The level is configurable via
 * LOG_LEVEL (default: info). In development, fall back to pretty-print if
 * pino-pretty is available; otherwise JSON is fine for both.
 *
 * This module is the single source of truth for logging — replace ad-hoc
 * `console.log/warn/error` in server code incrementally.
 */

const level = process.env.LOG_LEVEL || 'info';

export const logger = pino({
  level,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.body.token',
      'req.body.deviceToken',
      'req.body.deviceId',
      'deviceId',
      '*.password',
      '*.secret',
    ],
    censor: '[REDACTED]',
  },
  base: {
    pid: process.pid,
    service: 'riffle',
    env: process.env.NODE_ENV || 'development',
    gitSha: process.env.GIT_SHA || undefined,
  },
});

/**
 * Child logger with a bound context (e.g. request id). Use for per-request
 * logs so every line carries the same correlation id.
 */
export function childLogger(bindings: Record<string, unknown>) {
  return logger.child(bindings);
}