import type { Prisma } from '@prisma/client';
import type { PilotConfig } from '../config/pilot-config.js';
import type { SkippedFile } from '../diff/budget.js';
import {
  formatStaleCheckOutput,
  publishCompletedCheckRun,
  upsertInProgressCheckRun,
} from '../github/check-runs.js';
import {
  evaluateSelectedCiChecks,
  fetchCheckRunsForRef,
  type CiInspectionResult,
} from '../github/ci-checks.js';
import type { OctokitClient } from '../github/client.js';
import { upsertPrSummaryComment } from '../github/pr-comments.js';
import { listPullRequestFiles } from '../github/pull-requests.js';
import type { ClaimedJob, JobRepository } from '../jobs/job-repository.js';
import type { FreshnessResult, JobProcessorDeps, PublishResult } from '../jobs/processor.js';
import type { SafeLogger } from '../observability/logger.js';
import type { SlackNotifier } from '../observability/slack.js';
import type { LearningStore } from '../rag/learning-store.js';
import type {
  Finding,
  PromptLearning,
  Reviewer,
  ReviewResult,
} from '../reviewer/reviewer.interface.js';
import { AppError, describeError } from '../utils/errors.js';
import { decideOutcome, type OutcomeDecision } from './outcome.js';
import { checkPrFreshness, staleRunStatus, verifyPrFreshnessAndPublish } from './publish-result.js';
import { runReviewOrchestration } from './review-orchestrator.js';

export interface ReviewWorkerDeps {
  /** Returns an installation-scoped Octokit for the run's repository. */
  getOctokit: (run: ClaimedJob['reviewRun']) => Promise<OctokitClient>;
  reviewer: Reviewer;
  pilotConfig: PilotConfig;
  jobRepository: JobRepository;
  appId: number;
  postPrComment?: boolean;
  slackNotifier?: SlackNotifier;
  learningStore?: LearningStore;
  logger: SafeLogger;
  now?: () => Date;
}

export type ReviewWorker = Required<
  Pick<
    JobProcessorDeps,
    | 'beginJob'
    | 'inspectCi'
    | 'publishWaitingForCi'
    | 'executeReview'
    | 'publishCiFailure'
    | 'publishCiTimeout'
    | 'publishJobFailure'
    | 'finalizeStaleCheck'
  >
>;

interface PublishInput {
  decision: OutcomeDecision;
  ci: CiInspectionResult;
  findings: Finding[];
  skippedFiles: SkippedFile[];
  review: ReviewResult | null;
  coverageComplete: boolean | null;
}

const NO_CI: CiInspectionResult = {
  configMissing: false,
  checks: [],
  hasConfirmedFailure: false,
  hasPendingOrMissing: false,
  hasUnexpectedConclusion: false,
  allPassed: false,
};

function splitRepository(fullName: string): { owner: string; repo: string } {
  const [owner, repo, ...rest] = fullName.split('/');
  if (!owner || !repo || rest.length > 0) {
    throw new AppError('invalid_repository_name', 'Stored repository name is malformed');
  }
  return { owner, repo };
}

/**
 * Implements the job processor's GitHub/AI steps for one claimed job:
 * freshness check + in-progress check, CI inspection, bounded diff review, outcome decision,
 * and publishing through the final freshness guard. Holds no database transaction open.
 *
 * The saved check-run ID is written back to `job.reviewRun.githubCheckRunId` as soon as it is
 * known, so later steps of the same job update that check instead of creating another one.
 */
