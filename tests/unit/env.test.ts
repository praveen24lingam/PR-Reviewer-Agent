import { describe, expect, it } from 'vitest';
import { EnvValidationError, loadEnv } from '../../src/config/env.js';
import { buildPilotConfig } from '../../src/config/pilot-config.js';

const validBaseEnv: Record<string, string> = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/testdb',
  APP_ID: '12345',
  WEBHOOK_SECRET: 'test-webhook-secret',
  PRIVATE_KEY: 'test-private-key',
  PILOT_REPOSITORY: 'OWNER/REPOSITORY',
  PILOT_TARGET_BRANCH: 'main',
  SELECTED_CI_CHECKS_JSON: '["ci/test"]',
  REVIEWER_MODE: 'fake',
};

describe('loadEnv', () => {
  it('parses valid environment configuration with defaults', () => {
    const env = loadEnv(validBaseEnv);
    expect(env.PORT).toBe(3000);
    expect(env.NODE_ENV).toBe('development');
    expect(env.REVIEWER_MODE).toBe('fake');

    const pilot = buildPilotConfig(env);
    expect(pilot.selectedCiChecks).toEqual(['ci/test']);
    expect(pilot.isRepositoryConfigured).toBe(false);
  });

  it('fails with safe key names when required variables are missing', () => {
    expect(() => loadEnv({ DATABASE_URL: 'secret-db-url' })).toThrow(EnvValidationError);

    try {
      loadEnv({ DATABASE_URL: 'secret-db-url' });
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      const err = error as EnvValidationError;
      expect(err.missingOrInvalidKeys).toContain('APP_ID');
      expect(err.missingOrInvalidKeys).toContain('WEBHOOK_SECRET');
      expect(err.message).not.toContain('secret-db-url');
    }
  });

  it('rejects invalid SELECTED_CI_CHECKS_JSON', () => {
    expect(() =>
      loadEnv({
        ...validBaseEnv,
        SELECTED_CI_CHECKS_JSON: 'not-json',
      }),
    ).toThrow(EnvValidationError);
  });
});
