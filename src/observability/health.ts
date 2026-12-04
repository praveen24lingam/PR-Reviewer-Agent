import type { IncomingMessage, ServerResponse } from 'node:http';

export interface ReadinessProbe {
  checkReady(): Promise<boolean>;
}

export type HealthRequest = Pick<IncomingMessage, 'method' | 'url'>;
export type HealthResponse = Pick<ServerResponse, 'statusCode' | 'setHeader' | 'end'>;

function sendJson(res: HealthResponse, statusCode: number, body: Record<string, string>): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

/**
 * Creates a Probot-compatible HTTP handler for /healthz and /readyz.
 * Never exposes stack traces, environment variables, or internal configuration.
 */
export function createHealthHandler(readinessProbe: ReadinessProbe) {
  return async (req: HealthRequest, res: HealthResponse): Promise<boolean> => {
    if (req.method !== 'GET') {
      return false;
    }

    const pathname = (req.url ?? '/').split('?')[0];

    if (pathname === '/healthz') {
      sendJson(res, 200, { status: 'ok' });
      return true;
    }

    if (pathname === '/readyz') {
      try {
        const ready = await readinessProbe.checkReady();
        if (ready) {
          sendJson(res, 200, { status: 'ready' });
        } else {
          sendJson(res, 503, { status: 'not_ready' });
        }
      } catch {
        sendJson(res, 503, { status: 'not_ready' });
      }
      return true;
    }

    return false;
  };
}
