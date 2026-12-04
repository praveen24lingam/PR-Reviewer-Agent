import { describe, expect, it } from 'vitest';
import { createHealthHandler, type HealthResponse } from '../../src/observability/health.js';

function createMockResponse(): {
  res: HealthResponse;
  getBody: () => string;
  getStatus: () => number;
} {
  let body = '';
  let statusCode = 200;

  const res: HealthResponse = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    setHeader() {
      return res as unknown as ReturnType<HealthResponse['setHeader']>;
    },
    end(chunk?: unknown) {
      if (typeof chunk === 'string') {
        body += chunk;
      }
      return res as unknown as ReturnType<HealthResponse['end']>;
    },
  };

  return {
    res,
    getBody: () => body,
    getStatus: () => statusCode,
  };
}

describe('createHealthHandler', () => {
  it('returns 200 ok for GET /healthz', async () => {
    const handler = createHealthHandler({ checkReady: () => Promise.resolve(true) });
    const mock = createMockResponse();

    const handled = await handler({ method: 'GET', url: '/healthz' }, mock.res);
    expect(handled).toBe(true);
    expect(mock.getStatus()).toBe(200);
    expect(JSON.parse(mock.getBody())).toEqual({ status: 'ok' });
  });

  it('returns 200 ready for GET /readyz when probe succeeds', async () => {
    const handler = createHealthHandler({ checkReady: () => Promise.resolve(true) });
    const mock = createMockResponse();

    const handled = await handler({ method: 'GET', url: '/readyz' }, mock.res);
    expect(handled).toBe(true);
    expect(mock.getStatus()).toBe(200);
    expect(JSON.parse(mock.getBody())).toEqual({ status: 'ready' });
  });

  it('returns 503 not_ready without leaking errors when probe throws', async () => {
    const handler = createHealthHandler({
      checkReady: () => Promise.reject(new Error('postgresql://secret:pass@db/prod')),
    });
    const mock = createMockResponse();

    const handled = await handler({ method: 'GET', url: '/readyz' }, mock.res);
    expect(handled).toBe(true);
    expect(mock.getStatus()).toBe(503);
    expect(mock.getBody()).not.toContain('secret');
    expect(JSON.parse(mock.getBody())).toEqual({ status: 'not_ready' });
  });

  it('ignores non-matching routes', async () => {
    const handler = createHealthHandler({ checkReady: () => Promise.resolve(true) });
    const mock = createMockResponse();

    const handled = await handler({ method: 'POST', url: '/api/github/webhooks' }, mock.res);
    expect(handled).toBe(false);
  });
});