export function createReviewWorker(deps: ReviewWorkerDeps): ReviewWorker {
  const nowFn = deps.now ?? (() => new Date());

  const rememberCheckRunId = async (job: ClaimedJob, checkRunId: bigint): Promise<void> => {
    if (job.reviewRun.githubCheckRunId !== checkRunId) {
      await deps.jobRepository.saveCheckRunId(job.reviewRunId, checkRunId);
      job.reviewRun.githubCheckRunId = checkRunId;
    }
  };

  const markRunStale = async (
    reviewRunId: string,
    status: 'cancelled' | 'superseded',
  ): Promise<void> => {
    await deps.jobRepository.updateReviewRunStatus(reviewRunId, status, nowFn());
  };

  const publish = async (job: ClaimedJob, input: PublishInput): Promise<PublishResult> => {
    const { owner, repo } = splitRepository(job.reviewRun.repositoryFullName);
    const octokit = await deps.getOctokit(job.reviewRun);

    const result = await verifyPrFreshnessAndPublish({
      octokit,
      owner,
      repo,
      headSha: job.reviewRun.headSha,
      pullNumber: job.reviewRun.pullNumber,
      reviewRunId: job.reviewRunId,
      checkRunId: job.reviewRun.githubCheckRunId,
      appId: deps.appId,
      decision: input.decision,
      ci: input.ci,
      findings: input.findings,
      skippedFiles: input.skippedFiles,
      markRunStale,
    });

    if (!result.published) {
      deps.logger.info('Result not published: PR changed since review started', {
        jobId: job.id,
        reviewRunId: job.reviewRunId,
        pullNumber: job.reviewRun.pullNumber,
        shaPrefix: job.reviewRun.headSha.slice(0, 7),
        staleReason: result.reason,
      });
      return staleRunStatus(result.reason);
    }

    await rememberCheckRunId(job, result.checkRunId);
    await deps.jobRepository.saveRunResult(job.reviewRunId, {
      coverageComplete: input.coverageComplete,
      result: {
        outcome: input.decision.outcome,
        conclusion: input.decision.checkConclusion ?? null,
        reasons: input.decision.reasons,
        attempt: job.reviewRun.attempt,
        ci: input.ci.checks.map((c) => ({
          name: c.name,
          state: c.state,
          conclusion: c.conclusion,
        })),
        reviewStatus: input.review?.status ?? null,
        reviewErrorCode: input.review?.errorCode ?? null,
        findings: input.findings.map((f) => ({ ...f })),
        skippedFiles: input.skippedFiles.map((s) => ({ ...s })),
      } satisfies Prisma.InputJsonValue,
    });

    deps.logger.info('Published review result', {
      jobId: job.id,
      reviewRunId: job.reviewRunId,
      pullNumber: job.reviewRun.pullNumber,
      shaPrefix: job.reviewRun.headSha.slice(0, 7),
      outcome: input.decision.outcome,
      findingCount: input.findings.length,
      skippedFileCount: input.skippedFiles.length,
    });

    if (deps.postPrComment) {
      try {
        const commentRes = await upsertPrSummaryComment(octokit, {
          owner,
          repo,
          pullNumber: job.reviewRun.pullNumber,
          headSha: job.reviewRun.headSha,
          decision: input.decision,
          ci: input.ci,
          findings: input.findings,
          skippedFiles: input.skippedFiles,
        });
        deps.logger.info('Upserted PR summary comment', {
          jobId: job.id,
          reviewRunId: job.reviewRunId,
          pullNumber: job.reviewRun.pullNumber,
          commentAction: commentRes.action,
        });
      } catch (error) {
        deps.logger.warn('Failed to post PR summary comment (check Issues permission)', {
          jobId: job.id,
          reviewRunId: job.reviewRunId,
          pullNumber: job.reviewRun.pullNumber,
          ...describeError(error),
        });
      }
    }

    if (deps.slackNotifier && input.decision.outcome !== 'in_progress') {
      try {
        const slackRes = await deps.slackNotifier.notifyReviewCompleted({
          repositoryFullName: job.reviewRun.repositoryFullName,
          pullNumber: job.reviewRun.pullNumber,
          headSha: job.reviewRun.headSha,
          ...(job.reviewRun.prAuthor !== undefined ? { prAuthor: job.reviewRun.prAuthor } : {}),
          outcome: input.decision.outcome,
          reasons: input.decision.reasons,
          findings: input.findings,
        });
        deps.logger.info('Sent Slack review notification', {
          jobId: job.id,
          reviewRunId: job.reviewRunId,
          pullNumber: job.reviewRun.pullNumber,
          targetCount: slackRes.sentChannels.length,
        });
      } catch (error) {
        deps.logger.warn('Failed to send Slack review notification', {
          jobId: job.id,
          reviewRunId: job.reviewRunId,
          pullNumber: job.reviewRun.pullNumber,
          ...describeError(error),
        });
      }
    }
    return 'published';
  };

  const beginJob = async (job: ClaimedJob): Promise<FreshnessResult> => {
    const { owner, repo } = splitRepository(job.reviewRun.repositoryFullName);
    const octokit = await deps.getOctokit(job.reviewRun);

    // Do not create checks for, or send code of, a commit that is no longer the PR head.
    const freshness = await checkPrFreshness(octokit, {
      owner,
      repo,
      pullNumber: job.reviewRun.pullNumber,
      headSha: job.reviewRun.headSha,
    });
    if (!freshness.fresh) {
      const status = staleRunStatus(freshness.reason);
      if (job.reviewRun.githubCheckRunId !== null) {
        await publishCompletedCheckRun(octokit, {
          owner,
          repo,
          headSha: job.reviewRun.headSha,
          checkRunId: job.reviewRun.githubCheckRunId,
          conclusion: 'cancelled',
          output: formatStaleCheckOutput(status),
        });
      }
      return status;
    }

    const checkRunId = await upsertInProgressCheckRun(octokit, {
      owner,
      repo,
      headSha: job.reviewRun.headSha,
      existingCheckRunId: job.reviewRun.githubCheckRunId,
      appId: deps.appId,
      title:
        job.kind === 'manual_rerun' ? 'In progress — Re-running review' : 'In progress — Reviewing',
      summary: 'Checking the selected CI results and the changed lines of this commit.',
    });
    await rememberCheckRunId(job, checkRunId);
    return 'fresh';
  };

  const inspectCi = async (job: ClaimedJob): Promise<CiInspectionResult> => {
    if (deps.pilotConfig.selectedCiChecks.length === 0) {
      return evaluateSelectedCiChecks([], []);
    }
    const { owner, repo } = splitRepository(job.reviewRun.repositoryFullName);
    const octokit = await deps.getOctokit(job.reviewRun);
    const checkRuns = await fetchCheckRunsForRef(octokit, owner, repo, job.reviewRun.headSha);
    return evaluateSelectedCiChecks(deps.pilotConfig.selectedCiChecks, checkRuns);
  };

  const publishWaitingForCi = async (job: ClaimedJob, ci: CiInspectionResult): Promise<void> => {
    const { owner, repo } = splitRepository(job.reviewRun.repositoryFullName);
    const octokit = await deps.getOctokit(job.reviewRun);
    const waitingFor = ci.checks
      .filter((c) => c.state === 'pending' || c.state === 'missing')
      .map((c) => `- ${c.name} (${c.state === 'missing' ? 'not started yet' : 'running'})`);

    const checkRunId = await upsertInProgressCheckRun(octokit, {
      owner,
      repo,
      headSha: job.reviewRun.headSha,
      existingCheckRunId: job.reviewRun.githubCheckRunId,
      appId: deps.appId,
      title: 'In progress — Waiting for CI',
      summary: [
        'Waiting for these selected CI checks before reviewing the code:',
        ...waitingFor,
        '',
        `Waiting until ${job.reviewRun.ciDeadlineAt.toISOString()} at the latest. If they have not finished by then, the result will be Needs human review.`,
      ].join('\n'),
    });
    await rememberCheckRunId(job, checkRunId);
  };

  const publishCiFailure = (job: ClaimedJob, ci: CiInspectionResult): Promise<PublishResult> =>
    publish(job, {
      decision: decideOutcome({
        ci,
        ciDeadlineReached: false,
        review: null,
        coverageComplete: false,
        invalidFindingCount: 0,
      }),
      ci,
      findings: [],
      skippedFiles: [],
      review: null,
      coverageComplete: null,
    });

  const publishCiTimeout = (job: ClaimedJob, ci: CiInspectionResult): Promise<PublishResult> =>
    publish(job, {
      decision: decideOutcome({
        ci,
        ciDeadlineReached: true,
        review: null,
        coverageComplete: false,
        invalidFindingCount: 0,
      }),
      ci,
      findings: [],
      skippedFiles: [],
      review: null,
      coverageComplete: null,
    });

  const executeReview = async (job: ClaimedJob, ci: CiInspectionResult): Promise<PublishResult> => {
    const { owner, repo } = splitRepository(job.reviewRun.repositoryFullName);
    const octokit = await deps.getOctokit(job.reviewRun);

    const { files, truncatedByApiCap } = await listPullRequestFiles(
      octokit,
      owner,
      repo,
      job.reviewRun.pullNumber,
    );

    let learnings: PromptLearning[] = [];
    if (deps.learningStore && files.length > 0) {
      try {
        const retrieved = await deps.learningStore.retrieveRelevantLearnings({
          repositoryFullName: job.reviewRun.repositoryFullName,
          files: files.slice(0, 15).map((file) => ({
            path: file.path,
            patch: file.patch ?? '',
          })),
        });
        learnings = retrieved.map((item) => ({
          kind: item.kind,
          filePath: item.filePath,
          title: item.title,
          lesson: item.lesson,
        }));
      } catch (error) {
        deps.logger.warn('Failed to retrieve RAG learnings (continuing without memory)', {
          jobId: job.id,
          reviewRunId: job.reviewRunId,
          pullNumber: job.reviewRun.pullNumber,
          ...describeError(error),
        });
      }
    }

    const orchestration = await runReviewOrchestration(
      {
        repositoryFullName: job.reviewRun.repositoryFullName,
        pullNumber: job.reviewRun.pullNumber,
        headSha: job.reviewRun.headSha,
        files,
        truncatedByApiCap,
        ...(learnings.length > 0 ? { learnings } : {}),
      },
      deps.reviewer,
    );

    const decision = decideOutcome({
      ci,
      ciDeadlineReached: nowFn().getTime() >= job.reviewRun.ciDeadlineAt.getTime(),
      review: orchestration.reviewResult,
      coverageComplete: orchestration.effectiveCoverageComplete,
      invalidFindingCount: orchestration.reviewResult.discardedFindingCount,
    });

    return publish(job, {
      decision,
      ci,
      findings: orchestration.reviewResult.findings,
      skippedFiles: orchestration.diffBudget.skippedFiles,
      review: orchestration.reviewResult,
      coverageComplete: orchestration.effectiveCoverageComplete,
    });
  };

  const publishJobFailure = async (job: ClaimedJob, errorCode: string): Promise<void> => {
    await publish(job, {
      decision: {
        outcome: 'needs_human_review',
        checkStatus: 'completed',
        checkConclusion: 'neutral',
        reasons: [
          `The reviewer could not finish because of an internal error (${errorCode}). A maintainer can re-run this check.`,
        ],
      },
      ci: NO_CI,
      findings: [],
      skippedFiles: [],
      review: null,
      coverageComplete: null,
    });
  };

  const finalizeStaleCheck = async (job: ClaimedJob): Promise<void> => {
    // A superseded run can be re-queued (e.g. force-push back to the same SHA); its check is
    // live again and must not be cancelled.
    const isStillStale =
      job.reviewRun.status === 'superseded' || job.reviewRun.status === 'cancelled';
    if (job.reviewRun.githubCheckRunId === null || !isStillStale) {
      return;
    }
    const { owner, repo } = splitRepository(job.reviewRun.repositoryFullName);
    const octokit = await deps.getOctokit(job.reviewRun);
    await publishCompletedCheckRun(octokit, {
      owner,
      repo,
      headSha: job.reviewRun.headSha,
      checkRunId: job.reviewRun.githubCheckRunId,
      conclusion: 'cancelled',
      output: formatStaleCheckOutput(
        job.reviewRun.status === 'cancelled' ? 'cancelled' : 'superseded',
      ),
    });
  };

  return {
    beginJob,
    inspectCi,
    publishWaitingForCi,
    executeReview,
    publishCiFailure,
    publishCiTimeout,
    publishJobFailure,
    finalizeStaleCheck,
  };
}
