import { AppError } from './errors.js';

export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  jitterRatio?: number;
  random?: () => number;
}

/**
 * Computes bounded exponential backoff with jitter for transient job retries.
 */
export function computeBackoffMs(attempt: number, options: BackoffOptions = {}): number {
  const baseMs = options.baseMs ?? 5_000;
  const maxMs = options.maxMs ?? 120_000;
  const jitterRatio = options.jitterRatio ?? 0.25;
  const random = options.random ?? Math.random;

  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitterSpan = exp * jitterRatio;
  const jitter = (random() * 2 - 1) * jitterSpan;
  return Math.max(0, Math.round(exp + jitter));
}

// Prisma connectivity/timeout codes (e.g. a Neon compute waking from scale-to-zero)
// and Node.js socket error codes. These have no HTTP status.
const TRANSIENT_ERROR_CODES = new Set([
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  'P2024',
  'P2028',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EPIPE',
]);

/**
 * Determines whether an error should be retried with backoff or treated as permanent.
 */
export function isTransientError(error: unknown): boolean {
  if (error instanceof AppError) {
    return error.isTransient;
  }

  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof error.status === 'number'
  ) {
    return error.status === 429 || error.status >= 500;
  }

  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    TRANSIENT_ERROR_CODES.has(error.code)
  ) {
    return true;
  }

  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    return (
      msg.includes('timeout') ||
      msg.includes('econnreset') ||
      msg.includes('etimedout') ||
      msg.includes('network')
    );
  }

  return false;
}
