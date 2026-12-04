import { isPilotRepository, type PilotConfig } from '../config/pilot-config.js';
import type { SafeLogger } from '../observability/logger.js';
import type { LearningKind, LearningStore } from '../rag/learning-store.js';

export interface ReviewCommentWebhookEvent {
  deliveryId: string;
  action: string;
  repositoryId: number;
  repositoryFullName: string;
  pullNumber: number;
  commentId: number;
  filePath: string;
  body: string;
  diffHunk?: string | null;
  author?: string | null;
  authorType?: string | null;
}

export interface ReviewCommentHandlerDeps {
  pilotConfig: PilotConfig;
  learningStore?: LearningStore;
  logger: SafeLogger;
}

const MIN_COMMENT_CHARS = 10;

const REJECTION_PATTERNS = [
  /\bfalse\s+positive\b/i,
  /\bnot\s+an?\s+(issue|bug|problem)\b/i,
  /\bignore\s+this\b/i,
  /\bnitpick\b/i,
  /\bdisagree\b/i,
];

export function classifyReviewComment(body: string): LearningKind {
  return REJECTION_PATTERNS.some((pattern) => pattern.test(body))
    ? 'rejected_pattern'
    : 'human_feedback';
}

function deriveTitle(body: string): string {
  const firstLine = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return (firstLine ?? body.trim()).slice(0, 120);
}

/**
 * Captures human PR review comments as RAG learnings (both missed bugs and
 * rejected false-positive feedback) for the configured pilot repository.
 */
export async function processReviewCommentWebhook(
  event: ReviewCommentWebhookEvent,
  deps: ReviewCommentHandlerDeps,
): Promise<{ recorded: boolean; reason?: string }> {
  if (!deps.learningStore) {
    return { recorded: false, reason: 'learning_store_disabled' };
  }

  if (!isPilotRepository(deps.pilotConfig, event.repositoryFullName)) {
    return { recorded: false, reason: 'wrong_repository' };
  }

  if (
    event.authorType === 'Bot' ||
    (event.author !== undefined &&
      event.author !== null &&
      event.author.toLowerCase().endsWith('[bot]'))
  ) {
    return { recorded: false, reason: 'bot_comment' };
  }

  const trimmedBody = event.body.trim();
  if (trimmedBody.length < MIN_COMMENT_CHARS || !event.filePath.trim()) {
    return { recorded: false, reason: 'comment_too_short' };
  }

  const kind = classifyReviewComment(trimmedBody);
  const title = deriveTitle(trimmedBody);

  try {
    await deps.learningStore.recordLearning({
      repositoryId: event.repositoryId,
      repositoryFullName: event.repositoryFullName,
      pullNumber: event.pullNumber,
      filePath: event.filePath,
      kind,
      title,
      lesson: trimmedBody,
      codeContext: event.diffHunk ?? null,
      sourceCommentId: event.commentId,
      author: event.author ?? null,
      score: kind === 'rejected_pattern' ? -1 : 1,
    });
    return { recorded: true };
  } catch (error) {
    deps.logger.warn('Failed to record review comment learning', {
      deliveryId: event.deliveryId,
      pullNumber: event.pullNumber,
      commentId: event.commentId,
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return { recorded: false, reason: 'store_error' };
  }
}
