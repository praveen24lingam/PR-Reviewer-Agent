import type { CiInspectionResult } from '../github/ci-checks.js';
import type { ReviewResult } from '../reviewer/reviewer.interface.js';

export type FinalOutcome = 'needs_fixes' | 'in_progress' | 'needs_human_review' | 'pass';

export interface DecideOutcomeInput {
  ci: CiInspectionResult;
  ciDeadlineReached: boolean;
  review: ReviewResult | null;
  coverageComplete: boolean;
  invalidFindingCount: number;
}

export interface OutcomeDecision {
  outcome: FinalOutcome;
  checkStatus: 'in_progress' | 'completed';
  checkConclusion?: 'failure' | 'neutral' | 'success';
  reasons: string[];
}

/**
 * Pure, deterministic outcome precedence engine matching docs/CONTRACTS.md Section 6.
 */
export function decideOutcome(input: DecideOutcomeInput): OutcomeDecision {
  // 1. Confirmed CI failure always has highest priority
  if (input.ci.hasConfirmedFailure) {
    const failedNames = input.ci.checks.filter((c) => c.state === 'failed').map((c) => c.name);
    return {
      outcome: 'needs_fixes',
      checkStatus: 'completed',
      checkConclusion: 'failure',
      reasons: [`Selected CI check(s) failed: ${failedNames.join(', ')}`],
    };
  }

  // 2. Missing or pending CI before the 15-minute deadline -> in_progress
  if (input.ci.hasPendingOrMissing && !input.ci.configMissing && !input.ciDeadlineReached) {
    const pendingNames = input.ci.checks
      .filter((c) => c.state === 'pending' || c.state === 'missing')
      .map((c) => c.name);
    return {
      outcome: 'in_progress',
      checkStatus: 'in_progress',
      reasons: [`Waiting for selected CI check(s): ${pendingNames.join(', ')}`],
    };
  }

  const humanReviewReasons: string[] = [];

  // 3. Missing or pending CI after the 15-minute deadline
  if (input.ci.hasPendingOrMissing && input.ciDeadlineReached) {
    const missingOrPending = input.ci.checks
      .filter((c) => c.state === 'pending' || c.state === 'missing')
      .map((c) => c.name);
    humanReviewReasons.push(
      `Selected CI check(s) still missing or pending after 15-minute deadline: ${missingOrPending.join(', ')}`,
    );
  }

  // 4. Missing CI configuration or unexpected CI conclusions
  if (input.ci.configMissing) {
    humanReviewReasons.push('No selected CI check names are configured (SELECTED_CI_CHECKS_JSON).');
  }
  if (input.ci.hasUnexpectedConclusion) {
    const unexpected = input.ci.checks
      .filter((c) => c.state === 'unexpected')
      .map((c) => `${c.name} (${c.conclusion ?? 'unknown'})`);
    humanReviewReasons.push(
      `Selected CI check(s) ended with unexpected conclusion: ${unexpected.join(', ')}`,
    );
  }

  // 5. AI not run, unavailable, invalid, or discarded ungrounded findings
  if (!input.review) {
    // The code review was deliberately not run (CI did not complete); say so plainly
    // instead of reporting an AI outage or skipped files.
    humanReviewReasons.push('AI code review was not run; this result is based on CI status only.');
  } else if (input.review.status !== 'ok') {
    humanReviewReasons.push(
      `AI review could not complete reliably (${input.review.errorCode ?? input.review.status}).`,
    );
  }
  if (input.invalidFindingCount > 0) {
    humanReviewReasons.push(
      `${String(input.invalidFindingCount)} AI finding(s) failed path/line validation and were discarded.`,
    );
  }

  // 6. Incomplete diff coverage (not meaningful when the review was not run at all)
  if (input.review && !input.coverageComplete) {
    humanReviewReasons.push('Diff coverage is incomplete (some files or lines were skipped).');
  }

  // 7. One or more valid AI findings
  if (input.review && input.review.findings.length > 0) {
    humanReviewReasons.push(
      `${String(input.review.findings.length)} AI review finding(s) require human review.`,
    );
  }

  if (humanReviewReasons.length > 0) {
    return {
      outcome: 'needs_human_review',
      checkStatus: 'completed',
      checkConclusion: 'neutral',
      reasons: humanReviewReasons,
    };
  }

  // 8. Pass only when all selected CI checks passed, AI completed with 0 findings, and coverage is complete
  return {
    outcome: 'pass',
    checkStatus: 'completed',
    checkConclusion: 'success',
    reasons: [
      'All selected CI checks passed and AI review found no issues across complete diff coverage.',
    ],
  };
}
