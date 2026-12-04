import type { AppEnv } from './env.js';

export const REVIEW_LIMITS = {
  maxChangedFiles: 25,
  maxChangedLines: 750,
  maxFindings: 3,
  ciWaitDeadlineMs: 15 * 60 * 1000,
} as const;

export const CHECK_RUN_NAME = 'NavGurukul PR Review' as const;

export interface PilotConfig {
  repositoryFullName: string;
  targetBranch: string;
  selectedCiChecks: string[];
  isRepositoryConfigured: boolean;
}

/**
 * GitHub owner/repository names are case-insensitive; compare them that way so a casing
 * difference in PILOT_REPOSITORY does not silently ignore every event.
 */
export function isPilotRepository(pilotConfig: PilotConfig, repositoryFullName: string): boolean {
  return (
    pilotConfig.isRepositoryConfigured &&
    repositoryFullName.toLowerCase() === pilotConfig.repositoryFullName.toLowerCase()
  );
}

/**
 * Derives pilot allowlist and CI check configuration from validated environment variables.
 */
export function buildPilotConfig(env: AppEnv): PilotConfig {
  const parsedChecks = JSON.parse(env.SELECTED_CI_CHECKS_JSON) as string[];
  const selectedCiChecks = parsedChecks
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  const isRepositoryConfigured = env.PILOT_REPOSITORY !== 'OWNER/REPOSITORY';

  return {
    repositoryFullName: env.PILOT_REPOSITORY,
    targetBranch: env.PILOT_TARGET_BRANCH,
    selectedCiChecks,
    isRepositoryConfigured,
  };
}
