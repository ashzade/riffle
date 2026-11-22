import pino from 'pino';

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

export function childLogger(bindings: Record<string, unknown>) {
  return logger.child(bindings);
}