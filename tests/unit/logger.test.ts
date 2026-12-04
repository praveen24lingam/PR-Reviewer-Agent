import { describe, expect, it } from 'vitest';
import { redactMetadata } from '../../src/observability/logger.js';

describe('redactMetadata', () => {
  it('redacts secrets, tokens, keys, diffs, and prompts while preserving safe IDs', () => {
    const redacted = redactMetadata({
      deliveryId: 'deliv-123',
      prNumber: 42,
      webhookSecret: 'super-secret',
      database_url: 'postgresql://user:pass@host/db',
      patch: '@@ -1,1 +1,1 @@',
      nested: {
        apiKey: 'sk-123',
        attempt: 1,
      },
    });

    expect(redacted['deliveryId']).toBe('deliv-123');
    expect(redacted['prNumber']).toBe(42);
    expect(redacted['webhookSecret']).toBe('[REDACTED]');
    expect(redacted['database_url']).toBe('[REDACTED]');
    expect(redacted['patch']).toBe('[REDACTED]');
    expect(redacted['nested']).toEqual({ apiKey: '[REDACTED]', attempt: 1 });
  });
});
