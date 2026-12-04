export class AppError extends Error {
  public readonly code: string;
  public readonly isTransient: boolean;

  constructor(code: string, message: string, isTransient = false) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.isTransient = isTransient;
  }
}

// A type alias (not an interface) so it can be spread into logger metadata records.
export type SafeErrorDescription = {
  errorName: string;
  errorStatus?: number;
  errorCode?: string;
};

/**
 * Describes an error for logs using only its class, HTTP status and driver/app code.
 * Never includes the message: driver and HTTP errors can embed hosts, SQL or URLs.
 */
export function describeError(error: unknown): SafeErrorDescription {
  if (typeof error !== 'object' || error === null) {
    return { errorName: typeof error };
  }

  const description: SafeErrorDescription = {
    errorName: error instanceof Error ? error.name : 'NonErrorObject',
  };
  if ('status' in error && typeof error.status === 'number') {
    description.errorStatus = error.status;
  }
  if ('code' in error && typeof error.code === 'string' && /^[\w.-]{1,64}$/.test(error.code)) {
    description.errorCode = error.code;
  }
  return description;
}
