const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_PATTERN =
  /secret|token|key|password|authorization|cookie|database_url|private_key|payload|patch|diff|prompt/i;

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

export interface SafeLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

/**
 * Redacts sensitive keys and nested objects before structured logging.
 */
export function redactMetadata(meta: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = REDACTED;
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      output[key] = redactMetadata(value as Record<string, unknown>);
    } else {
      output[key] = value;
    }
  }
  return output;
}

export function createLogger(service = 'navgurukul-pr-reviewer'): SafeLogger {
  const emit = (level: LogLevel, message: string, meta?: Record<string, unknown>): void => {
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      service,
      message,
      ...(meta ? redactMetadata(meta) : {}),
    };
    const line = JSON.stringify(entry);
    if (level === 'error' || level === 'fatal') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  };

  return {
    info: (message, meta) => {
      emit('info', message, meta);
    },
    warn: (message, meta) => {
      emit('warn', message, meta);
    },
    error: (message, meta) => {
      emit('error', message, meta);
    },
  };
}
