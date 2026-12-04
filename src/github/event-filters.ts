import { isPilotRepository, type PilotConfig } from '../config/pilot-config.js';

export const SUPPORTED_PR_ACTIONS = [
  'opened',
  'reopened',
  'ready_for_review',
  'synchronize',
  'closed',
] as const;

export type SupportedPrAction = (typeof SUPPORTED_PR_ACTIONS)[number];

export interface PullRequestFilterInput {
  action: string;
  repositoryFullName: string;
  baseRef: string;
  isDraft: boolean;
}

export type FilterDecision =
  | { eligible: true; action: SupportedPrAction }
  | {
      eligible: false;
      reason:
        | 'unconfigured_pilot_repository'
        | 'wrong_repository'
        | 'wrong_base_branch'
        | 'unsupported_action'
        | 'draft_pr';
    };

export function isSupportedPrAction(action: string): action is SupportedPrAction {
  return (SUPPORTED_PR_ACTIONS as readonly string[]).includes(action);
}

/**
 * Enforces pilot repository allowlist, target branch allowlist, supported actions,
 * and draft PR rules before any review work is enqueued.
 */
export function evaluatePullRequestFilter(
  input: PullRequestFilterInput,
  pilotConfig: PilotConfig,
): FilterDecision {
  if (!pilotConfig.isRepositoryConfigured) {
    return { eligible: false, reason: 'unconfigured_pilot_repository' };
  }

  if (!isPilotRepository(pilotConfig, input.repositoryFullName)) {
    return { eligible: false, reason: 'wrong_repository' };
  }

  if (input.baseRef !== pilotConfig.targetBranch) {
    return { eligible: false, reason: 'wrong_base_branch' };
  }

  if (!isSupportedPrAction(input.action)) {
    return { eligible: false, reason: 'unsupported_action' };
  }

  if (input.action !== 'closed' && input.isDraft) {
    return { eligible: false, reason: 'draft_pr' };
  }

  return { eligible: true, action: input.action };
}
