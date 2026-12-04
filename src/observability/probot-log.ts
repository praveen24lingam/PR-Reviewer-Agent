import { pino, type Logger } from 'pino';
import type { AppEnv } from '../config/env.js';

/**
 * Probot/@octokit/webhooks attach the full webhook event to errors they log, e.g. when a
 * signature check fails. The payload contains PR titles/bodies (untrusted, possibly private)
 * and an unsigned request lets anyone write arbitrary text into our logs, so it is redacted.
 */
export const PROBOT_LOG_REDACT_PATHS = [
  'payload',
  'event.payload',
  'err.event.payload',
  'err.event.event.payload',
  'err.aggregateErrors[*].event.payload',
  'err.aggregateErrors[*].event.event.payload',
  'req.headers.authorization',
  'req.headers["x-hub-signature"]',
  'req.headers["x-hub-signature-256"]',
];

/**
 * JSON logger for Probot's own server/webhook logs, with webhook payloads redacted.
 */
export function createProbotLogger(
  level: AppEnv['LOG_LEVEL'],
  destination?: pino.DestinationStream,
): Logger {
  const options = {
    name: 'probot',
    level,
    redact: { paths: PROBOT_LOG_REDACT_PATHS, censor: '[REDACTED]' },
  };
  return destination ? pino(options, destination) : pino(options);
}
