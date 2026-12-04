import { z } from 'zod';
import { CHECK_RUN_NAME } from './pilot-config.js';

const reviewerModeSchema = z.enum(['fake', 'llm']);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

    APP_ID: z.string().regex(/^\d+$/, 'APP_ID must be the numeric GitHub App ID'),
    WEBHOOK_SECRET: z.string().min(1, 'WEBHOOK_SECRET is required'),
    PRIVATE_KEY: z.string().optional(),
    PRIVATE_KEY_PATH: z.string().optional(),

    PILOT_REPOSITORY: z
      .string()
      .regex(/^[^/\s]+\/[^/\s]+$/, 'PILOT_REPOSITORY must be in OWNER/REPOSITORY format')
      .default('OWNER/REPOSITORY'),
    PILOT_TARGET_BRANCH: z.string().min(1).default('main'),
    SELECTED_CI_CHECKS_JSON: z.string().default('[]'),

    REVIEWER_MODE: reviewerModeSchema.default('fake'),
    LLM_PROVIDER: z.string().optional(),
    LLM_MODEL: z.string().optional(),
    LLM_API_KEY: z.string().optional(),

    JOB_LEASE_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
    MAX_JOB_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(4),
    DASHBOARD_TOKEN: z.string().optional(),
    POST_PR_COMMENT: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    SLACK_BOT_TOKEN: z.string().optional(),
    SLACK_DEFAULT_CHANNEL: z.string().optional(),
    SLACK_MAINTAINER_ID: z.string().optional(),
    SLACK_USER_MAP_JSON: z.string().default('{}'),
    RAG_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    EMBEDDING_MODEL: z.string().min(1).default('text-embedding-004'),
  })
  .superRefine((data, ctx) => {
    if (!data.PRIVATE_KEY && !data.PRIVATE_KEY_PATH) {
      ctx.addIssue({
        code: 'custom',
        path: ['PRIVATE_KEY'],
        message: 'Either PRIVATE_KEY or PRIVATE_KEY_PATH must be provided',
      });
    }

    if (data.NODE_ENV === 'production') {
      // FakeReviewer returns canned results; on a real repository it would publish Pass
      // without any AI review. It is for tests and local development only.
      if (data.REVIEWER_MODE === 'fake') {
        ctx.addIssue({
          code: 'custom',
          path: ['REVIEWER_MODE'],
          message: 'REVIEWER_MODE=fake is not allowed when NODE_ENV=production',
        });
      }
      if (data.PILOT_REPOSITORY === 'OWNER/REPOSITORY') {
        ctx.addIssue({
          code: 'custom',
          path: ['PILOT_REPOSITORY'],
          message: 'PILOT_REPOSITORY must be configured in production',
        });
      }
    }

    try {
      const parsed: unknown = JSON.parse(data.SELECTED_CI_CHECKS_JSON);
      if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
        ctx.addIssue({
          code: 'custom',
          path: ['SELECTED_CI_CHECKS_JSON'],
          message: 'SELECTED_CI_CHECKS_JSON must be a JSON array of check-run name strings',
        });
      } else if (parsed.some((name) => name.trim() === CHECK_RUN_NAME)) {
        // Selecting our own check as "CI" would make the app wait on / wake itself.
        ctx.addIssue({
          code: 'custom',
          path: ['SELECTED_CI_CHECKS_JSON'],
          message: `SELECTED_CI_CHECKS_JSON must not include this app's own check (${CHECK_RUN_NAME})`,
        });
      }
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['SELECTED_CI_CHECKS_JSON'],
        message: 'SELECTED_CI_CHECKS_JSON must be valid JSON',
      });
    }

    try {
      const userMap: unknown = JSON.parse(data.SLACK_USER_MAP_JSON);
      if (
        typeof userMap !== 'object' ||
        userMap === null ||
        Array.isArray(userMap) ||
        !Object.values(userMap).every((v) => typeof v === 'string')
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['SLACK_USER_MAP_JSON'],
          message: 'SLACK_USER_MAP_JSON must be a JSON object mapping GitHub logins to Slack IDs',
        });
      }
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['SLACK_USER_MAP_JSON'],
        message: 'SLACK_USER_MAP_JSON must be valid JSON',
      });
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  public readonly missingOrInvalidKeys: string[];

  constructor(missingOrInvalidKeys: string[]) {
    super(`Invalid environment configuration. Check keys: ${missingOrInvalidKeys.join(', ')}`);
    this.name = 'EnvValidationError';
    this.missingOrInvalidKeys = missingOrInvalidKeys;
  }
}

/**
 * Parses and validates environment variables without exposing secret values in error messages.
 */
export function loadEnv(rawEnv: Record<string, string | undefined> = process.env): AppEnv {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const keys = Array.from(
      new Set(
        result.error.issues.map((issue) =>
          issue.path.length > 0 ? issue.path.join('.') : 'UNKNOWN',
        ),
      ),
    );
    throw new EnvValidationError(keys);
  }
  return result.data;
}
